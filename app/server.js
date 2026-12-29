const http = require("http");
const CAR_TARIFF = "8702100010";
const TEMP_REGIME = "599";
const VEHICLE_TARIFF = /^87(02|03|04|05|11)/;
const hasCar = items => (items || []).some(i => VEHICLE_TARIFF.test(String(i.tariff || "")));
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { AcidSession, profileDir, BATCH_WORKERS } = require("./acid-core");
const { LocalSession } = require("./local-session");
const { LocalDocuments } = require("./local-documents");
const { docsRoot } = require("./docs-generator");
const { shippingProblem } = require("./ship-date");
const { UcrRunner, UCR_WORKERS } = require("./ucr-replay");
const { CargoXSender } = require("./cargox");
const { protect, unprotect } = require("./secrets");
const { summary: historySummary } = require("./history");
const { setTeach, isTeach, ROOT: guidesRoot } = require("./teach");
const { Cycle46, DEFAULTS: C46_DEFAULTS, LOCATIONS: C46_LOCATIONS, AIR_LOCATIONS: C46_AIR_LOCATIONS, tokenStatus } = require("./cycle46");

const PORT = Number(process.env.PORT || 4780);
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8").replace(/^\uFEFF/, ""));
const regimes = JSON.parse(fs.readFileSync(path.join(__dirname, "regimes.json"), "utf8"));
const dataFile = path.join(path.dirname(profileDir), "data.json");
const clients = new Set();

let env = "sandbox";
const envKey = name => env === "local" ? name + "Local" : name;
function envPassword() { return env === "local" ? String(config.localPassword || "1") : config.sandboxPassword; }
function readAll() { try { return JSON.parse(fs.readFileSync(dataFile, "utf8")); } catch { return {}; } }
function userData() {
    const all = readAll();
    const key = String(session.user || "").toUpperCase();
    const mine = (all[envKey("users")] || {})[key] || {};
    return {
        orgId: mine.orgId || null,
        exporterId: mine.exporterId || null,
        regime: mine.regime || "399",
        transport: mine.transport === "air" ? "air" : "sea",
        shipDate: String(mine.shipDate || ""),
        declarant: String(mine.declarant || "").replace(/\D/g, ""),
        ucr: globalUcr(),
        items: Array.isArray(mine.items) && mine.items.length ? mine.items : [{ tariff: "8484900000", value: Number(config.value || 1000) }],
    };
}
function ucrData(u) {
    u = u || {};
    return {
        transport: u.transport === "air" ? "air" : "sea",
        items: Array.isArray(u.items) && u.items.length ? u.items.map(i => ({ tariff: String(i.tariff), value: Number(i.value) })) : [{ tariff: /^\d{10}$/.test(String(u.tariff || "")) ? String(u.tariff) : "8484900000", value: Number(u.value) > 0 ? Number(u.value) : 1000 }],
        codes: Object.fromEntries(["customs", "loading", "arrival", "storage", "agent"].map(k => [k, String((u.codes || {})[k] || "").trim().toUpperCase()])),
        importerName: String(u.importerName || "").trim() || "TEST IMPORTER GMBH",
        importerCountry: /^[A-Z]{2}$/.test(String(u.importerCountry || "").toUpperCase()) ? String(u.importerCountry).toUpperCase() : "DE",
    };
}
function globalUcr() { return ucrData(readAll().ucr); }
function saveGlobal(patch) {
    const all = readAll();
    Object.assign(all, patch);
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(all, null, 1));
}
setTeach(false);
function cargoxAccounts() { return Array.isArray(readAll().cargoxAccounts) ? readAll().cargoxAccounts : []; }
function cargoxAccountsView() { return cargoxAccounts().map(a => ({ id: a.id, email: a.email, keyName: a.keyName || "" })); }
function saveCargoxAccount(body) {
    const list = cargoxAccounts();
    const email = String(body.email || "").trim();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error("الإيميل غلط");
    const old = list.find(a => a.id === body.id) || list.find(a => a.email.toLowerCase() === email.toLowerCase());
    const account = old || { id: Date.now().toString(36), adoptSession: !list.length };
    account.email = email;
    if (body.password) account.password = protect(String(body.password));
    if (body.keyData) {
        account.keyName = String(body.keyName || "key.json");
        account.keyData = protect(String(body.keyData));
    }
    if (body.keyPassword) account.keyPassword = protect(String(body.keyPassword));
    if (!account.password) throw new Error("الباسورد مطلوب");
    if (!account.keyData || !account.keyPassword) throw new Error("ملف المفتاح وباسورده مطلوبين");
    saveGlobal({ cargoxAccounts: old ? list : [...list, account] });
    return account.id;
}
function loadCargoxAccount(id) {
    const a = cargoxAccounts().find(x => x.id === id);
    if (!a) return null;
    return { id: a.id, email: a.email, adoptSession: !!a.adoptSession, password: unprotect(a.password), key: { name: a.keyName, data: unprotect(a.keyData), password: unprotect(a.keyPassword) } };
}
function saveUserData(d) {
    const all = readAll();
    all[envKey("users")] = all[envKey("users")] || {};
    all[envKey("users")][String(session.user || "").toUpperCase()] = d;
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(all, null, 1));
}
function acidCounts() {
    const counts = {};
    let folders = [];
    try { folders = fs.readdirSync(docsRoot); } catch { }
    for (const folder of folders) {
        try {
            const info = JSON.parse(fs.readFileSync(path.join(docsRoot, folder, "data.json"), "utf8"));
            const user = String(info.user || "").toUpperCase();
            if (user && /^\d{19}$/.test(String(info.acid || ""))) counts[user] = (counts[user] || 0) + 1;
        } catch { }
    }
    return counts;
}
function savedUsers() {
    const all = readAll();
    const list = Array.isArray(all[envKey("knownUsers")]) ? all[envKey("knownUsers")].slice() : [];
    const forgotten = all[envKey("forgottenUsers")] || [];
    for (const user of Object.keys(all[envKey("users")] || {})) {
        if (user && !forgotten.includes(user) && !list.some(u => u.user === user)) list.push({ user, name: "", company: "", at: 0 });
    }
    return list;
}
function knownUsers() {
    const counts = acidCounts();
    return savedUsers().map(u => ({ ...u, acids: counts[u.user] || 0 })).sort((a, b) => (b.at || 0) - (a.at || 0));
}
function rememberUser(user, name, company) {
    const key = String(user || "").trim().toUpperCase();
    if (!key) return;
    const list = savedUsers().filter(u => u.user !== key);
    list.unshift({ user: key, name: String(name || ""), company: String(company || ""), at: Date.now() });
    saveGlobal({ [envKey("knownUsers")]: list, [envKey("forgottenUsers")]: (readAll()[envKey("forgottenUsers")] || []).filter(u => u !== key) });
    emit("users", knownUsers());
}
function forgetUser(user) {
    const key = String(user || "").trim().toUpperCase();
    const all = readAll();
    saveGlobal({ [envKey("knownUsers")]: savedUsers().filter(u => u.user !== key), [envKey("forgottenUsers")]: [...new Set([...(all[envKey("forgottenUsers")] || []), key])] });
    return knownUsers();
}
function exporterKey(e) { return e.network_id || e.name; }
function addedExporters() { return Array.isArray(readAll()[envKey("addedExporters")]) ? readAll()[envKey("addedExporters")] : []; }
function addExporters(list) {
    const fresh = list.map(e => ({ name: e.name, network_id: e.network_id, country: e.country || "", country_code: e.country_code || "", reg_number: e.reg_number || "", vat_number: e.vat_number || "", branch: e.branch || "" }));
    const keep = addedExporters().filter(a => !fresh.some(e => exporterKey(e) === exporterKey(a)));
    saveGlobal({ [envKey("addedExporters")]: fresh.concat(keep) });
    exporters = fresh.concat(exporters.filter(e => !fresh.some(f => exporterKey(f) === exporterKey(e))));
    saveUserData({ ...userData(), exporterId: exporterKey(fresh[0]) });
    session.log("✓ ضفت المصدّر: " + fresh.map(e => e.name).join("، ") + " واخترته");
    emit("exporters", exportersView());
    emit("data", publicData());
    emit("exporterAdded", { name: fresh[0].name });
    focusToolWindow();
}
function focusToolWindow() {
    const script = "$w = New-Object -ComObject WScript.Shell; $w.SendKeys('%'); [void]$w.AppActivate('ACID Tool')";
    spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", script], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
let findingExporter = false;
function currentExporter() {
    const d = userData();
    return exporters.find(e => exporterKey(e) === d.exporterId) || exporters[0];
}
function publicData() {
    const d = userData();
    const ex = currentExporter();
    return { ...d, exporterId: ex ? exporterKey(ex) : d.exporterId, orgId: session.org ? session.org.id : d.orgId };
}
function c46Settings() {
    const saved = readAll()[envKey("c46")] || {};
    return { ...C46_DEFAULTS, ...saved, determinants: C46_DEFAULTS.determinants.map((d, i) => (saved.determinants || [])[i] || d) };
}
function saveDocumentIds(found) {
    const user = String(session.user || "").toUpperCase();
    for (const [acid, documentId] of Object.entries(found)) {
        const info = docData(acid);
        if (!info || info.documentId) continue;
        info.documentId = documentId;
        info.user = info.user || user;
        fs.writeFileSync(path.join(docsRoot, acid, "data.json"), JSON.stringify(info, null, 1));
    }
}

function isTemp(acid, info) {
    if (String((info || {}).regime || "") === TEMP_REGIME) return true;
    try {
        const progress = JSON.parse(fs.readFileSync(path.join(docsRoot, acid, "c46-progress.json"), "utf8"));
        return !!(progress.steps || {})["صنف السماح المؤقت"];
    } catch { return false; }
}
function docData(acid) {
    try { return JSON.parse(fs.readFileSync(path.join(docsRoot, acid, "data.json"), "utf8")); } catch { return null; }
}
const history = [];
let exporters = [];
let pending = [];
let busy = false;
let loginGen = 0;
let loginTask = null;

const shotsDir = path.join(__dirname, "..", "error-screenshots");
(() => {
    const old = path.join(path.dirname(profileDir), "shots");
    try {
        fs.mkdirSync(shotsDir, { recursive: true });
        if (!fs.existsSync(old)) return;
        for (const name of fs.readdirSync(old)) if (!fs.existsSync(path.join(shotsDir, name))) fs.copyFileSync(path.join(old, name), path.join(shotsDir, name));
        fs.rmSync(old, { recursive: true, force: true });
    } catch {}
})();
const shotCache = new Map();
function keepShot(file, info) {
    try {
        const stat = fs.statSync(file);
        if (Date.now() - stat.mtimeMs > 10 * 60 * 1000) return "";
        const key = file + "|" + stat.mtimeMs;
        if (shotCache.has(key)) return shotCache.get(key);
        fs.mkdirSync(shotsDir, { recursive: true });
        const name = Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".png";
        fs.copyFileSync(file, path.join(shotsDir, name));
        fs.writeFileSync(path.join(shotsDir, name.replace(/\.png$/, ".json")), JSON.stringify({ at: new Date().toISOString(), ...(info || {}) }));
        const old = fs.readdirSync(shotsDir).filter(n => n.endsWith(".png")).sort();
        for (const n of old.slice(0, Math.max(0, old.length - 300))) {
            fs.rmSync(path.join(shotsDir, n), { force: true });
            fs.rmSync(path.join(shotsDir, n.replace(/\.png$/, ".json")), { force: true });
        }
        const url = "/api/shot/" + name;
        shotCache.set(key, url);
        return url;
    } catch { return ""; }
}
function shotOf(e, source) {
    if (!e) return "";
    const info = { source: source || "", message: String(e.message || "").slice(0, 500) };
    if (e.shot) return String(e.shot).startsWith("/api/shot/") ? e.shot : keepShot(e.shot, info);
    const line = (e.details || []).find(d => String(d).startsWith("صورة الشاشة: "));
    return line ? keepShot(String(line).slice("صورة الشاشة: ".length).trim(), info) : "";
}
function withShot(item) {
    if (item.error) item.error.shot = shotOf(item.error, (item.label || "ACID") + " " + (item.index || ""));
    return item;
}
function gallery() {
    const guides = [];
    if (fs.existsSync(guidesRoot)) {
        for (const name of fs.readdirSync(guidesRoot)) {
            try {
                const meta = JSON.parse(fs.readFileSync(path.join(guidesRoot, name, "guide.json"), "utf8"));
                guides.push({ ...meta, url: "/guides/" + encodeURIComponent(name) + "/index.html" });
            } catch {}
        }
    }
    const shots = [];
    if (fs.existsSync(shotsDir)) {
        for (const name of fs.readdirSync(shotsDir).filter(n => n.endsWith(".png"))) {
            let meta = {};
            try { meta = JSON.parse(fs.readFileSync(path.join(shotsDir, name.replace(/\.png$/, ".json")), "utf8")); } catch {}
            shots.push({ at: meta.at || new Date(Number(name.split("-")[0]) || fs.statSync(path.join(shotsDir, name)).mtimeMs).toISOString(), source: meta.source || "", message: meta.message || "", url: "/api/shot/" + name });
        }
    }
    guides.sort((a, b) => String(b.started).localeCompare(String(a.started)));
    shots.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { guides: guides.slice(0, 200), shots };
}
const clean = item => { const { stash, body, ...rest } = item; return withShot(rest); };
const toPending = r => ({ index: r.index, number: r.preliminary, documentId: r.documentId, stash: r.stash || null, body: r.body || null });
function dropPending() { for (const p of pending) session.dropStash(p.stash); pending = []; }

function emit(type, data) {
    const event = { type, data };
    if (type === "batch") history.length = 0;
    if (["log", "batch", "item", "done", "fail"].includes(type)) history.push(event);
    if (history.length > 2000) history.splice(0, history.length - 2000);
    for (const res of clients) res.write("data: " + JSON.stringify(event) + "\n\n");
}

const sandboxSession = new AcidSession(line => emit("log", line));
const localSession = new LocalSession(line => emit("log", line));
let session = sandboxSession;
const ucrRunner = new UcrRunner(line => emit("log", line));
let cargoxAnswer = null;
let cargoxAcid = "";
const localDocuments = new LocalDocuments(line => { emit("log", line); emit("cargox", { acid: localDocuments.current, state: "step", text: line }); });
// Local covers issuing the ACID, its documents and the 46 only: no temporary admission and no cars.
function localProblem(plan) {
    if (env !== "local") return "";
    const regime = regimes.find(r => r.code === String(plan.regime)) || {};
    if (/سماح/.test(regime.name || "")) return "السماح المؤقت مش متاح على Local. اختار نظام تاني من بيانات ACID";
    if (hasCar(plan.items)) return "بنود السيارات مش متاحة على Local. غيّر البند من بيانات ACID";
    return "";
}
const docEnv = data => data && data.env === "local" ? "local" : "sandbox";
const cargox = new CargoXSender(
    line => { emit("log", line); emit("cargox", { acid: cargox.current || cargoxAcid, state: "step", text: line }); },
    (kind, message) => new Promise((resolve, reject) => {
        const waiting = { kind, resolve, reject };
        cargoxAnswer = waiting;
        setTimeout(() => {
            if (cargoxAnswer !== waiting) return;
            cargoxAnswer = null;
            reject(new Error("محدش دخّل " + (kind === "login" ? "الإيميل والباسورد" : kind === "key" ? "مفتاح البلوكتشين" : "الـ OTP") + " في 15 دقيقة"));
        }, 900000);
        emit("cargox", { acid: cargox.current || cargoxAcid, state: "need", kind, message });
    }));

let c46Answer = null;
let c46Running = "";
const cycle46 = new Cycle46(sandboxSession, line => emit("log", line), data => {
    if (data.state === "labels" && Array.isArray(data.labels) && data.labels.some(Boolean)) saveGlobal({ [envKey("c46")]: { ...c46Settings(), labels: data.labels } });
    emit("c46", data);
}, (acid, kind, payload) => new Promise((resolve, reject) => {
    const waiting = { kind, resolve, reject, event: { acid, state: "need", kind, ...payload } };
    c46Answer = waiting;
    setTimeout(() => {
        if (c46Answer !== waiting) return;
        c46Answer = null;
        reject(new Error("محدش رد في 30 دقيقة"));
    }, 1800000);
    emit("c46", { acid, state: "need", kind, ...payload });
}));

function accountView() {
    const a = session.account || {};
    return { user: String(session.user || "").toUpperCase(), name: a.name || "", legalId: a.legal_id || "", organizations: (session.organizations || []).map(o => ({ id: o.id, name: o.name, tax: o.tax_number })), selected: session.org ? session.org.id : null };
}

function exportersView() {
    return exporters.map((e, i) => ({ index: i, id: exporterKey(e), name: e.name, country: e.country, cc: e.country_code || "", reg: e.reg_number || e.vat_number || "", branch: e.branch || "" }));
}

function emitAccount(info) {
    const a = info.account || {};
    session.log("الحساب: " + (a.name || "") + (a.legal_id ? " · الرقم القومي " + a.legal_id : ""));
    emit("account", accountView());
}

async function loadExporters() {
    session.log("تحميل المصدّرين الأكثر استخداماً لـ " + session.org.name);
    const used = await session.getExporters();
    const added = addedExporters().filter(a => !used.some(e => exporterKey(e) === exporterKey(a)));
    exporters = added.concat(used).filter((e, i, all) => all.findIndex(o => exporterKey(o) === exporterKey(e)) === i);
    session.log("تم تحميل " + exporters.length + " مصدّر" + (added.length ? " (منهم " + added.length + " ضفتهم من الأداة)" : ""));
    emit("exporters", exportersView());
    emit("data", publicData());
}

function readJson(req) {
    return new Promise(resolve => {
        let raw = "";
        req.on("data", chunk => raw += chunk);
        req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
    });
}

function send(res, status, body, type) {
    res.writeHead(status, { "Content-Type": type || "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function guarded(res, work) {
    if (busy) return send(res, 409, { error: "فيه عملية شغالة دلوقتي، استنى لما تخلص" });
    busy = true;
    emit("busy", true);
    try { await work(); }
    catch (e) {
        emit("log", "✗ " + e.message);
        for (const d of e.details || []) emit("log", "   " + d);
        emit("fail", { kind: e.kind || "unknown", message: e.message, details: e.details || [], shot: shotOf(e), guide: e.guide || "" });
    }
    finally { busy = false; emit("busy", false); }
}

const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/") {
        return send(res, 200, fs.readFileSync(path.join(__dirname, "index.html"), "utf8"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && req.url.startsWith("/guides/")) {
        let rel = "";
        try { rel = decodeURIComponent(req.url.slice("/guides/".length).split("?")[0]); } catch {}
        const file = path.resolve(guidesRoot, rel);
        if (!rel || !file.startsWith(path.resolve(guidesRoot) + path.sep) || !/\.(html|png|webm)$/i.test(file) || !fs.existsSync(file)) return send(res, 404, { error: "الشرح مش موجود" });
        if (/\.webm$/i.test(file)) {
            const size = fs.statSync(file).size;
            const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
            if (!range) {
                res.writeHead(200, { "Content-Type": "video/webm", "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
                return fs.createReadStream(file).pipe(res);
            }
            const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
            const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
            if (start >= size || start > end) { res.writeHead(416, { "Content-Range": "bytes */" + size }); return res.end(); }
            res.writeHead(206, { "Content-Type": "video/webm", "Content-Length": end - start + 1, "Content-Range": "bytes " + start + "-" + end + "/" + size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
            return fs.createReadStream(file, { start, end }).pipe(res);
        }
        res.writeHead(200, { "Content-Type": /\.png$/i.test(file) ? "image/png" : "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return fs.createReadStream(file).pipe(res);
    }
    if (req.method === "GET" && req.url === "/api/gallery") {
        return send(res, 200, gallery());
    }
    if (req.method === "GET" && req.url === "/api/teach") {
        return send(res, 200, { on: isTeach() });
    }
    if (req.method === "POST" && req.url === "/api/teach") {
        const body = await readJson(req);
        if (busy && !!body.on !== isTeach()) return send(res, 409, { error: "مينفعش تغيّر وضع التعليم وفيه عملية شغالة، استنى لما تخلص", on: isTeach() });
        setTeach(!!body.on);
        emit("log", isTeach() ? "وضع التعليم اتفتح: الشغل هيتسجّل فيديو ويطلع شرح HTML بالخطوات" : "وضع التعليم اتقفل");
        emit("teach", isTeach());
        return send(res, 200, { on: isTeach() });
    }
    if (req.method === "GET" && req.url.startsWith("/api/shot/")) {
        const name = req.url.slice("/api/shot/".length).split("?")[0];
        if (!/^[\w-]+\.png$/.test(name) || !fs.existsSync(path.join(shotsDir, name))) return send(res, 404, { error: "الصورة مش موجودة" });
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400" });
        return fs.createReadStream(path.join(shotsDir, name)).pipe(res);
    }
    if (req.method === "GET" && req.url === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        for (const e of history) res.write("data: " + JSON.stringify(e) + "\n\n");
        res.write("data: " + JSON.stringify({ type: "busy", data: busy }) + "\n\n");
        if (c46Answer && c46Answer.event) res.write("data: " + JSON.stringify({ type: "c46", data: c46Answer.event }) + "\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
    }
    if (req.method === "POST" && req.url === "/api/env") {
        const body = await readJson(req);
        const next = body.env === "local" ? "local" : "sandbox";
        if (next !== env) {
            if (busy || (session.page && session.organizations)) return send(res, 409, { error: "اخرج الأول عشان تغيّر البيئة", env });
            session.user = null;
            env = next;
            session = env === "local" ? localSession : sandboxSession;
        }
        return send(res, 200, { env, users: knownUsers() });
    }
    if (req.method === "POST" && req.url === "/api/users/forget") {
        const body = await readJson(req);
        return send(res, 200, { users: forgetUser(body.user) });
    }
    if (req.method === "POST" && req.url === "/api/login") {
        const body = await readJson(req);
        if (!body.user) return send(res, 400, { error: "اكتب اسم المستخدم" });
        if (body.env && body.env !== env) return send(res, 409, { error: "البيئة اتغيّرت، حدّث الصفحة وجرّب تاني" });
        if (busy && !loginTask) return send(res, 409, { error: "فيه عملية شغالة دلوقتي، استنى لما تخلص" });
        send(res, 202, { started: true });
        const gen = ++loginGen;
        if (loginTask) {
            emit("log", "بقفل الدخول اللي شغال وببدأ دخول بـ " + String(body.user).toUpperCase());
            await session.cancelStart().catch(() => {});
            await loginTask.catch(() => {});
            if (gen !== loginGen) return;
        }
        const stillMine = () => { if (gen !== loginGen) { const e = new Error("superseded"); e.superseded = true; throw e; } };
        busy = true;
        emit("busy", true);
        loginTask = (async () => {
            history.length = 0;
            pending = [];
            const loginStarted = Date.now();
            await session.start(body.user, body.pass || envPassword(), body.show === true);
            stillMine();
            session.log("الدخول على " + (env === "local" ? "nafeza.local" : "sandbox.nafeza.gov.eg"));
            const readyStarted = Date.now();
            await session.portalReady();
            stillMine();
            const signedInNow = session.signedInAt >= readyStarted;
            if (!signedInNow && (session.userChanged || !(await session.tokenWorks()))) await session.signIn(true);
            stillMine();
            session.userChanged = false;
            const info = await session.getUserInfo();
            stillMine();
            const saved = userData();
            if (saved.orgId && info.organizations.some(o => String(o.id) === String(saved.orgId))) session.selectOrganization(saved.orgId);
            emitAccount(info);
            rememberUser(session.user, (info.account || {}).name, session.org && session.org.name);
            await loadExporters();
            stillMine();
            session.log("الدخول خلص في " + Math.round((Date.now() - loginStarted) / 1000) + " ثانية");
        })();
        try { await loginTask; }
        catch (e) {
            if (gen === loginGen && !e.superseded && e.kind !== "cancelled") {
                emit("log", "✗ " + e.message);
                for (const d of e.details || []) emit("log", "   " + d);
                emit("fail", { kind: e.kind || "unknown", message: e.message, details: e.details || [], shot: shotOf(e), guide: e.guide || "" });
            }
        }
        finally {
            if (gen === loginGen) {
                loginTask = null;
                busy = false;
                emit("busy", false);
            }
        }
        return;
    }
    if (req.method === "POST" && req.url === "/api/exporters/find") {
        if (!session.page) return send(res, 400, { error: "ادخل الأول" });
        if (findingExporter) {
            session.log("صفحة إضافة المصدّر القديمة لسه مفتوحة: بقفلها وبفتح واحدة جديدة");
            for (let i = 0; i < 100 && findingExporter; i++) {
                await session.closeExporterFinder();
                await new Promise(resolve => setTimeout(resolve, 200));
            }
            if (findingExporter) return send(res, 409, { error: "صفحة إضافة المصدّر القديمة مارضيتش تتقفل، اقفلها بإيدك وجرّب تاني" });
        }
        session.finderReplaced = false;
        findingExporter = true;
        send(res, 202, { started: true });
        emit("exporterFinder", "preparing");
        try {
            const found = await session.findNewExporter(list => addExporters(list), () => emit("exporterFinder", "open"));
            if (!found.length && !session.finderReplaced) session.log("اتقفلت صفحة إضافة المصدّر من غير ما يتضاف مصدّر");
        }
        catch (e) { if (!session.finderReplaced) emit("log", "✗ " + e.message); }
        finally { findingExporter = false; emit("exporterFinder", false); }
        return;
    }

    if (req.method === "POST" && req.url === "/api/exporter") {
        const body = await readJson(req);
        const id = String(body.id || "");
        if (!exporters.some(e => exporterKey(e) === id)) return send(res, 404, { error: "المصدّر ده مش في القايمة" });
        saveUserData({ ...userData(), exporterId: id });
        return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/org") {
        const body = await readJson(req);
        if (!session.page) return send(res, 400, { error: "ادخل الأول" });
        send(res, 202, { started: true });
        return guarded(res, async () => {
            const org = session.selectOrganization(body.id);
            session.log("الشركة: " + org.name + " (" + org.id + ")");
            rememberUser(session.user, (session.account || {}).name, org.name);
            emit("account", accountView());
            session.verifier = null;
            const sameOrg = String(userData().orgId) === String(org.id);
            saveUserData({ ...userData(), orgId: org.id, exporterId: sameOrg ? userData().exporterId : null });
            await loadExporters();
        });
    }
    if (req.method === "GET" && req.url === "/api/data") {
        const ready = !!(session.page && session.organizations);
        return send(res, 200, { env, data: session.user ? publicData() : null, ucr: globalUcr(), ucrUser: readAll().ucrUser || "", regimes, account: ready ? accountView() : null, exporters: ready ? exportersView() : [], user: session.user || "", users: knownUsers() });
    }
    if (req.method === "POST" && req.url === "/api/data") {
        const body = await readJson(req);
        if (!session.page) return send(res, 400, { error: "ادخل الأول" });
        const items = (body.items || []).map(i => ({ tariff: String(i.tariff || "").replace(/\D/g, ""), value: Number(i.value) }));
        const bad = items.findIndex(i => !/^\d{10}$/.test(i.tariff) || !(i.value > 0));
        if (!items.length) return send(res, 400, { error: "ضيف بند واحد على الأقل" });
        if (bad >= 0) return send(res, 400, { error: "البند " + (bad + 1) + ": الكود لازم 10 أرقام والقيمة أكبر من صفر" });
        if (!regimes.some(r => r.code === String(body.regime))) return send(res, 400, { error: "اختار النظام الجمركي" });
        const notLocal = localProblem({ regime: body.regime, items });
        if (notLocal) return send(res, 400, { error: notLocal });
        const transport = body.transport === "air" ? "air" : "sea";
        const shipDate = String(body.shipDate || "").trim();
        const shipProblem = shippingProblem(shipDate, transport);
        if (shipProblem) return send(res, 400, { error: shipProblem });
        const declarant = String(body.declarant || "").replace(/\D/g, "");
        if (declarant && !/^\d{9,15}$/.test(declarant)) return send(res, 400, { error: "الرقم الضريبي لمقدم البيان لازم 9 أرقام على الأقل" });
        const d = { orgId: session.org ? session.org.id : null, exporterId: body.exporterId || null, regime: String(body.regime), transport, shipDate, declarant, items };
        saveUserData(d);
        session.log("اتحفظت البيانات: " + items.length + " بند · النظام " + d.regime + " · " + (d.transport === "air" ? "جوي" : "بحري"));
        emit("data", publicData());
        return send(res, 200, { ok: true, data: publicData() });
    }
    if (req.method === "POST" && req.url === "/api/ucr-data") {
        const u = await readJson(req);
        const uItems = (u.items || []).map(i => ({ tariff: String(i.tariff || "").replace(/\D/g, ""), value: Number(i.value) }));
        const uBad = uItems.findIndex(i => !/^\d{10}$/.test(i.tariff) || !(i.value > 0));
        if (!uItems.length) return send(res, 400, { error: "ضيف صنف واحد على الأقل" });
        if (uBad >= 0) return send(res, 400, { error: "الصنف " + (uBad + 1) + ": الكود لازم 10 أرقام والقيمة أكبر من صفر" });
        const ucr = ucrData({ ...u, items: uItems });
        saveGlobal({ ucr });
        return send(res, 200, { ok: true, ucr });
    }
    if (req.method === "POST" && req.url === "/api/tariff") {
        const body = await readJson(req);
        if (!session.page) return send(res, 400, { error: "ادخل الأول" });
        if (busy) return send(res, 409, { error: "فيه عملية شغالة دلوقتي، استنى لما تخلص" });
        busy = true; emit("busy", true);
        try { return send(res, 200, await session.verifyTariff(body.code, currentExporter())); }
        catch (e) { return send(res, 400, { error: e.message }); }
        finally { busy = false; emit("busy", false); }
    }
    if (req.method === "POST" && req.url === "/api/run") {
        const body = await readJson(req);
        if (!session.page) return send(res, 400, { error: "ادخل الأول" });
        const exporter = currentExporter();
        if (!exporter) return send(res, 400, { error: "اختار المصدّر من صفحة البيانات" });
        const shipProblem = shippingProblem(userData().shipDate, userData().transport === "air" ? "air" : "sea");
        if (shipProblem) return send(res, 400, { error: shipProblem + ". عدّله من بيانات ACID" });
        if (env === "local" && (body.car || body.temp)) return send(res, 400, { error: "السيارات والسماح المؤقت مش متاحين على Local" });
        const notLocal = localProblem(userData());
        if (notLocal) return send(res, 400, { error: notLocal });
        if (body.car && body.temp) return send(res, 400, { error: "اختار «كارتة سيارة» أو «سماح مؤقت»، مش الاتنين في نفس الطلب" });
        session.plan = { regime: userData().regime, transport: userData().transport, shipDate: userData().shipDate, declarant: userData().declarant, items: userData().items };
        if (body.car) {
            const first = (userData().items || []).find(i => Number(i.value) > 0) || {};
            session.plan.items = [{ ...first, tariff: CAR_TARIFF, value: Number(first.value) || 1000 }];
        }
        if (body.temp)
            session.plan.regime = TEMP_REGIME;
        const count = Math.min(10, Math.max(1, Number(body.count) || 1));
        send(res, 202, { started: true });
        return guarded(res, async () => {
            dropPending();
            const started = Date.now();
            session.log("المصدّر: " + exporter.name + " · العدد: " + count + " · " + (session.plan.transport === "air" ? "جوي" : "بحري") + (body.car ? " · اقرار سيارات (" + CAR_TARIFF + ")" : "") + (body.temp ? " · سماح مؤقت (النظام " + TEMP_REGIME + ")" : ""));
            emit("batch", { count, workers: env === "local" ? 1 : Math.min(count, BATCH_WORKERS) });
            const results = await session.runBatch(exporter, count, item => {
                if (item.acid) session.log("✓ ACID " + item.index + ": " + item.acid);
                else session.log("✗ ACID " + item.index + ": " + item.error.message);
                emit("item", { ...clean(item), car: hasCar((session.plan || {}).items), temp: String((session.plan || {}).regime || "") === TEMP_REGIME });
            });
            pending = results.filter(r => r.error && r.resumable && r.preliminary).map(toPending);
            emit("users", knownUsers());
            session.log("خلص في " + Math.round((Date.now() - started) / 1000) + " ثانية");
            emit("done", { results: results.map(clean), seconds: Math.round((Date.now() - started) / 1000), resumable: pending.length });
        });
    }
    if (req.method === "POST" && req.url === "/api/ucr") {
        const body = await readJson(req);
        const user = String(body.user || "").trim();
        if (!user) return send(res, 400, { error: "اكتب اسم المستخدم" });
        if (env === "local") return send(res, 400, { error: "الـ UCR مش متاح على Local" });
        if (busy) return send(res, 409, { error: "فيه عملية شغالة دلوقتي، استنى لما تخلص" });
        saveGlobal({ ucrUser: user });
        const ucr = globalUcr();
        const count = Math.min(10, Math.max(1, Number(body.count) || 1));
        send(res, 202, { started: true });
        return guarded(res, async () => {
            const started = Date.now();
            emit("batch", { count, workers: Math.min(count, UCR_WORKERS) });
            session.log("UCR · " + user.toUpperCase() + " · العدد: " + count + " · " + (ucr.transport === "air" ? "جوي" : "بحري"));
            await ucrRunner.open(user.toUpperCase(), config.sandboxPassword, count);
            const results = await ucrRunner.runBatch({ transport: ucr.transport, items: ucr.items, codes: ucr.codes, importerName: ucr.importerName, importerCountry: ucr.importerCountry }, count, item => {
                if (item.reorder) { emit("item", item); return; }
                if (item.acid) session.log("✓ UCR " + item.index + ": " + item.acid);
                else session.log("✗ UCR " + item.index + ": " + item.error.message);
                emit("item", withShot(item));
            });
            session.log("خلص في " + Math.round((Date.now() - started) / 1000) + " ثانية");
            emit("done", { results, seconds: Math.round((Date.now() - started) / 1000), resumable: 0 });
        });
    }
    if (req.method === "POST" && req.url === "/api/resume") {
        if (!session.page || !pending.length) return send(res, 400, { error: "مفيش طلبات تتكمّل" });
        const list = pending;
        send(res, 202, { started: true });
        return guarded(res, async () => {
            const results = [];
            for (const p of list) {
                session.log("—— تكملة الطلب " + p.number);
                let item;
                await session.closeVerifier();
                try {
                    item = { index: p.index, ...(p.stash ? await session.resumeStash(p, p.stash) : await session.run(null, p)) };
                    item.docs = session.makeDocs(p, item.acid);
                }
                catch (e) { item = { index: p.index, preliminary: p.number, documentId: p.documentId, resumable: !!e.stash || (!p.stash && !session.stepsStarted), stash: e.stash || null, error: { kind: e.kind || "unknown", message: e.message, details: e.details || [], guide: e.guide || "" } }; }
                results.push(item);
                emit("item", { ...clean(item), car: hasCar((session.plan || {}).items), temp: String((session.plan || {}).regime || "") === TEMP_REGIME });
            }
            pending = results.filter(r => r.error && r.resumable).map(toPending);
            emit("done", { results: results.map(clean), resumable: pending.length, resumed: true });
        });
    }
    if (req.method === "POST" && req.url === "/api/cargox") {
        const body = await readJson(req);
        const acids = [...new Set((Array.isArray(body.acids) ? body.acids : [body.acid]).map(a => String(a || "").replace(/\D/g, "")))];
        if (!acids.length || !acids.every(a => /^\d{19}$/.test(a))) return send(res, 400, { error: "رقم ACID غلط" });
        if (cargox.running || localDocuments.running) return send(res, 409, { error: "فيه رفع مستندات شغال دلوقتي" });
        const elsewhere = acids.filter(a => docEnv(docData(a)) !== env);
        if (elsewhere.length) return send(res, 400, { error: "مش من " + (env === "local" ? "Local" : "Sandbox") + ": " + elsewhere.join("، ") });
        let account = null;
        if (body.accountId && env !== "local") {
            try { account = loadCargoxAccount(String(body.accountId)); }
            catch (e) { return send(res, 500, { error: "مقدرتش أفك تشفير بيانات الحساب: " + e.message }); }
            if (!account) return send(res, 404, { error: "الحساب ده مش موجود" });
        }
        cargoxAcid = acids[0];
        send(res, 202, { started: true, acids });
        const report = outcome => {
            if (outcome.ok) return emit("cargox", { acid: outcome.acid, state: "done", ok: true, result: outcome.result });
            const e = outcome.error || {};
            emit("log", "✗ المستندات " + outcome.acid + ": " + e.message);
            for (const d of e.details || []) emit("log", "   " + d);
            emit("cargox", { acid: outcome.acid, state: "done", ok: false, message: e.message, details: e.details || [], shot: shotOf(e, "CargoX " + outcome.acid), guide: e.guide || "" });
        };
        try { await (env === "local" ? localDocuments.sendMany(acids, report) : cargox.sendMany(acids, account, report)); }
        catch (e) { for (const acid of acids) report({ acid, ok: false, error: e }); }
        finally {
            cargoxAnswer = null;
            emit("cargox", { acid: "", state: "finished", acids });
        }
        return;
    }
    if (req.method === "POST" && req.url === "/api/cargox-answer") {
        const body = await readJson(req);
        if (!cargoxAnswer) return send(res, 409, { error: "CargoX مش مستني حاجة دلوقتي" });
        const pendingAnswer = cargoxAnswer;
        cargoxAnswer = null;
        if (pendingAnswer.kind === "login") pendingAnswer.resolve({ email: String(body.email || "").trim(), password: String(body.password || "") });
        else if (pendingAnswer.kind === "key") pendingAnswer.resolve({ name: String(body.name || "key.json"), data: String(body.data || ""), password: String(body.password || "") });
        else pendingAnswer.resolve({ otp: String(body.otp || "") });
        return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && req.url === "/api/docs-acids") {
        const acids = [];
        const me = String(session.user || "").toUpperCase();
        const myTaxes = (session.organizations || []).map(o => String(o.tax_number || "")).filter(Boolean);
        for (const name of fs.existsSync(docsRoot) ? fs.readdirSync(docsRoot) : []) {
            const file = path.join(docsRoot, name, "data.json");
            if (!/^\d{19}$/.test(name) || !fs.existsSync(file)) continue;
            let transport = "sea";
            try { transport = JSON.parse(fs.readFileSync(file, "utf8")).transport === "air" ? "air" : "sea"; } catch {}
            const time = fs.statSync(path.join(docsRoot, name)).birthtimeMs;
            let cargox = null;
            let c46 = null;
            try { cargox = JSON.parse(fs.readFileSync(path.join(docsRoot, name, "cargox.json"), "utf8")); } catch {}
            try { c46 = JSON.parse(fs.readFileSync(path.join(docsRoot, name, "c46.json"), "utf8")); } catch {}
            const d = docData(name) || {};
            if (docEnv(d) !== env) continue;
            const tax = String((d.importer || {}).tax || "");
            const mine = myTaxes.length && tax ? myTaxes.includes(tax) : !d.user || d.user === me;
            if (me && !mine) continue;
            acids.push({ acid: name, car: hasCar(d.items), temp: isTemp(name, d), transport, time, cargox, c46, documentId: d.documentId || null, user: d.user || "", history: historySummary(name) });
        }
        acids.sort((a, b) => b.time - a.time);
        return send(res, 200, { running46: c46Running, acids: acids.map(a => ({ acid: a.acid, car: a.car, temp: a.temp, transport: a.transport, cargox: a.cargox, c46: a.c46, documentId: a.documentId, user: a.user, history: a.history, date: new Date(a.time).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "") })) });
    }
    if (req.method === "GET" && req.url === "/api/cargox-accounts") {
        return send(res, 200, { accounts: cargoxAccountsView() });
    }
    if (req.method === "POST" && req.url === "/api/cargox-accounts") {
        const body = await readJson(req);
        try {
            const id = saveCargoxAccount(body);
            return send(res, 200, { id, accounts: cargoxAccountsView() });
        }
        catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (req.method === "POST" && req.url === "/api/cargox-accounts/delete") {
        const body = await readJson(req);
        saveGlobal({ cargoxAccounts: cargoxAccounts().filter(a => a.id !== body.id) });
        return send(res, 200, { accounts: cargoxAccountsView() });
    }
    if (req.method === "POST" && req.url === "/api/cargox-cancel") {
        if (cargoxAnswer) {
            const waiting = cargoxAnswer;
            cargoxAnswer = null;
            waiting.reject(new Error("اتلغى"));
        }
        cargox.cancel();
        localDocuments.cancel();
        return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/logout") {
        if (c46Answer) { const waiting = c46Answer; c46Answer = null; waiting.reject(new Error("اتلغى")); }
        if (c46Running) cycle46.cancel();
        if (cargoxAnswer) { const waiting = cargoxAnswer; cargoxAnswer = null; waiting.reject(new Error("اتلغى")); }
        cargox.cancel();
        await session.closeExporterFinder();
        loginGen++;
        loginTask = null;
        await session.cancelStart();
        session.user = null;
        session.organizations = null;
        session.account = null;
        busy = false;
        emit("busy", false);
        emit("log", "اتعمل تسجيل خروج");
        return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/46-cancel") {
        if (c46Answer) {
            const waiting = c46Answer;
            c46Answer = null;
            waiting.reject(new Error("اتلغى"));
        }
        if (c46Running) cycle46.cancel();
        return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && req.url === "/api/46-settings") {
        return send(res, 200, { settings: c46Settings(), locations: C46_LOCATIONS, airLocations: C46_AIR_LOCATIONS });
    }
    if (req.method === "POST" && req.url === "/api/46-settings") {
        const body = await readJson(req);
        const location = String(body.location || "").replace(/\D/g, "");
        if (!location) return send(res, 400, { error: "اختار موقع التسليم" });
        const locationAir = String(body.locationAir || "").replace(/\D/g, "") || C46_DEFAULTS.locationAir;
        const settings = { ...c46Settings(), location, locationAir, locationSearch: String(body.locationSearch || "الاسكندرية").trim() || "الاسكندرية", itemType: String(body.itemType || "").replace(/[^0-9]/g, "") || C46_DEFAULTS.itemType, gpc: String(body.gpc || "").replace(/[^0-9]/g, "") || C46_DEFAULTS.gpc, determinants: C46_DEFAULTS.determinants.map((d, i) => ((body.determinants || [])[i] === "نعم" ? "نعم" : "لا")) };
        saveGlobal({ [envKey("c46")]: settings });
        return send(res, 200, { ok: true, settings });
    }
    if (req.method === "GET" && req.url === "/api/46-token") {
        return send(res, 200, await tokenStatus());
    }
    if (req.method === "POST" && req.url === "/api/46") {
        const body = await readJson(req);
        const acid = String(body.acid || "").replace(/\D/g, "");
        const info = /^\d{19}$/.test(acid) ? docData(acid) : null;
        if (!info) return send(res, 404, { error: "مفيش مستندات للرقم ده في docs" });
        if (docEnv(info) !== env) return send(res, 400, { error: "الـ ACID ده مش من " + (env === "local" ? "Local" : "Sandbox") });
        if (env === "local" && !fs.existsSync(path.join(docsRoot, acid, "cargox.json"))) return send(res, 400, { error: "ارفع مستندات الـ ACID ده الأول" });
        const documentId = String(body.documentId || "").replace(/\D/g, "");
        if (!info.documentId && documentId) {
            info.documentId = documentId;
            fs.writeFileSync(path.join(docsRoot, acid, "data.json"), JSON.stringify(info, null, 1));
        }
        if (!session.page) return send(res, 400, { error: "ادخل الأول بـ user المستورد" + (info.user ? " (" + info.user + ")" : "") });
        if (info.user && info.user !== String(session.user || "").toUpperCase()) return send(res, 400, { error: "الـ ACID ده بتاع " + info.user + " وانت داخل بـ " + String(session.user).toUpperCase() + ": ادخل بـ " + info.user + " الأول" });
        send(res, 202, { started: true });
        c46Running = acid;
        cycle46.session = session;
        return guarded(res, async () => {
            try {
                if (!info.documentId) {
                    emit("c46", { acid, state: "step", step: "بدوّر على الطلب في البوابة" });
                    const found = await session.findDocumentIds(acid);
                    saveDocumentIds(found);
                    if (!found[acid])
                        throw new Error("الطلب بتاع " + acid + " مش موجود في البوابة بالـ user ده");
                }
                const result = await cycle46.run(acid, { ...c46Settings(), mode: body.signOnly ? "sign" : "full" });
                session.log(result.signedOnly ? "✓ توقيع الـ 46 لـ " + acid + " خلص (توقيع بس)" : "✓ 46 لـ " + acid + ": " + result.number);
                emit("c46", { acid, state: "done", ok: true, result });
            } catch (e) {
                const cancelled = cycle46.cancelled || /اتلغى/.test(e.message);
                emit("c46", { acid, state: "done", ok: false, message: cancelled ? "اتلغى" : e.message, shot: cancelled ? "" : shotOf(e, "الـ 46 " + acid), guide: e.guide || "" });
                if (!cancelled) throw e;
                session.log("46 لـ " + acid + ": اتلغى");
            } finally {
                c46Answer = null;
                c46Running = "";
            }
        });
    }
    if (req.method === "POST" && req.url === "/api/46-answer") {
        const body = await readJson(req);
        if (!c46Answer) return send(res, 409, { error: "الـ 46 مش مستني حاجة دلوقتي" });
        const waiting = c46Answer;
        c46Answer = null;
        if (body.cancel) waiting.reject(new Error("اتلغى"));
        else waiting.resolve({ index: body.index, done: !!body.done, skip: !!body.skip });
        return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/open-folder") {
        const body = await readJson(req);
        const dir = body.kind === "shots" ? shotsDir : guidesRoot;
        fs.mkdirSync(dir, { recursive: true });
        spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
        return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/open-docs") {
        const body = await readJson(req);
        const dir = path.join(docsRoot, String(body.acid || "").replace(/\D/g, ""));
        if (!body.acid || !fs.existsSync(dir)) return send(res, 404, { error: "مفيش مستندات للرقم ده" });
        spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
        return send(res, 200, { ok: true });
    }
    send(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => console.log("ACID page: http://localhost:" + PORT));

process.on("SIGINT", async () => { await ucrRunner.close(); await session.close(); process.exit(0); });
