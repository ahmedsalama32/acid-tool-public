const path = require("path");
const fs = require("fs");
const net = require("net");
const dns = require("dns");
const { generateDocs, docInfo, docsRoot, docFolders } = require("./docs-generator");
const { ssoByRequests, hasPortalSession } = require("./sso-http");
const { shippingProblem, shippingTimes } = require("./ship-date");
const { TeachGuide, isTeach } = require("./teach");

class ToolError extends Error {
    constructor(kind, message, details) {
        super(message);
        this.kind = kind;
        this.details = details || [];
    }
}

const OPENS_DIALOG = ["Payment: one installment", "Payment method + add item", "open tariff search", "Save request", "Request ACID", "Wait for rules"];

function firstExisting(paths) {
    return paths.find(p => p && fs.existsSync(p));
}

const localPlaywright = path.join(__dirname, "node_modules", "playwright-core");
const playwrightPath = process.env.PLAYWRIGHT_CORE || firstExisting([localPlaywright, "D:/MTS/Nitro/Rojdy/ThndrFlow/node_modules/playwright-core"]);
const { chromium } = require(playwrightPath);

const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8").replace(/^\uFEFF/, ""));
const collectionPath = process.env.COLLECTION || firstExisting([path.join(__dirname, "collection.json"), path.join(__dirname, "..", "ACID-Nafeza1-Sandbox.postman_collection.json")]);
const browserPath = process.env.CHROME || firstExisting([
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
]);
const profileDir = process.env.ACID_PROFILE || path.join(process.env.LOCALAPPDATA || __dirname, "ACID-Tool", "profile");
const IMPORTER_ID = 265;
const VALUE = String(config.value || 1000);

const collection = JSON.parse(fs.readFileSync(collectionPath, "utf8"));
const steps = collection.item[1].item
    .filter(it => it.request.method === "POST" && it.request.url.raw.includes("eservices"))
    .map(it => ({
        name: it.name.replace(/ \(quantities\/amounts 123\)/, "").replace(/ 8484\d*$/, "").replace(/ CNALC$/, ""),
        body: it.request.body.raw
            .replace(/(cn%24tx)=123(?=&|$)/g, "$1={{itemValue}}")
            .replace(/(ctl00%24cn%24tx)=8484(?=&|$)/, "$1={{tariff}}")
            .replace(/(ctl04%24ctl00%24ctl02%24cn%24tx)=1(?=&|$)/, "$1={{itemCount}}")
            .replace(/(ctl09%24cn%24ctl00%24cn%24tx)=CNALC(?=&|$)/, "$1={{loadingPlace}}"),
        poll: it.name.includes("Wait for rules"),
        opens: OPENS_DIALOG.some(n => it.name.includes(n)),
    }));
const createBodyTemplate = collection.item[0].item[0].request.body.raw;

const targetChain = s => (new URLSearchParams(s.body).get("__EVENTTARGET") || "").match(/^_mw\$((?:ww[0-9A-Za-z]+\$)*ww[0-9A-Za-z]+)\$wf/);
steps.forEach((s, i) => {
    if (!s.opens) return;
    const next = steps.slice(i + 1).map(targetChain).find(Boolean);
    if (next) s.openAlias = next[1].split("$").pop();
});

function stepNamed(text) {
    const step = steps.find(x => x.name.includes(text));
    if (!step) throw new ToolError("screen", "الخطوة \"" + text + "\" مش موجودة في الـ collection");
    return step;
}

function makeStep(name, target, fields, arg, base) {
    const form = new URLSearchParams(stepNamed(base || "Invoice total").body);
    for (const k of [...form.keys()])
        if (!k.startsWith("__") && k !== "ScriptManager1" && k !== "UBALocationInfo" && !k.endsWith("$whf")) form.delete(k);
    form.set("__EVENTTARGET", target);
    form.set("__EVENTARGUMENT", arg || "");
    form.set("ScriptManager1", "ScriptManager1|" + target);
    for (const [k, v] of Object.entries(fields || {})) form.set(k, v);
    return { name, body: form.toString().replace(/%7B%7B(\w+)%7D%7D/g, "{{$1}}"), poll: false, opens: false };
}

const REGIME_FIELD = "_mw$wf$lf$ph$ctl00$ctl01$ctl02$ctl00$ctl04$ctl00$cn$ctl00$cn";
const COUNT_FIELD = "_mw$wf$lf$ph$ctl00$ctl01$ctl23$ctl00$ctl00$ctl04$ctl00$ctl02$cn$tx";
const PAY_FIELD = "_mw$wf$lf$ph$ctl00$ctl01$ctl23$ctl00$ctl00$ctl04$ctl01$ctl00$cn$dl";
const DECLARANT_FIELD = "_mw$wf$lf$ph$ctl00$ctl01$ctl02$ctl00$ctl03$ctl00$cn$ctl00$cn";

function withDeclarant(list, tax) {
    if (!tax) return list;
    const at = list.findIndex(x => x.name.includes("Save request"));
    if (at < 0) return list;
    return list.slice(0, at).concat(makeStep("مقدم البيان: " + tax, DECLARANT_FIELD, { [DECLARANT_FIELD + "$tx"]: tax }, "EnterKeyPressed"), list.slice(at));
}

function normalizePlan(plan) {
    const items = ((plan && plan.items) || []).filter(i => i && /^\d{6,12}$/.test(String(i.tariff || "").trim()) && Number(i.value) > 0);
    return {
        transport: plan && plan.transport === "air" ? "air" : "sea",
        regime: String((plan && plan.regime) || "399"),
        shipDate: /^\d{4}-\d{2}-\d{2}$/.test(String((plan && plan.shipDate) || "")) ? String(plan.shipDate) : "",
        declarant: String((plan && plan.declarant) || "").replace(/\D/g, ""),
        items: items.length ? items.map(i => ({ tariff: String(i.tariff).trim(), value: String(Number(i.value)) })) : [{ tariff: "8484900000", value: VALUE }],
    };
}

function headVars(plan) {
    const total = plan.items.reduce((sum, i) => sum + Number(i.value), 0);
    return { invoiceTotal: String(total), itemCount: String(plan.items.length), loadingPlace: plan.transport === "air" ? AIR_LOADING_PLACE : "CNALC" };
}

function regimeStep(plan) {
    const step = makeStep("النظام الجمركي " + plan.regime, REGIME_FIELD, { [REGIME_FIELD + "$tx"]: plan.regime }, "EnterKeyPressed");
    step.vars = headVars(plan);
    return step;
}

const WEIGHT_UNIT = "_mw$ww5$wf$lf$ph$ctl00$ctl01$ctl02$ctl01$ctl23$cn$ctl00$cn";
const ITEM_TYPE_FREE ="ctl02\\$ctl01\\$ctl12\\$cn\\$ctl00\\$cn\\$tx\" type=\"text\" id=";

const FULL_LIST_TYPES = [
    { prefix: "851713", word: "هاتف", code: "47222" },
    { prefix: "851714", word: "هاتف", code: "47222" },
    { prefix: "851718", word: "هاتف", code: "47223" },
];

function fullListVars(tariff) {
    const hit = FULL_LIST_TYPES.find(x => tariff.startsWith(x.prefix));
    return { fullList: "", fullWord: hit ? hit.word : "", itemTypeCode: hit ? hit.code : "" };
}

function itemTypeSteps(group) {
    const open = stepNamed("open tariff search");
    const openType = { ...open, name: "نوع الصنف: فتح القائمة", body: open.body.split("ctl05%24cn%24ctl02%24ctl00").join("ctl12%24cn%24ctl02%24ctl00"), openAlias: "ww6", whenLast: ITEM_TYPE_FREE, unlessVar: "fullList", group, rowPick: "itemTypeRow" };
    const pick = makeStep("نوع الصنف: اختيار", "_mw$ww5$ww6$wf$lf$ph$ctl00$ctl02$ctl02gv", {}, "{{itemTypeRow}}", "Pick");
    const ok = makeStep("نوع الصنف: موافق", "_mw$ww5$ww6$wf$lf$ph$ctl00$ctl03$ctl00", {}, "", "Pick");
    const full = group + "full";
    const L = "_mw$ww5$ww6$wf$lf$ph$ctl00$ctl02$ctl02$ctl00$ctl02$";
    const openFull = { ...open, name: "نوع الصنف: القائمة الكاملة", body: open.body.split("ctl05%24cn%24ctl02%24ctl00").join("ctl13%24cn%24ctl02%24ctl00"), openAlias: "ww6", whenVar: "fullList", needsVar: { name: "fullWord", message: "البند ده مش مربوط بأنواع أصناف، ولازم يتختار له نوع صنف من القائمة الكاملة. الأداة لسه مش عارفة تختاره لوحدها للبند ده" }, group: full };
    const search = makeStep("نوع الصنف: بحث في القائمة الكاملة", "_mw$ww5$ww6$wf$lf$ph$ctl00$ctl02$ctl03$ctl00", { [L + "cn$tx"]: "{{fullWord}}", [L + "ck$ck"]: "on" }, "", "Pick");
    const pickFull = makeStep("نوع الصنف: اختيار من القائمة الكاملة", "_mw$ww5$ww6$wf$lf$ph$ctl00$ctl02$ctl06$ctl06gv", {}, "{{itemTypeRow}}", "Pick");
    return [openType, { ...pick, group }, { ...ok, group }, openFull, { ...search, group: full, rowPick: "itemTypeRow", rowPrefer: "itemTypeCode" }, { ...pickFull, group: full }, { ...ok, group: full }];
}

function buildSteps(plan) {
    const itemStart = steps.findIndex(x => x.name.includes("Payment method + add item"));
    const itemEnd = steps.findIndex(x => x.name.includes("Close item dialog"));
    const head = steps.slice(0, itemStart);
    const item = steps.slice(itemStart, itemEnd + 1);
    const tail = steps.slice(itemEnd + 1);
    const list = [regimeStep(plan)].concat(head.map(x => ({ ...x })));
    plan.items.forEach((it, k) => {
        item.forEach((x, j) => {
            const step = { ...x, name: x.name + (plan.items.length > 1 ? " [بند " + (k + 1) + "]" : "") };
            if (j === 0) step.vars = { tariff: it.tariff, itemValue: it.value, ...fullListVars(it.tariff) };
            if (x.name.includes("Tariff search")) step.check = { text: it.tariff, message: "البند التعريفي " + it.tariff + " مش موجود في التعريفة" };
            if (x.name.includes("Confirm tariff")) Object.assign(step, { popupFails: true, popupAllow: "غير مرتبط بأصناف محددة", popupFlag: "fullList" });
            if (x.name.includes("Save item")) list.push(makeStep("وحدة الوزن KGM", WEIGHT_UNIT, { [WEIGHT_UNIT + "$tx"]: "KGM" }, "EnterKeyPressed", "Country of origin"));
            list.push(step);
            if (x.name.includes("Confirm tariff")) list.push(...itemTypeSteps("itemType" + k));
        });
    });
    return list.concat(tail.map(x => ({ ...x })));
}

function replaySteps(plan) {
    const savedIndex = steps.findIndex(x => x.name.includes("Save request"));
    const invoice = { ...stepNamed("Invoice total"), vars: headVars(plan) };
    const list = [regimeStep(plan), invoice,
        makeStep("عدد بنود الفاتورة", COUNT_FIELD, { [COUNT_FIELD]: "{{itemCount}}" }),
        makeStep("أسلوب السداد", PAY_FIELD, { [PAY_FIELD]: "Open Account" })]
        .concat(steps.slice(savedIndex).map(x => ({ ...x })));
    return { list, state: { vars: {}, map: { ww4: "ww4", ww5: "ww5", ww6: "ww6" }, seen: [], known: [] } };
}

const tokenLocks = new WeakMap();
let eservicesLogins = Promise.resolve();
const BATCH_WORKERS = Math.max(1, Number(process.env.ACID_WORKERS) || 3);
const exporterChecks = new Map();
const EXPORTER_FINE_MS = 5 * 60 * 1000;
const EXPORTER_DOWN_MS = 60 * 1000;
const EXPORTER_ASK_MS = 8000;

const PINNED_HOSTS = ["eservices.nafeza.gov.eg", "sandbox.nafeza.gov.eg", "api-sandbox.nafeza.gov.eg"];

function canConnect(address) {
    return new Promise(resolve => {
        const socket = net.connect({ host: address, port: 443 });
        const done = ok => { socket.destroy(); resolve(ok); };
        socket.setTimeout(700, () => done(false));
        socket.on("connect", () => done(true));
        socket.on("error", () => done(false));
    });
}

async function reachableAddress(host) {
    const found = await dns.promises.lookup(host, { all: true, family: 4 }).catch(() => []);
    const addresses = [...new Set(found.map(a => a.address))];
    if (addresses.length < 2) return null;
    const results = await Promise.all(addresses.map(canConnect));
    const index = results.indexOf(true);
    return index < 0 ? null : addresses[index];
}

async function networkArgs(log) {
    const rules = [];
    for (const host of PINNED_HOSTS) {
        const address = await reachableAddress(host);
        if (!address) continue;
        rules.push("MAP " + host + " " + address);
        if (log) log("الشبكة: " + host + " ← " + address);
    }
    for (const host of ["*.google-analytics.com", "*.googletagmanager.com", "*.appdynamics.com", "*.eum-appdynamics.com", "*.signalfx.com", "*.splunkcloud.com"])
        rules.push("MAP " + host + " ~NOTFOUND");
    return ["--host-resolver-rules=" + rules.join(",")];
}

async function blockHeavy(context) {
    await context.route("**/*", route => {
        const request = route.request();
        const type = request.resourceType();
        if ((type === "image" || type === "font" || type === "media") && !/UrlProxyHandler.axd/.test(request.url()) && !isTeach())
            return route.abort();
        if (/google-analytics|googletagmanager|appdynamics|splunk-apm|eumcollector/.test(request.url()))
            return route.abort();
        return route.continue();
    });
}

function allowLocalSigner(dir, origin) {
    const file = path.join(dir, "Default", "Preferences");
    let prefs = {};
    try { prefs = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    const exceptions = (((prefs.profile = prefs.profile || {}).content_settings = prefs.profile.content_settings || {}).exceptions = prefs.profile.content_settings.exceptions || {});
    const now = String((Date.now() + 11644473600000) * 1000);
    const allow = { last_modified: now, setting: 1 };
    for (const kind of ["loopback_network", "local_network_access", "local_network"])
        exceptions[kind] = { ...(exceptions[kind] || {}), [origin + ",*"]: allow };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(prefs));
}

const openUrl = id => "https://eservices.nafeza.gov.eg/NafezaIPSYSTest/OpenIDConnectLogin.aspx?Service=OpenDocument&RecordType=7003&TypeCode=1000&SubTypeCode=0&RSPAgency=EMOFECA&DocumentID=" + id;

const AIR_LOADING_PLACE = config.airLoadingPlace || "CNPVG";
const AIR_PORT = Object.assign({ code: "EGCAI", type: 1, name: "القاهرة" }, config.airArrivalPort || {});

function applyTransport(body, transport) {
    if (transport !== "air") return body;
    body.mode_of_transport = 4;
    body.destination_port = AIR_PORT.code;
    for (const org of body.foreign_organizations || [])
        for (const inv of org.invoices || [])
            inv.arrivalPort = { code: AIR_PORT.code, type: AIR_PORT.type, name: AIR_PORT.name };
    return body;
}

function createBody(exporter, org, account, transport, shipDate) {
    const pad = n => String(n).padStart(2, "0");
    const day = 24 * 60 * 60 * 1000;
    const date = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    const dateTime = d => date(d) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":00";
    const now = new Date();
    const stamp = String(now.getTime()).slice(-8);
    const problem = shippingProblem(shipDate, transport, now);
    if (problem)
        throw new ToolError("data", problem + ". عدّله من بيانات ACID");
    const times = shipDate ? shippingTimes(shipDate, transport, now) : { departure: new Date(now.getTime() + day), arrival: new Date(now.getTime() + 3 * day) };
    const values = {
        importerId: String(org ? org.id : IMPORTER_ID),
        invoiceNumber: "INV-" + stamp,
        purchaseOrder: "PO-" + stamp,
        invoiceDate: date(now),
        purchaseOrderDate: date(new Date(now.getTime() - 7 * day)),
        departureTime: dateTime(times.departure),
        arrivalTime: dateTime(times.arrival),
    };
    const body = JSON.parse(createBodyTemplate.replace(/\{\{(\w+)\}\}/g, (all, key) => values[key]));
    if (org) {
        const phone = (account && account.mobile) || body.importer.phone;
        Object.assign(body.importer, {
            id: org.id,
            name: org.name,
            address: org.address || body.importer.address,
            tax_number: org.tax_number,
            commercial_registration: org.commercial_registration || "",
            city: config.importerCity || body.importer.city,
            city_code: config.importerCityCode || body.importer.city_code,
            phone,
            fax: phone,
        });
    }
    if (exporter) {
        const target = body.foreign_organizations[0];
        const identifier = exporter.reg_number || exporter.vat_number || "";
        Object.assign(target, {
            name: exporter.name,
            network_id: exporter.network_id,
            branch: exporter.branch || "",
            reg_number: exporter.reg_number || "",
            vat_number: exporter.vat_number || "",
            country_code: exporter.country_code,
            country: exporter.country || target.country,
            identifier_number: identifier,
            identifier_type: exporter.reg_number ? 2 : 1,
        });
        if (exporter.country_code !== "CN") {
            target.invoices[0].exporterCountry = exporter.country || "";
        }
    }
    return JSON.stringify(applyTransport(body, transport));
}

const WIN32 = "Add-Type -Name W -Namespace U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern int GetWindowLong(IntPtr h, int i); [DllImport(\"user32.dll\")] public static extern int SetWindowLong(IntPtr h, int i, int v);'; ";

function runPowerShell(script) {
    return new Promise(resolve => {
        require("child_process").execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 40000 }, (error, stdout) => resolve(error ? "" : String(stdout).trim()));
    });
}

async function hideBrowserWindow(marker) {
    if (process.platform !== "win32") return null;
    const script = WIN32 + "foreach ($i in 1..120) { $p = Get-CimInstance Win32_Process -Filter \"CommandLine LIKE '%--acid-marker=" + marker + "%'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1; if ($p) { $h = (Get-Process -Id $p.ProcessId).MainWindowHandle; if ($h -ne 0) { $x = [U.W]::GetWindowLong($h, -20); [U.W]::ShowWindow($h, 0) | Out-Null; [U.W]::SetWindowLong($h, -20, ($x -bor 0x80) -band (-bnot 0x40000)) | Out-Null; [U.W]::ShowWindow($h, 4) | Out-Null; '' + [int64]$h + ':' + $x; break } }; Start-Sleep -Milliseconds 100 }";
    const out = await runPowerShell(script);
    return /^\d+:-?\d+$/.test(out) ? out : null;
}

function wipeProfileKeepCache(dir) {
    const keep = ["Cache", "Code Cache"];
    const inner = path.join(dir, "Default");
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
        if (name !== "Default") fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
    let innerNames = [];
    try { innerNames = fs.readdirSync(inner); } catch { return; }
    for (const name of innerNames) {
        if (!keep.includes(name)) fs.rmSync(path.join(inner, name), { recursive: true, force: true });
    }
}

class AcidSession {
    constructor(onLog) {
        this.onLog = onLog || (() => {});
        this.context = null;
        this.page = null;
        this.user = null;
        this.pass = null;
    }

    log(message) {
        this.onLog(new Date().toISOString().slice(11, 19) + " " + message);
    }

    async cancelStart() {
        this.startToken = null;
        await this.close();
    }

    async start(user, pass, show) {
        const token = {};
        this.startToken = token;
        const stillMine = () => { if (this.startToken !== token) throw new ToolError("cancelled", "الدخول اتلغى عشان بدأ دخول بمستخدم تاني"); };
        await this.close();
        stillMine();
        this.user = user;
        this.pass = pass;
        this.userChanged = this.forgetOtherUser(user);
        if (!browserPath)
            throw new ToolError("setup", "مفيش Chrome ولا Edge على الجهاز");
        this.log("المتصفح: " + path.basename(browserPath));
        this.show = show;
        allowLocalSigner(profileDir, "https://eservices.nafeza.gov.eg:443");
        this.netArgs = await networkArgs(line => this.log(line));
        stillMine();
        this.context = await chromium.launchPersistentContext(profileDir, { headless: !show, locale: "ar-EG", viewport: { width: 1400, height: 900 }, executablePath: browserPath, args: this.netArgs });
        if (this.userChanged) await this.context.clearCookies().catch(() => {});
        this.portalPage = this.context.pages()[0] || await this.context.newPage();
        this.ePage = await this.context.newPage();
        this.page = this.portalPage;
    }

    debug(m) { if (process.env.ACID_DEBUG) console.log(new Date().toISOString().slice(11, 19) + " [debug] " + m); }

    usePortal() { this.page = this.portalPage; }
    useEservices() { this.page = this.ePage; }

    async closeWorkers() {
        for (const browser of this.workerBrowsers || []) await browser.close().catch(() => {});
        this.workerBrowsers = [];
        if (this.eContext) { this.eContext = null; this.ePage = null; }
    }

    async newWorker(n) {
        const state = await this.context.storageState();
        state.cookies = state.cookies.filter(c => /eservices/i.test(c.domain) === false);
        const browser = await chromium.launch({ headless: !this.show, executablePath: browserPath, args: this.netArgs || [] });
        this.workerBrowsers = this.workerBrowsers || [];
        this.workerBrowsers.push(browser);
        const context = await browser.newContext({ storageState: state, locale: "ar-EG", viewport: { width: 1400, height: 900 } });
        await blockHeavy(context);
        const worker = Object.create(this);
        worker.context = context;
        worker.ePage = null;
        worker.eContext = null;
        worker.eReady = false;
        worker.log = line => this.log("[" + n + "] " + line);
        return worker;
    }

    async close() {
        clearInterval(this.warmTimer);
        this.warmPage = null;
        await this.closeWorkers();
        if (this.context) await this.context.close().catch(() => {});
        this.context = null;
        this.verifier = null;
        this.page = null;
        this.portalPage = null;
        this.ePage = null;
    }

    async go(url, timeout, page) {
        page = page || this.page;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeout || 60000 });
                return;
            } catch (e) {
                const message = String(e.message || e);
                if (/interrupted by another navigation|ERR_ABORTED|frame was detached/i.test(message)) {
                    await this.settle(page);
                    if (attempt < 3) continue;
                    return;
                }
                if (/ERR_|Timeout/i.test(message) && attempt < 3) {
                    this.log("فتح الصفحة فشل (" + message.split("\n")[0].slice(0, 80) + ")، إعادة");
                    await page.waitForTimeout(2000 * attempt);
                    continue;
                }
                throw new ToolError("network", "مش قادر يفتح " + url, [message.split("\n")[0]]);
            }
        }
    }

    async settle(page) {
        page = page || this.page;
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        await page.waitForTimeout(500);
    }

    async ssoIfNeeded(page) {
        page = page || this.page;
        const onSso = () => page.url().includes("sso-sandbox.nafeza.gov.eg");
        const documentStamp = () => page.evaluate(() => performance.timeOrigin).catch(() => 0);
        for (let round = 0; round < 6; round++) {
            await page.waitForLoadState("domcontentloaded").catch(() => {});
            if (!onSso()) return;
            const password = page.locator('input[type="password"]:visible');
            const submit = page.locator('button[type="submit"]:visible');
            await Promise.race([
                password.first().waitFor({ timeout: 15000 }),
                submit.first().waitFor({ timeout: 15000 }),
                page.waitForURL(u => !u.href.includes("sso-sandbox.nafeza.gov.eg"), { timeout: 15000 }),
            ]).catch(() => {});
            if (!onSso()) return;
            const before = await documentStamp();
            if (await password.count()) {
                await page.locator('input[type="text"]:visible').first().fill(this.user);
                await password.first().fill(this.pass);
                await page.locator('form button[type="submit"]:visible').first().click();
                this.log("SSO: تم إدخال المستخدم");
            } else if (await submit.count()) {
                await submit.first().click();
                this.log("SSO: تأكيد الصلاحيات");
            } else {
                continue;
            }
            for (let i = 0; i < 200; i++) {
                await page.waitForTimeout(100);
                if (!onSso()) break;
                const now = await documentStamp();
                if (now && now !== before) break;
            }
            if (onSso()) {
                const said = await page.evaluate(() => document.body.innerText).catch(() => "");
                if (/ReCAPTCHA|اختبار التحقق/i.test(said)) throw new ToolError("captcha", "الـ SSO رفض الدخول بسبب الـ ReCAPTCHA (بيحصل لما الدخول يتكرر كتير ورا بعض). استنى 5 دقايق ودوس دخول مرة واحدة", [said.slice(0, 300)]);
            }
        }
        if (page.url().includes("sso-sandbox.nafeza.gov.eg")) {
            const text = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => "");
            if (/no healthy upstream|Service Unavailable/i.test(text)) throw new ToolError("network", "الـ SSO بتاع الـ sandbox واقع دلوقتي، جرّب بعد شوية", [text.slice(0, 200)]);
            throw new ToolError("session", "الدخول على الـ SSO فشل: راجع اسم المستخدم والباسورد في config.json، أو شاشة الدخول اتغيرت", [text.replace(/\s+/g, " ").slice(0, 300)]);
        }
    }

    async waitUrl(test, timeout, page) {
        page = page || this.page;
        const end = Date.now() + timeout;
        while (Date.now() < end) {
            if (test(page.url())) return true;
            await page.waitForTimeout(100);
        }
        return test(page.url());
    }

    async portalState(timeout) {
        const page = this.portalPage;
        const end = Date.now() + timeout;
        while (Date.now() < end) {
            if (/\/login|\/error\//.test(page.url())) return "login";
            const ready = await page.evaluate(() => !!(window.useNuxtApp && useNuxtApp().$declarationsRepository)).catch(() => false);
            if (ready && !/\/login|\/error\//.test(page.url())) return "ready";
            await page.waitForTimeout(100);
        }
        return /\/login|\/error\//.test(page.url()) ? "login" : "unknown";
    }

    async signIn(fresh) {
        if (this.signingIn) return this.signingIn;
        this.signingIn = this.doSignIn(fresh);
        try { return await this.signingIn; } finally { this.signingIn = null; }
    }

    async startSso(page) {
        const base = "https://sandbox.nafeza.gov.eg";
        const api = this.context.request;
        const csrf = await api.get(base + "/api/auth/csrf", { timeout: 15000 });
        const token = (await csrf.json()).csrfToken;
        if (!token) throw new Error("no csrf token");
        const started = await api.post(base + "/api/auth/signin/SSO", { form: { csrfToken: token, callbackUrl: base + "/ar/aci", json: "true" }, timeout: 15000 });
        const target = String((await started.json()).url || "");
        if (!target.includes("sso-sandbox.nafeza.gov.eg")) throw new Error("no sso url");
        await this.go(target, 0, page);
    }

    async doSignIn(fresh) {
        const page = this.portalPage;
        if (fresh)
            this.log("الجلسة القديمة خلصت، دخول جديد");
        this.log("الدخول على sandbox.nafeza.gov.eg");
        const loginUrl = "https://sandbox.nafeza.gov.eg/ar/login?callbackUrl=" + encodeURIComponent("https://sandbox.nafeza.gov.eg/ar/aci");
        for (let attempt = 1; attempt <= 3; attempt++) {
            const byRequests = await ssoByRequests(page.context(), this.user, this.pass, line => this.log(line)).then(() => true).catch(e => { this.debug("sso by requests: " + e.message); return false; });
            const direct = byRequests || await this.startSso(page).then(() => true).catch(() => false);
            if (!direct) {
                await this.go(loginUrl, 0, page);
                await page.waitForFunction(() => [...document.querySelectorAll("a,button")].some(e => e.textContent.trim() === "تسجيل الدخول"), null, { timeout: 15000 }).catch(() => {});
                await page.evaluate(() => { const els = [...document.querySelectorAll("a,button")].filter(e => e.textContent.trim() === "تسجيل الدخول"); if (els.length) els[els.length - 1].click(); }).catch(() => {});
                await this.waitUrl(u => u.includes("sso-sandbox.nafeza.gov.eg") || (u.startsWith("https://sandbox.nafeza.gov.eg/") && !u.includes("/login") && !u.includes("/api/auth")), 20000, page);
            }
            if (!byRequests) {
                await this.ssoIfNeeded(page);
                await this.waitUrl(u => u.startsWith("https://sandbox.nafeza.gov.eg/") && !u.includes("/login") && !u.includes("/api/auth"), 60000, page);
                if (page.url().includes("/error/")) { this.log("الدخول رجع صفحة خطأ، إعادة (" + attempt + ")"); continue; }
            }
            if (byRequests || !page.url().startsWith("https://sandbox.nafeza.gov.eg/ar/aci"))
                await this.go("https://sandbox.nafeza.gov.eg/ar/aci", 0, page);
            if (await this.portalState(15000) === "ready" && await this.tokenWorks()) { this.signedInAt = Date.now(); return; }
            if (/\/login|\/error\//.test(page.url()) === false) {
                this.log("البوابة بطيئة، فتح الصفحة تاني من غير دخول جديد");
                await this.go("https://sandbox.nafeza.gov.eg/ar/aci", 0, page);
                if (await this.portalState(45000) === "ready" && await this.tokenWorks()) { this.signedInAt = Date.now(); return; }
            }
            this.log("الدخول لسه ماكملش، إعادة (" + attempt + ")");
            await this.context.clearCookies();
        }
        throw new ToolError("session", "الدخول على بوابة الـ sandbox ماكملش بعد 3 محاولات", [page.url()]);
    }

    async tokenWorks() {
        return this.portalPage.evaluate(async () => {
            try { await useNuxtApp().$declarationsRepository.getDeclarationsList({ page: 1, per_page: 1 }); return true; }
            catch { return false; }
        }).catch(() => false);
    }

    async portalReady() {
        const page = this.portalPage;
        if (page.url().startsWith("https://sandbox.nafeza.gov.eg/ar") && !/\/login|\/error\//.test(page.url()) && await this.portalState(500) === "ready")
            return;
        const session = await hasPortalSession(page.context()).catch(() => true);
        if (!session) {
            await this.signIn();
            return;
        }
        await this.go("https://sandbox.nafeza.gov.eg/ar/aci", 0, page);
        if (await this.portalState(15000) !== "ready")
            await this.signIn();
    }

    async portalCall(method, url, body) {
        const page = this.portalPage;
        for (let attempt = 1; attempt <= 4; attempt++) {
            await this.portalReady();
            const auth = await this.portalHeaders(page);
            let result = auth.headers
                ? await page.evaluate(async ({ method, url, body, headers }) => {
                    try {
                        const r = await fetch(url, { method, headers, body: body || undefined });
                        return { status: r.status, json: await r.json().catch(() => ({})) };
                    } catch (e) {
                        return { networkError: String(e).slice(0, 150) };
                    }
                }, { method, url, body, headers: auth.headers }).catch(e => ({ pageError: String(e).split("\n")[0].slice(0, 150) }))
                : auth;
            if (result.networkError && auth.headers) {
                const direct = await page.context().request.fetch(url, { method, headers: auth.headers, data: body || undefined, timeout: 60000 }).catch(() => null);
                if (direct) {
                    const text = await direct.text().catch(() => "");
                    let json;
                    try { json = JSON.parse(text); } catch { json = { message: text.replace(/\s+/g, " ").slice(0, 300) }; }
                    result = { status: direct.status(), json };
                }
            }
            if (result.status === 429)
                throw new ToolError("quota", "البوابة موقّفة الطلبات مؤقتاً عشان اتبعتلها طلبات كتير (Rate limit). استنى شوية وجرّب تاني", [String((result.json && result.json.message) || "429")]);
            if (result.pageError || result.sessionError || result.status === 401) {
                if (result.status === 401) this.log("api-sandbox رجع 401، دخول تاني");
                await this.signIn(true);
                continue;
            }
            if (result.networkError) {
                this.log("مشكلة شبكة مع api-sandbox (" + result.networkError + ")، إعادة (" + attempt + ")");
                await page.waitForTimeout(2000 * attempt);
                continue;
            }
            if (method === "GET" && result.status >= 500 && attempt < 4) {
                this.log("api-sandbox رجع " + result.status + "، إعادة (" + attempt + ")");
                await page.waitForTimeout(2000 * attempt);
                continue;
            }
            return result;
        }
        throw new ToolError("session", "مش قادر يكلم بوابة الـ sandbox بعد 4 محاولات (جلسة أو شبكة)");
    }

    portalHeaders(page) {
        const previous = tokenLocks.get(page) || Promise.resolve();
        const current = previous.then(() => page.evaluate(async () => {
            const headers = {};
            let lastError = "";
            for (let tryToken = 0; tryToken < 3 && !headers.Authorization; tryToken++) {
                const original = XMLHttpRequest.prototype.setRequestHeader;
                XMLHttpRequest.prototype.setRequestHeader = function (k, v) { headers[k] = v; return original.apply(this, arguments); };
                try { await useNuxtApp().$declarationsRepository.getDeclarationsList({ page: 1, per_page: 1 }); }
                catch (e) { lastError = String(e).slice(0, 120); delete headers.Authorization; }
                finally { XMLHttpRequest.prototype.setRequestHeader = original; }
                if (!headers.Authorization) await new Promise(r => setTimeout(r, 1000));
            }
            if (!headers.Authorization) return { sessionError: lastError || "no token" };
            return { headers };
        }).catch(e => ({ pageError: String(e).split("\n")[0].slice(0, 150) })));
        tokenLocks.set(page, current);
        return current;
    }

    forgetOtherUser(user) {
        const file = path.join(path.dirname(profileDir), "last-user.txt");
        let last = "";
        try { last = fs.readFileSync(file, "utf8").trim(); } catch { }
        const current = String(user || "").trim().toUpperCase();
        if (last !== current) {
            if (last) this.log("آخر دخول كان بـ " + last + "، مسح الجلسة القديمة");
            wipeProfileKeepCache(profileDir);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, current);
        return last !== current;
    }

    async getUserInfo() {
        const url = "https://api-sandbox.nafeza.gov.eg/v1/organizations-and-accounts/users-requests/user-organizations";
        const result = await this.portalCall("GET", url);
        const orgs = result.json && result.json.organizations;
        if (result.status !== 200 || !Array.isArray(orgs))
            throw new ToolError("api", "مش قادر يجيب الشركة المربوطة بالـ user (" + result.status + "): الـ API ممكن يكون اتغير", ["GET " + url, JSON.stringify(result.json).slice(0, 300)]);
        if (!orgs.length)
            throw new ToolError("session", "الـ user ده مش مربوط بأي شركة على الـ sandbox");
        const missing = ["id", "name", "tax_number"].filter(k => !(k in orgs[0]));
        if (missing.length)
            throw new ToolError("api", "شكل بيانات الشركة اتغير: الحقول دي مش موجودة", missing);
        this.account = result.json.account || {};
        this.organizations = orgs;
        if (!this.org || !orgs.some(o => o.id === this.org.id)) this.org = orgs[0];
        return { account: this.account, organizations: orgs };
    }

    selectOrganization(id) {
        const org = (this.organizations || []).find(o => String(o.id) === String(id));
        if (!org) throw new ToolError("setup", "الشركة دي مش من شركات الـ user");
        this.org = org;
        return org;
    }

    async getExporters() {
        if (!this.org) await this.getUserInfo();
        const url = "https://api-sandbox.nafeza.gov.eg/v1/aci/foreign-organizations/most-used/" + this.org.id;
        const result = await this.portalCall("GET", url);
        if (result.status !== 200 || !Array.isArray(result.json.data))
            throw new ToolError("api", "تحميل المصدّرين فشل (" + result.status + "): الـ API ممكن يكون اتغير", ["GET " + url, JSON.stringify(result.json).slice(0, 300)]);
        const missing = ["name", "network_id", "country_code"].filter(k => result.json.data.length && !(k in result.json.data[0]));
        if (missing.length)
            throw new ToolError("api", "شكل رد المصدّرين اتغير: الحقول دي مش موجودة", missing);
        return result.json.data;
    }

    async findNewExporter(onFound, onReady) {
        if (!this.context) throw new ToolError("login", "سجّل دخول الأول");
        const state = await this.context.storageState();
        const marker = "acidexp" + Date.now();
        const hidden = hideBrowserWindow(marker);
        const finderDir = path.join(path.dirname(profileDir), "finder-profile");
        const browser = await chromium.launchPersistentContext(finderDir, { headless: false, locale: "ar-EG", viewport: null, executablePath: browserPath, args: (this.netArgs || []).concat(["--window-position=-32000,-32000", "--window-size=1400,900", "--acid-marker=" + marker]) });
        this.finderBrowser = browser;
        try {
            await browser.clearCookies();
            await browser.addCookies(state.cookies);
            await browser.addInitScript(origins => {
                if (sessionStorage.getItem("acidSeeded")) return;
                const mine = origins.find(o => o.origin === location.origin);
                if (!mine) return;
                sessionStorage.setItem("acidSeeded", "1");
                localStorage.clear();
                for (const item of mine.localStorage) localStorage.setItem(item.name, item.value);
            }, state.origins);
            const page = browser.pages()[0] || await browser.newPage();
            let found = [];
            page.on("response", async response => {
                if (!response.url().includes("/v1/foreign-organization/find-for-aci") || response.request().method() !== "POST") return;
                const json = await response.json().catch(() => null);
                if (!json) return;
                const data = Array.isArray(json) ? json : json.data;
                const list = (Array.isArray(data) ? data : Array.isArray(data && data.data) ? data.data : data ? [data] : [])
                    .filter(e => e && e.name && e.network_id);
                if (!list.length) {
                    this.log("البحث ماجابش مصدّر، جرّب بيانات تانية");
                    return;
                }
                found = list;
                onFound(list);
                browser.close().catch(() => {});
            });
            this.log("بجهّز صفحة إضافة مصدّر في البوابة");
            const started = Date.now();
            await page.goto("https://sandbox.nafeza.gov.eg/ar/aci", { waitUntil: "domcontentloaded", timeout: 90000 });
            try {
                const times = await this.openExporterSearch(page);
                this.log("تجهيز صفحة الإضافة خد " + ((Date.now() - started) / 1000).toFixed(1) + "ث: " + times);
                this.log("الصفحة جاهزة: اكتب الرقم التعريفي ونوعه ودولة المصدّر ودوس «ابحث»، والأداة هتضيفه لوحدها");
            } catch (e) {
                this.log("مقدرتش أوصل لنافذة إضافة المصدّر لوحدي (" + e.message.split("\n")[0] + "): كمّل من الصفحة: طلب جديد ← أضف مُصدر أجنبي ← البحث عن مُصدرين آخرين");
            }
            await this.bringToFront(page, await hidden);
            if (onReady) onReady();
            await new Promise(resolve => {
                browser.on("close", resolve);
                setTimeout(resolve, 15 * 60 * 1000);
            });
            return found;
        } finally {
            this.finderBrowser = null;
            await browser.close().catch(() => {});
        }
    }

    async closeExporterFinder() {
        const browser = this.finderBrowser;
        if (!browser) return;
        this.finderReplaced = true;
        await browser.close().catch(() => {});
    }

    async bringToFront(page, hwnd) {
        const cdp = await page.context().newCDPSession(page).catch(() => null);
        const { windowId } = cdp ? await cdp.send("Browser.getWindowForTarget").catch(() => ({})) : {};
        if (windowId) {
            await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } }).catch(() => {});
            await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: 40, top: 40, width: 1400, height: 900 } }).catch(() => {});
        }
        if (hwnd) {
            const [handle, style] = hwnd.split(":");
            await runPowerShell(WIN32 + "$h = [IntPtr]" + handle + "; [U.W]::ShowWindow($h, 0) | Out-Null; [U.W]::SetWindowLong($h, -20, " + style + ") | Out-Null; [U.W]::ShowWindow($h, 3) | Out-Null; $w = New-Object -ComObject WScript.Shell; foreach ($i in 1..3) { $w.SendKeys('%'); if ([U.W]::SetForegroundWindow($h)) { break }; Start-Sleep -Milliseconds 300 }");
            return;
        }
        await page.bringToFront().catch(() => {});
        if (windowId) {
            await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } }).catch(() => {});
            await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } }).catch(() => {});
        }
    }

    async openExporterSearch(page) {
        const marks = [];
        let last = Date.now();
        const mark = name => { marks.push(name + " " + ((Date.now() - last) / 1000).toFixed(1) + "ث"); last = Date.now(); };
        const choose = async (id, match) => {
            const list = page.locator(".m-select-list:visible").last();
            const items = list.locator("button, [role=option], li");
            await page.locator("#" + id).waitFor({ timeout: 30000 });
            for (let attempt = 1; ; attempt++) {
                await page.locator("#" + id).click({ force: true });
                let opened = await items.first().waitFor({ timeout: 500 }).then(() => true, () => false);
                if (!opened && await list.isVisible().catch(() => false))
                    opened = await items.first().waitFor({ timeout: 3000 }).then(() => true, () => false);
                if (opened) break;
                if (attempt >= 30) throw new Error("القايمة " + id + " مافتحتش");
            }
            const texts = (await items.allInnerTexts()).map(t => t.trim()).filter(Boolean);
            const text = texts.find(t => match.test(t)) || texts[0];
            await items.filter({ hasText: text }).first().click();
            await list.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
        };
        const pickDate = async (id, skip) => {
            const input = page.locator("#" + id);
            await input.click({ force: true });
            const panel = page.locator(".m-popover-panel:visible").last();
            await panel.waitFor({ timeout: 10000 });
            let days = panel.locator("button.--mini:not([disabled])");
            await days.first().waitFor({ timeout: 3000 }).catch(() => {});
            if (await days.count() <= skip) {
                await panel.locator("button.--xs").nth(1).click();
                await page.waitForTimeout(400);
                days = panel.locator("button.--mini:not([disabled])");
            }
            await days.nth(skip).click();
            for (let i = 0; i < 20 && !(await input.inputValue().catch(() => "")); i++) await page.waitForTimeout(50);
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "hidden", timeout: 1500 }).catch(() => {});
        };
        const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        await page.getByText("طلب جديد", { exact: true }).first().click({ timeout: 60000 });
        mark("الصفحة");
        await choose("new_request_organization_name", new RegExp(escape(this.org ? this.org.name : ".")));
        await choose("new_request_request_type", /تجار/);
        await choose("new_request_mode_of_transport", /بحر/);
        await page.getByText("استمرار", { exact: true }).click();
        mark("طلب جديد");
        await page.waitForURL(/\/aci\/commercial/, { timeout: 60000 });
        const port = await page.locator("input[id^='port-select']").first();
        await port.waitFor({ timeout: 60000 });
        mark("فتح النموذج");
        await choose(await port.getAttribute("id"), /الإسكندرية|الاسكندرية/);
        await choose("aci_submission_system_input", /قطعي/);
        await pickDate("aci_departure_date_input", 1);
        await pickDate("aci_arrival_date_input", 2);
        mark("بيانات الشحنة");
        await page.locator("button:visible").filter({ hasText: "أضف مُصدر أجنبي" }).first().click();
        await page.locator(".modal.show button:visible, .modal.show a:visible").filter({ hasText: "البحث عن مُصدرين آخرين" }).first().click({ timeout: 30000 });
        mark("نافذة البحث");
        return marks.join(" · ");
    }

    async createMany(exporter, count) {
        await this.portalReady();
        if (!(await this.tokenWorks()))
            await this.signIn(true);
        this.log("إنشاء " + count + " طلب مبدئي مع بعض (create/commercial)");
        const settled = await Promise.allSettled(Array.from({ length: count }, () => this.createPreliminary(exporter, true)));
        const out = [];
        for (const s of settled) {
            if (s.status === "fulfilled") { out.push(s.value); continue; }
            this.log("طلب مبدئي فشل (" + s.reason.message + ")، إعادة لوحده");
            try { out.push(await this.createPreliminary(exporter, true)); }
            catch (e) { out.push({ error: e }); }
        }
        const ok = out.filter(p => !p.error).map(p => p.number);
        this.log("الطلبات المبدئية: " + (ok.join("، ") || "ولا واحد"));
        return out;
    }

    async findDocumentIds(wanted) {
        await this.portalReady();
        return this.portalPage.evaluate(async wanted => {
            const repo = useNuxtApp().$declarationsRepository;
            const head = await repo.getDeclarationsList({ page: 1, per_page: 50 });
            const size = (head.data || []).length || 50;
            const last = Math.max(1, Math.ceil((head.total || 0) / size));
            const found = {};
            const take = list => {
                for (const row of list.data || []) {
                    const acid = (String(row.official_number || "").match(/[0-9]{19}/) || [])[0];
                    if (acid && row.document_id) found[acid] = String(row.document_id);
                }
            };
            take(head);
            const pages = [];
            for (let page = last; page >= 2; page--) pages.push(page);
            while (pages.length && !found[wanted]) {
                const lists = await Promise.all(pages.splice(0, 6).map(page => repo.getDeclarationsList({ page, per_page: size }).catch(() => ({ data: [] }))));
                lists.forEach(take);
            }
            return found;
        }, wanted);
    }

    async readAcidsFromPortal(numbers) {
        try {
            await this.portalReady();
            return await this.portalPage.evaluate(async (nums) => {
                const repo = useNuxtApp().$declarationsRepository;
                const per = 50;
                const head = await repo.getDeclarationsList({ page: 1, per_page: per });
                const size = (head.data || []).length || per;
                const last = Math.max(1, Math.ceil((head.total || 0) / size));
                let rows = [];
                for (const page of [0, 1, 2, 3, 4].map(n => last - n).filter(p => p >= 1)) {
                    const list = page === 1 ? head : await repo.getDeclarationsList({ page, per_page: per });
                    rows = rows.concat(list.data || []);
                }
                const found = {};
                for (const n of nums) {
                    const row = rows.find(x => String(x.initial_number) === String(n));
                    const m = row && String(row.official_number || "").match(/\d{19}/);
                    if (m) found[n] = m[0];
                }
                return found;
            }, numbers);
        } catch { return {}; }
    }

    async acidFor(preliminary) {
        return this.readAcid(preliminary.documentId);
    }

    async runBatch(exporter, count, onItem) {
        await this.closeVerifier();
        await this.closeWorkers();
        await this.portalReady();
        if (!(await this.tokenWorks()))
            await this.signIn(true);
        await this.exporterGuard(exporter, true);

        const createNext = async (n) => {
            for (let attempt = 1; attempt <= 3; attempt++) {
                this.log("إنشاء الطلب المبدئي " + n + (attempt > 1 ? " (محاولة " + attempt + ")" : ""));
                try {
                    const p = isTeach() ? await this.createPreliminaryPortal(exporter) : await this.createPreliminary(exporter, true);
                    this.log("الطلب المبدئي " + n + " جاهز: " + p.number);
                    return p;
                } catch (e) {
                    if (attempt === 3 || ["api", "quota", "data", "lookup", "lookupMaybe"].includes(e.kind)) return { error: e };
                    this.log("إنشاء الطلب المبدئي " + n + " فشل (" + e.message + ")، إعادة");
                    await this.portalPage.waitForTimeout(3000 * attempt);
                }
            }
        };

        const workerCount = Math.min(count, BATCH_WORKERS);
        await this.resetEservices();
        const workers = [this];
        for (let w = 2; w <= workerCount; w++) workers.push(await this.newWorker(w));
        if (workerCount > 1) this.log("تشغيل " + workerCount + " طلبات مع بعض، كل واحد في جلسة eservices لوحده");

        const results = new Array(count);
        let next = 0;
        let creating = 0;
        const waiting = [];
        const limited = async (fn) => {
            while (creating >= workerCount) await new Promise(resolve => waiting.push(resolve));
            creating++;
            try { return await fn(); }
            finally { creating--; const resolve = waiting.shift(); if (resolve) resolve(); }
        };
        const created = Array.from({ length: count }, (_, i) => limited(() => createNext(i + 1)));
        const warmId = this.warmDocument();
        const warmed = new Map(workers.map(worker => [worker, worker.warmEservices(warmId)]));

        const work = async (worker) => {
            while (next < count) {
                const i = next++;
                const p = await created[i];
                let item;
                if (p.error) {
                    item = { index: i + 1, error: { kind: p.error.kind || "unknown", message: p.error.message, details: p.error.details || [], guide: p.error.guide || "" } };
                } else {
                    await warmed.get(worker);
                    worker.log("—— ACID " + (i + 1) + " من " + count + " (الرقم المبدئي " + p.number + ")");
                    try {
                        const r = await worker.run(null, p);
                        const expected = normalizePlan(this.plan).transport === "air" ? "4" : "1";
                        if (r.acid && r.acid[9] !== expected)
                            worker.log("تنبيه: الـ ACID " + r.acid + " الرقم العاشر فيه " + r.acid[9] + " مش " + expected + " (" + (expected === "4" ? "جوي" : "بحري") + ")");
                        item = { index: i + 1, ...r, docs: this.makeDocs(p, r.acid) };
                    } catch (e) {
                        item = { index: i + 1, preliminary: p.number, documentId: p.documentId, body: p.body, resumable: !worker.stepsStarted || !!e.stash, stash: e.stash || null, error: { kind: e.kind || "unknown", message: e.message, details: e.details || [], guide: e.guide || "" } };
                    }
                }
                results[i] = item;
                if (onItem) onItem(item);
            }
        };
        await Promise.all(workers.map(work));
        return results;
    }

    makeDocs(preliminary, acid) {
        if (!preliminary || !preliminary.body || !acid) return null;
        try {
            const plan = normalizePlan(this.plan);
            const out = generateDocs({ ...docInfo(preliminary.body, plan, acid), regime: String(plan.regime || ""), documentId: preliminary.documentId || null, user: String(this.user || "").toUpperCase() });
            this.log("مستندات CargoX لـ " + acid + ": " + out.dir);
            return out.dir;
        } catch (e) {
            this.log("مستندات CargoX لـ " + acid + " مااتعملتش: " + e.message);
            return null;
        }
    }

    warmDocument() {
        const user = String(this.user || "").toUpperCase();
        const tax = String((this.org && this.org.tax_number) || "");
        let latest = null;
        for (const folder of docFolders()) {
            try {
                const file = path.join(docsRoot, folder, "data.json");
                const info = JSON.parse(fs.readFileSync(file, "utf8"));
                if (!info.documentId || !/^\d{19}$/.test(String(info.acid || ""))) continue;
                const mine = info.user ? String(info.user).toUpperCase() === user : !!tax && String((info.importer || {}).tax || "") === tax;
                if (!mine) continue;
                const at = fs.statSync(file).mtimeMs;
                if (!latest || at > latest.at) latest = { id: info.documentId, at };
            } catch { }
        }
        return latest ? latest.id : "";
    }

    async warmEservices(documentId) {
        if (!documentId || this.eReady) return;
        const started = Date.now();
        try {
            await this.openRequest(documentId);
            this.log("دخلت eservices وأنا مستني الطلب المبدئي (" + ((Date.now() - started) / 1000).toFixed(1) + "ث)");
        } catch (e) {
            this.debug("warm eservices: " + e.message);
        }
    }

    exporterWorkedBefore(exporter) {
        const name = String((exporter && exporter.name) || "").trim().toLowerCase();
        if (!name) return false;
        for (const folder of docFolders()) {
            try {
                const info = JSON.parse(fs.readFileSync(path.join(docsRoot, folder, "data.json"), "utf8"));
                if (/^\d{19}$/.test(String(info.acid || "")) && String((info.exporter && info.exporter.name) || "").trim().toLowerCase() === name) return true;
            } catch { }
        }
        return false;
    }

    exporterRegistered(exporter) {
        if (!exporter) return false;
        if (exporter.is_suspended) return false;
        if (exporter.network_id) return true;
        return this.exporterWorkedBefore(exporter);
    }

    exporterDocument(exporter) {
        const user = String(this.user || "").toUpperCase();
        const wanted = String((exporter && exporter.name) || "").trim().toLowerCase();
        if (!wanted) return "";
        let latest = null;
        for (const folder of docFolders()) {
            try {
                const file = path.join(docsRoot, folder, "data.json");
                const info = JSON.parse(fs.readFileSync(file, "utf8"));
                if (!info.documentId) continue;
                if (String(info.user || "").toUpperCase() !== user) continue;
                if (String((info.exporter && info.exporter.name) || "").trim().toLowerCase() !== wanted) continue;
                const at = fs.statSync(file).mtimeMs;
                if (!latest || at > latest.at) latest = { id: info.documentId, at };
            } catch { }
        }
        return latest ? latest.id : "";
    }

    async exporterProblem(exporter) {
        const id = this.exporterDocument(exporter);
        if (!id) return null;
        const result = await this.portalCall("GET", "https://api-sandbox.nafeza.gov.eg/v1/aci/declarations/clone/" + id);
        if (result.status !== 200) return null;
        const data = result.json && (result.json.data || result.json);
        if (!data || !Array.isArray(data.foreign_organizations)) return null;
        const errors = data.foreign_organizations.flatMap(o => [].concat(o.errors || []).map(e => (o.name ? o.name + ": " : "") + e));
        return errors.join(" / ");
    }

    exporterKey(exporter) {
        return String(this.user || "").toUpperCase() + "|" + String((exporter && (exporter.network_id || exporter.name)) || "").trim().toLowerCase();
    }

    exporterCheck(exporter) {
        const key = this.exporterKey(exporter);
        const known = exporterChecks.get(key);
        if (known && Date.now() < known.until) return known.answer;
        const entry = { until: Date.now() + EXPORTER_ASK_MS + EXPORTER_DOWN_MS, answer: null, down: false };
        entry.answer = (async () => {
            let cause = null;
            try {
                if (!this.exporterDocument(exporter)) return null;
                this.log("التأكد إن نافذة لاقية المصدّر " + exporter.name);
                const asked = this.exporterProblem(exporter).catch(() => null);
                const late = new Promise(resolve => setTimeout(() => resolve(null), EXPORTER_ASK_MS));
                cause = await Promise.race([asked, late]);
            } catch { }
            if (cause === null && exporterChecks.get(key) === entry) exporterChecks.delete(key);
            if (cause === "") entry.until = Date.now() + EXPORTER_FINE_MS;
            if (cause) { entry.until = Date.now() + EXPORTER_DOWN_MS; entry.down = true; entry.cause = cause; }
            return cause;
        })();
        exporterChecks.set(key, entry);
        return entry.answer;
    }

    async exporterGuard(exporter, fresh) {
        const key = this.exporterKey(exporter);
        const known = exporterChecks.get(key);
        if (fresh && known && known.down) exporterChecks.delete(key);
        const current = exporterChecks.get(key);
        const down = current && current.down && Date.now() < current.until;
        if (down && this.exporterRegistered(exporter))
            throw new ToolError("lookup", "في فشل في خدمة التحقق من المصدّر (بلّغ هيثم عشان تتصلح): المصدّر " + exporter.name + " متسجل في نافذة ونافذة مش لاقياه دلوقتي", [current.cause]);
        this.exporterCheck(exporter).catch(() => {});
    }

    async createPreliminary(exporter, quiet) {
        await this.exporterGuard(exporter);
        for (let attempt = 1; attempt <= 3; attempt++) {
            if (!quiet) this.log("إنشاء الطلب المبدئي (create/commercial)");
            if (!this.org) await this.getUserInfo();
            const plan = normalizePlan(this.plan);
            const bodyText = createBody(exporter, this.org, this.account, plan.transport, plan.shipDate);
            const result = await this.portalCall("POST", "https://api-sandbox.nafeza.gov.eg/v1/aci/create/commercial", bodyText);
            if (result.status === 201 && result.json.data) {
                const number = (String(result.json.data.message || "").match(/\d+/) || [""])[0];
                const documentId = (String(result.json.data.redirect_to || "").match(/DocumentID=(\d+)/) || [])[1];
                if (!number || !documentId)
                    throw new ToolError("api", "الطلب اتعمل بس شكل الرد اتغير: مش لاقي الرقم المبدئي أو DocumentID", [JSON.stringify(result.json.data).slice(0, 400)]);
                return { number, documentId, body: JSON.parse(bodyText) };
            }
            const violations = result.json && result.json.violations;
            const details = [];
            if (violations && typeof violations === "object") {
                for (const [field, messages] of Object.entries(violations))
                    details.push(field + ": " + [].concat(messages).join(" / "));
            }
            if (result.json && result.json.message) details.unshift(result.json.message);
            const generic = details.length > 0 && details.every(d => /حدث خطأ أثناء تنفيذ الإجراء/.test(d));
            this.log("الإنشاء رجع " + result.status + ": " + details.join(" | ").slice(0, 300));
            if (result.status >= 500 && attempt < 3) {
                this.log("نافذة رجّعت " + result.status + " في إنشاء الطلب، هجرّب تاني بعد 5 ثواني");
                await this.portalPage.waitForTimeout(5000);
                continue;
            }
            if (result.status === 422 && generic && attempt < 2) {
                await this.portalPage.waitForTimeout(5000);
                continue;
            }
            if (result.status === 422 && generic) {
                const cause = await this.exporterProblem(exporter).catch(() => null);
                const registered = this.exporterRegistered(exporter);
                if (cause && registered)
                    throw new ToolError("lookup", "في فشل في خدمة التحقق من المصدّر (بلّغ هيثم عشان تتصلح): المصدّر " + exporter.name + " متسجل في نافذة ونافذة مش لاقياه دلوقتي", [cause].concat(details));
                if (cause)
                    throw new ToolError("server", "نافذة مش لاقية بيانات المصدّر الأجنبي (" + exporter.name + "): راجع بيانات المصدّر، أو الخدمة اللي بتتأكد من المصدّرين عندهم مش شغالة", [cause].concat(details));
                if (cause === null && registered)
                    throw new ToolError("lookupMaybe", "غالباً خدمة التحقق من المصدّر واقعة (بلّغ هيثم عشان تتصلح): الإنشاء فشل بخطأ عام، والمصدّر " + exporter.name + " متسجل في نافذة", details);
            }
            if (result.status === 422)
                throw new ToolError("api", "الـ API رفض بيانات الطلب المبدئي: لو الرسالة عن حقل، غالباً اسمه أو شكله اتغير في create/commercial", details);
            throw new ToolError("api", "create/commercial رجع " + result.status + ": الـ API ممكن يكون اتغير أو واقع", details.length ? details : [JSON.stringify(result.json).slice(0, 300)]);
        }
    }

    async createPreliminaryPortal(exporter) {
        const previous = this.portalUi || Promise.resolve();
        let release;
        this.portalUi = new Promise(resolve => { release = resolve; });
        await previous;
        try {
            return await this.portalCreate(exporter);
        } finally {
            release();
        }
    }

    async portalCreate(exporter) {
        await this.exporterGuard(exporter);
        if (!this.org) await this.getUserInfo();
        const plan = normalizePlan(this.plan);
        const body = JSON.parse(createBody(exporter, this.org, this.account, plan.transport, plan.shipDate));
        const foreign = body.foreign_organizations[0];
        const invoice = foreign.invoices[0];
        const guide = new TeachGuide("ACID - طلب مبدئي من البوابة", "acid");
        const page = await this.context.newPage();
        await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
        const escapeRe = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        let tags = 0;
        const tag = async locator => {
            const key = "p" + (++tags);
            await locator.first().evaluate((el, k) => el.setAttribute("data-teach", k), key);
            return '[data-teach="' + key + '"]';
        };
        const fill = async (locator, label, value) => ({ id: await tag(locator), kind: "fill", value: value ?? await locator.first().inputValue().catch(() => ""), live: true, label });
        const click = async (locator, label) => ({ id: await tag(locator), kind: "click", live: true, label });
        const show = (title, marks, note) => guide.step(page, { title, marks, note });
        const choose = async (input, match, search) => {
            const list = page.locator(".m-select-list:visible").last();
            const items = list.locator("button, [role=option], li");
            await input.waitFor({ timeout: 30000 });
            for (let attempt = 0; attempt < 10; attempt++) {
                if (!(await list.isVisible().catch(() => false))) await input.click({ force: true });
                await items.first().waitFor({ timeout: 3000 }).catch(() => {});
                const box = list.locator("input[name=search]");
                if (search && await box.count()) {
                    await box.fill(search);
                    await page.waitForTimeout(800);
                }
                const texts = (await items.allInnerTexts().catch(() => [])).map(t => t.trim()).filter(Boolean);
                const text = texts.find(t => match.test(t));
                if (!text) {
                    await page.waitForTimeout(700);
                    continue;
                }
                const done = await items.filter({ hasText: text }).first().click({ timeout: 2500 }).then(() => true, () => false);
                if (done) {
                    await list.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
                    return text;
                }
            }
            throw new ToolError("portal", "مقدرتش أختار من القايمة في البوابة (" + match + ")");
        };
        const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
        const pickDay = async (input, when, close) => {
            const [year, month, day] = String(when).split(/[- ]/).map(Number);
            await input.click({ force: true });
            await page.waitForTimeout(900);
            const panel = page.locator(".m-popover-panel:visible").last();
            await panel.waitFor({ timeout: 10000 });
            for (let i = 0; i < 6; i++) {
                const text = await panel.innerText().catch(() => "");
                const shown = MONTHS.findIndex(m => text.includes(m));
                const shownYear = Number((text.match(/\d{4}/) || [])[0]);
                if (shown < 0 || !shownYear) break;
                const diff = (year * 12 + month - 1) - (shownYear * 12 + shown);
                if (!diff) break;
                await panel.locator("button.--xs").nth(diff > 0 ? 1 : 0).click();
                await page.waitForTimeout(400);
            }
            const days = panel.locator("button.--mini:not([disabled])");
            const wanted = days.filter({ hasText: new RegExp("^\\s*" + day + "\\s*$") });
            if (await wanted.count()) await wanted.first().click();
            else await days.first().click();
            await page.waitForTimeout(600);
            if (await page.locator(".m-popover-panel:visible").count()) await close();
            await page.locator(".m-popover-panel:visible").first().waitFor({ state: "hidden", timeout: 1500 }).catch(() => {});
            return input.inputValue().catch(() => "");
        };
        const local = phone => String(phone || "").replace(/^\+20/, "");
        try {
            this.log("إنشاء الطلب المبدئي من البوابة (وضع التعليم)");
            await page.goto("https://sandbox.nafeza.gov.eg/ar/aci", { waitUntil: "networkidle", timeout: 90000 }).catch(() => {});
            const newButton = page.getByText("طلب جديد", { exact: true }).first();
            await newButton.waitFor({ timeout: 60000 });
            await show("صفحة طلبات التسجيل المسبق في البوابة", [await click(newButton, "طلب جديد")]);
            await newButton.click();

            const air = body.mode_of_transport === 4;
            const orgInput = page.locator("#new_request_organization_name");
            const typeInput = page.locator("#new_request_request_type");
            const modeInput = page.locator("#new_request_mode_of_transport");
            const orgName = await choose(orgInput, new RegExp(escapeRe(this.org.name)));
            const typeName = await choose(typeInput, /تجار/);
            const modeName = await choose(modeInput, air ? /جو/ : /بحر/);
            const go = page.getByText("استمرار", { exact: true }).first();
            await show("طلب جديد", [await fill(orgInput, "اسم الكيان", orgName), await fill(typeInput, "النوع", typeName), await fill(modeInput, "الشحن", modeName), await click(go, "استمرار")]);
            await go.click();
            await page.waitForURL(/\/aci\/commercial/, { timeout: 60000 });

            const port = page.locator("input[id^='port-select']").first();
            await port.waitFor({ timeout: 60000 });
            const portName = invoice.arrivalPort.name;
            await choose(port, new RegExp(escapeRe(portName).replace(/[إا]/g, "[إا]")), portName);
            const escapeKey = () => page.keyboard.press("Escape");
            await pickDay(page.locator("#aci_departure_date_input"), body.estimated_departure_time, escapeKey);
            await pickDay(page.locator("#aci_arrival_date_input"), body.estimated_arrival_time, escapeKey);
            await choose(page.locator("#aci_submission_system_input"), /قطعي/);
            const addExporter = page.locator("button:visible").filter({ hasText: "أضف مُصدر أجنبي" }).first();
            await show("بيانات الشحنة", [
                await fill(port, "ميناء الوصول"),
                await fill(page.locator("#aci_departure_date_input"), "التاريخ المتوقع للمغادرة"),
                await fill(page.locator("#aci_arrival_date_input"), "التاريخ المتوقع للوصول"),
                await fill(page.locator("#aci_submission_system_input"), "نظام الخضوع"),
                await click(addExporter, "أضف مُصدر أجنبي"),
            ], "بيانات المستورد بتتملى لوحدها من الكيان");
            await addExporter.click();

            const top = page.locator("#top-exporters-modal");
            await top.locator(".importer-card").first().waitFor({ timeout: 30000 }).catch(() => {});
            const card = top.locator(".importer-card").filter({ hasText: foreign.network_id }).first();
            if (!(await card.count())) {
                await show("أضف مُصدر أجنبي", [], "المصدّر " + foreign.name + " مش في قايمة «المصدّرون الأكثر تعاملاً»: الأداة هتعمل الطلب المبدئي بالـ API بنفس البيانات");
                const p = await this.createPreliminary(exporter, true);
                Object.defineProperty(p, "guide", { value: guide, enumerable: false });
                return p;
            }
            await card.click();
            const addChosen = top.locator("button").filter({ hasText: /^\s*أضف\s*$/ }).first();
            await show("اختيار المصدّر الأجنبي", [await click(card, "المصدّر: " + foreign.name), await click(addChosen, "أضف")]);
            await addChosen.click();

            const details = page.locator("#foreign-exporter-details-modal");
            await details.locator("#name").waitFor({ timeout: 30000 });
            const TYPES = ["صاحب علامة تجارية", "فرع", "وكيل", "مُوزع", "مُصنع", "أخرى"];
            const typeSelect = details.locator("input[id^=MazSelect]").first();
            await choose(typeSelect, new RegExp(escapeRe(TYPES[foreign.type - 1] || "أخرى")));
            const contact = foreign.contact || {};
            const phones = details.locator("input[name=phone]");
            await details.locator("#name").fill(contact.name || "");
            await phones.nth(0).fill(local(contact.phone));
            await phones.nth(1).fill(local(contact.landline_no));
            await details.locator("#email").fill(contact.email || "");
            const addDetails = details.locator("button").filter({ hasText: /^\s*أضف\s*$/ }).first();
            await show("بيانات المصدّر الأجنبي", [
                await fill(typeSelect, "نوع المُصدّر الأجنبي"),
                await fill(details.locator("#name"), "اسم الشخص المسؤول"),
                await fill(phones.nth(0), "رقم الهاتف المحمول"),
                await fill(phones.nth(1), "رقم الهاتف الأرضي"),
                await fill(details.locator("#email"), "البريد الإلكتروني"),
                await click(addDetails, "أضف"),
            ]);
            await addDetails.click();

            const addInvoice = page.locator("button:visible").filter({ hasText: "إضافة فاتورة" }).first();
            await addInvoice.waitFor({ timeout: 30000 });
            await show("المصدّر اتضاف للطلب", [await click(addInvoice, "إضافة فاتورة")]);
            await addInvoice.click();

            const form = page.locator("#add-invoice-data-modal");
            const texts = form.locator("input[id^=BootstrapVueNext]");
            await texts.first().waitFor({ timeout: 30000 });
            const closePanel = () => form.locator(".modal-header").click({ position: { x: 600, y: 20 } });
            const dates = form.locator("input[id^=MazDatePicker]");
            const selects = form.locator("input[id^=MazSelect]");
            const loading = form.locator("input[id^=port-select]").first();
            const INCOTERMS = ["FOB", "CFR", "C&I", "CIF", "EXW", "FAS", "CPT", "FCA", "CIP", "DPU", "DAP", "DDP"];
            const BANKS = { BMISEGCX: /بنك مص/ };
            const swift = (invoice.bank && invoice.bank.swift_code) || "";
            await texts.nth(0).fill(invoice.purchase_order);
            await pickDay(dates.nth(0), invoice.purchase_order_date, closePanel);
            await texts.nth(1).fill(invoice.invoice_number);
            await pickDay(dates.nth(1), invoice.invoice_date, closePanel);
            await choose(selects.nth(0), invoice.invoice_type === 2 ? /تجارية/ : /مبدئية/);
            await choose(selects.nth(1), new RegExp("\\(" + escapeRe(INCOTERMS[invoice.incoterm_type_code - 1] || "CIF") + "\\)"));
            await choose(loading, new RegExp("^\\s*" + escapeRe(invoice.shipment_port_label) + "\\s*$"), invoice.shipment_port_label);
            await choose(selects.nth(2), BANKS[swift.slice(0, 8)] || /./);
            await texts.nth(2).fill(swift);
            await form.locator("textarea").fill(invoice.description || "");
            const addFilled = form.locator("button").filter({ hasText: /^\s*أضف\s*$/ }).first();
            await show("بيانات الفاتورة", [
                await fill(texts.nth(0), "رقم أمر الشراء"),
                await fill(dates.nth(0), "تاريخ أمر الشراء"),
                await fill(texts.nth(1), "رقم الفاتورة"),
                await fill(dates.nth(1), "تاريخ الفاتورة"),
                await fill(selects.nth(0), "نوع الفاتورة"),
                await fill(selects.nth(1), "نوع التعاقد"),
                await fill(loading, "ميناء التحميل"),
                await fill(selects.nth(2), "اسم البنك"),
                await fill(texts.nth(2), "رقم تعريف البنك (SWIFT CODE)"),
                await fill(form.locator("textarea"), "وصف عام"),
                await click(addFilled, "أضف"),
            ]);
            await addFilled.click();
            await form.waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});

            const send = page.locator("button:visible").filter({ hasText: "تحقق من البيانات و أرسل الطلب" }).first();
            await send.waitFor({ timeout: 30000 });
            await show("إرسال الطلب", [await click(send, "تحقق من البيانات و أرسل الطلب")]);
            const answer = page.waitForResponse(r => r.url().includes("/v1/aci/create/commercial") && r.request().method() === "POST", { timeout: 120000 });
            await send.click();
            const response = await answer;
            const json = await response.json().catch(() => null);
            if (response.status() !== 201 || !json || !json.data) {
                const details = [];
                if (json && json.message) details.push(json.message);
                for (const [field, messages] of Object.entries((json && json.violations) || {}))
                    details.push(field + ": " + [].concat(messages).join(" / "));
                throw new ToolError("api", "البوابة رفضت الطلب المبدئي (" + response.status() + ")", details);
            }
            const number = (String(json.data.message || "").match(/\d+/) || [""])[0];
            const documentId = (String(json.data.redirect_to || "").match(/DocumentID=(\d+)/) || [])[1];
            if (!number || !documentId)
                throw new ToolError("api", "الطلب اتعمل بس شكل الرد اتغير: مش لاقي الرقم المبدئي أو DocumentID", [JSON.stringify(json.data).slice(0, 400)]);
            const sent = JSON.parse(response.request().postData() || "null") || body;
            await page.getByText("تم تقديم الطلب بنجاح").first().waitFor({ timeout: 60000 }).catch(() => {});
            const next = page.locator("button:visible, a:visible").filter({ hasText: "استكمال الإجراء" }).first();
            await show("الطلب المبدئي اتعمل: " + number, await next.count() ? [await click(next, "استكمال الإجراء")] : [], "زرار «استكمال الإجراء» بيفتح الطلب في eservices: الأداة بتفتحه بنفسها بالـ DocumentID " + documentId);
            this.log("الطلب المبدئي من البوابة: " + number);
            const result = { number, documentId, body: sent };
            Object.defineProperty(result, "guide", { value: guide, enumerable: false });
            return result;
        } catch (e) {
            await guide.fail(page, e.message).catch(() => {});
            e.guide = guide.url;
            throw e;
        } finally {
            await page.close().catch(() => {});
        }
    }

    async openRequest(documentId) {
        if (this.eReady) return this.openRequestNow(documentId);
        const previous = eservicesLogins;
        let release;
        eservicesLogins = new Promise(resolve => { release = resolve; });
        await previous;
        try {
            const title = await this.openRequestNow(documentId);
            this.eReady = true;
            return title;
        } finally {
            release();
        }
    }

    async openRequestNow(documentId) {
        const page = await this.ensureEPage();
        const marks = [Date.now()];
        const seconds = n => ((marks[n] - marks[n - 1]) / 1000).toFixed(1) + "ث";
        await this.go(openUrl(documentId), 0, page);
        marks.push(Date.now());
        await this.ssoIfNeeded(page);
        marks.push(Date.now());
        try {
            if (!(await this.waitUrl(u => /MainForm\.aspx/.test(u), 90000, page))) throw new Error("no MainForm");
            await page.waitForSelector("[name=__VIEWSTATEKEY]", { state: "attached", timeout: 60000 });
        } catch {
            const text = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => "");
            throw new ToolError("session", "فتح الطلب في eservices فشل: لينك الـ SSO أو صفحة eservices اتغيرت", [page.url(), text.replace(/\s+/g, " ")]);
        }
        marks.push(Date.now());
        await page.waitForFunction(() => /طلب افراج عن شحنة وارد[^\n]*(\[|[0-9]{4}-[0-9]+-[0-9]+-[0-9]+)/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
        marks.push(Date.now());
        if (marks[4] - marks[0] > 8000)
            this.log("فتح الطلب خد " + ((marks[4] - marks[0]) / 1000).toFixed(1) + "ث: تحميل " + seconds(1) + " · SSO " + seconds(2) + " · الصفحة " + seconds(3) + " · العنوان " + seconds(4));
        return page.evaluate(() => (document.body.innerText.match(/طلب افراج عن شحنة وارد[^\n]*/) || [""])[0]);
    }

    async openRequestWithRetry(documentId) {
        for (let attempt = 1; attempt <= 2; attempt++) {
            let title = "";
            try { title = await this.openRequest(documentId); }
            catch (e) { if (attempt === 2 || e.refused) throw e; this.log("فتح الطلب فشل (" + e.message + ")، إعادة"); }
            if (title)
                return title;
            this.log("الطلب لسه ماتفتحش (العنوان فاضي)، إعادة فتح (" + attempt + ")");
            await this.ePage.waitForTimeout(3000);
        }
        const shot = await this.saveScreenshot();
        const text = await this.ePage.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 300)).catch(() => "");
        const other = /Login in progress|Another login|رمز التحقق|كلمة السر/i.test(text);
        throw new ToolError(other ? "session" : "open",
            other ? "eservices فتحت صفحة دخول بدل الطلب: غالباً فيه جلسة تانية بنفس الـ user مفتوحة (اقفل eservices في المتصفح التاني وجرّب تاني)"
                  : "eservices فتحت صفحة تانية بدل الطلب (مش لاقي عنوان 'طلب افراج عن شحنة وارد')",
            ["الرابط: " + this.ePage.url(), "اللي ظاهر في الصفحة: " + (text || "(فاضية)"), shot ? "صورة الشاشة: " + shot : ""].filter(Boolean));
    }

    stashPage(result) {
        if (!["network", "server", "waf", "timeout"].includes(result.kind)) return null;
        const stash = { page: this.ePage, index: result.index, state: result.state, step: result.step, list: this.currentList };
        this.ePage = null;
        return stash;
    }

    dropStash(stash) {
        if (stash && stash.page) stash.page.close().catch(() => {});
    }

    async resetEservices() {
        if (this.ePage && !this.ePage.isClosed()) await this.ePage.close().catch(() => {});
        this.ePage = null;
        const state = await this.context.storageState();
        state.cookies = state.cookies.filter(c => /eservices/i.test(c.domain) === false);
        const browser = await chromium.launch({ headless: !this.show, executablePath: browserPath, args: this.netArgs || [] });
        this.workerBrowsers = this.workerBrowsers || [];
        this.workerBrowsers.push(browser);
        this.eContext = await browser.newContext({ storageState: state, locale: "ar-EG", viewport: { width: 1400, height: 900 } });
        await blockHeavy(this.eContext);
        this.eReady = false;
    }

    async ensureEPage() {
        if (!this.ePage || this.ePage.isClosed()) this.ePage = await (this.eContext || this.context).newPage();
        return this.ePage;
    }

    async resumeStash(preliminary, stash) {
        this.log("تكملة الطلب " + preliminary.number + " من الخطوة \"" + stash.step + "\"");
        await this.ensureEPage();
        if (stash.page.isClosed()) throw new ToolError("open", "صفحة الطلب اتقفلت، مش هينفع يكمّل من نفس الخطوة");
        const result = await this.completeRequest(stash.page, stash.index, stash.state, stash.list);
        if (result.done) {
            this.dropStash(stash);
            this.log("قراءة رقم الـ ACID");
            const read = await this.acidFor(preliminary);
            if (!read.acid)
                throw new ToolError("screen", "الخطوات كلها عدّت بس مش لاقي رقم ACID في عنوان الطلب", [read.header]);
            return { preliminary: preliminary.number, documentId: preliminary.documentId, acid: read.acid, header: read.header };
        }
        if (result.kind === "session") {
            this.dropStash(stash);
            this.log("جلسة eservices وقعت، دخول تاني وتكملة");
            await this.signIn(true);
            return this.run(null, preliminary);
        }
        const next = { page: stash.page, index: result.index, state: result.state, step: result.step, list: stash.list };
        const keep = ["network", "server", "waf", "timeout"].includes(result.kind);
        if (!keep) this.dropStash(next);
        const read = await this.readAcid(preliminary.documentId).catch(() => ({ acid: null }));
        if (read.acid) {
            if (keep) this.dropStash(next);
            return { preliminary: preliminary.number, documentId: preliminary.documentId, acid: read.acid, header: read.header };
        }
        const error = new ToolError(result.kind, "الخطوة \"" + result.step + "\": " + result.message, result.details);
        error.stash = keep ? next : null;
        throw error;
    }

    async saveScreenshot(page) {
        try {
            const dir = path.dirname(profileDir);
            const file = path.join(dir, "last-error-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6) + ".png");
            const old = fs.readdirSync(dir).filter(n => /^last-error-.*[.]png$/.test(n)).sort();
            for (const n of old.slice(0, Math.max(0, old.length - 9))) fs.rmSync(path.join(dir, n), { force: true });
            await (page || this.ePage).screenshot({ path: file, fullPage: false });
            return file;
        } catch { return null; }
    }

    async completeRequest(page, start, state, list) {
        page = page || this.ePage;
        await page.exposeFunction("__acidStep", (text) => this.log(text)).catch(() => {});
        page.__teachGuide = this.guide || null;
        if (this.guide) await page.exposeFunction("__acidTeach", (payload) => page.__teachGuide ? page.__teachGuide.step(page, payload) : null).catch(() => {});
        return page.evaluate(async ({ STEPS, VALUE, START, STATE, TEACH, KEEP }) => {
            const vars = { invoiceTotal: VALUE, itemCount: "1", itemValue: VALUE, tariff: "8484900000" };
            const pick = (t, re) => { const m = t.match(re); return m ? m[1] : null; };
            vars.vsKey = document.querySelector("[name=__VIEWSTATEKEY]").value;
            vars.evVal = document.querySelector("[name=__EVENTVALIDATION]").value;
            vars.rvToken = document.querySelector("[name=__RequestVerificationToken]").value;
            const map = {}; const seen = [];
            const url = location.origin + (location.pathname.startsWith("/Ajax/") ? "/Ajax/MainForm.aspx" : "/NafezaIPSYSTest/MainForm.aspx");
            const say = async (text) => { if (window.__acidStep) await window.__acidStep(text); };

            const known = new Set();
            document.querySelectorAll("[id],[name]").forEach(el => { if (el.id) known.add(el.id); if (el.name) known.add(el.name); });
            if (STATE) {
                Object.assign(vars, STATE.vars);
                Object.assign(map, STATE.map);
                seen.push(...STATE.seen);
                for (const k of STATE.known) known.add(k);
            }
            let current = 0;
            const blocked = TEACH ? { doPostBack: window.__doPostBack, submit: window.theForm && window.theForm.submit } : null;
            if (blocked) {
                window.__doPostBack = () => {};
                if (window.theForm) window.theForm.submit = () => {};
            }
            const unblock = () => {
                if (!blocked) return;
                window.__doPostBack = blocked.doPostBack;
                if (window.theForm) window.theForm.submit = blocked.submit;
            };
            const teachMarks = (raw) => {
                const form = new URLSearchParams(raw);
                const target = form.get("__EVENTTARGET") || "";
                const marks = [];
                for (const [k, v] of form) {
                    if (k === "ScriptManager1" || k.startsWith("__") || k === "UBALocationInfo" || /\$whf$/.test(k)) continue;
                    const el = document.getElementById(k.replace(/\$/g, "_")) || document.getElementsByName(k)[0];
                    const now = el ? (el.type === "checkbox" ? (el.checked ? "on" : "") : el.value) : null;
                    if (k === target || k === target + "$tx" || now === null || now !== v) marks.push({ id: k, value: v, kind: "fill" });
                }
                if (target && !marks.some(m => m.id === target)) marks.push({ id: target, arg: form.get("__EVENTARGUMENT") || "", kind: "click" });
                return marks;
            };
            const applyDelta = async (t) => {
                try {
                    const prm = Sys.WebForms.PageRequestManager.getInstance();
                    const request = new Sys.Net.WebRequest();
                    const executor = { get_webRequest: () => request, get_timedOut: () => false, get_aborted: () => false, get_statusCode: () => 200, get_responseAvailable: () => true, get_responseData: () => t, getResponseHeader: () => "", getAllResponseHeaders: () => "", get_started: () => true };
                    const ended = new Promise(res => {
                        const done = (sender, args) => { prm.remove_endRequest(done); if (args.get_error()) args.set_errorHandled(true); res(); };
                        prm.add_endRequest(done);
                        setTimeout(() => { prm.remove_endRequest(done); res(); }, 4000);
                    });
                    prm._request = request;
                    prm._onFormSubmitCompleted(executor, null);
                    await ended;
                    await new Promise(res => setTimeout(res, 300));
                } catch (e) {}
            };
            const fail = (o) => { unblock(); return { ...o, index: current, state: { vars, map, seen, known: [...known] } }; };
            const learn = (t) => { for (const m of t.matchAll(/\b(?:id|name)="([^"]+)"/g)) known.add(m[1]); };
            const exists = (name) => known.has(name) || known.has(name.replace(/\$/g, "_"));
            const isEmptyWindow = (t, chain) => new RegExp('<div id="_mw_' + chain + '_wf">\\s*</div>').test(t);
            const windowNumber = id => parseInt(id.slice(2), 16);
            for (const k of known) {
                const m = k.match(/^_mw[$_]((?:ww[0-9A-Za-z]+[$_])*ww[0-9A-Za-z]+)[$_]wf[$_]/);
                if (!m) continue;
                for (const id of m[1].split(/[$_]/)) if (!seen.includes(id)) seen.push(id);
            }
            const skip = (key) => key === "ScriptManager1" || key.startsWith("__") || key === "UBALocationInfo" || /\$whf$/.test(key);

            const dialog = (t, chain) => {
                const re = new RegExp('UBALabel, (\\{[^\\n]*?\\}), null, null, \\$get\\("_mw_' + chain + '_wf_lf_ph_ctl00_([^"]*)"\\)', "g");
                const out = { header: "", items: [] };
                for (const m of t.matchAll(re)) {
                    let o; try { o = JSON.parse(m[1]); } catch { continue; }
                    if (!o.title) continue;
                    if (m[2] === "ctl00") out.header = o.title; else out.items.push(o.title);
                }
                out.isError = /لا يمكن إتمام|تصحيح الأخطاء|حظرت/.test(out.header);
                out.isWarning = /التنبيهات/.test(out.header);
                return out;
            };

            const skipped = new Set();
            const choose = (t, prefer) => {
                const rows = [...t.matchAll(/<tr dgr="(\d+)"[^>]*>([\s\S]*?)<\/tr>/g)].map(m => ({ index: m[1], cells: [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1].replace(/&nbsp;?/g, " ").trim()) }));
                return (prefer && rows.find(r => r.cells.includes(prefer))) || rows.find(r => r.cells.some(c => c === "معتمد")) || rows[0];
            };
            const ORDER = Array.isArray(START) ? START : STEPS.map((x, k) => k).slice(START || 0);
            for (const i of ORDER) {
                const s = STEPS[i];
                current = i;
                if (s.needs && !map[s.needs]) continue;
                if (s.whenLast && !new RegExp(s.whenLast).test(window.__acidLast || "")) skipped.add(s.group);
                if (s.unlessVar && vars[s.unlessVar]) skipped.add(s.group);
                if (s.whenVar && !vars[s.whenVar]) skipped.add(s.group);
                if (s.group && skipped.has(s.group)) continue;
                if (s.needsVar && !vars[s.needsVar.name]) {
                    await say("✗ " + s.name);
                    return fail({ done: false, kind: "validation", step: s.name, message: s.needsVar.message, details: [] });
                }
                if (s.vars) Object.assign(vars, s.vars);
                let attempts = 0;
                while (true) {
                    attempts++;
                    const build = (m) => s.body
                        .replace(/(%24|_)ww([0-9A-Za-z]+)(?=%24|_)/g, (all, sep, id) => m["ww" + id] ? sep + m["ww" + id] : all)
                        .replace(/\{\{(\w+)\}\}/g, (a, k) => encodeURIComponent(vars[k] ?? ""));
                    const missingIn = (r) => {
                        const form = new URLSearchParams(r);
                        const target = form.get("__EVENTTARGET") || "";
                        const out = [];
                        if (target && !exists(target)) out.push("الزرار/الحقل اللي بيتداس: " + target);
                        for (const key of form.keys()) if (!skip(key) && !exists(key)) out.push("حقل: " + key);
                        return out;
                    };
                    const built = build(map);
                    const sent = new URLSearchParams(built);
                    const raw = built + KEEP.filter(name => !sent.has(name)).map(name => "&" + encodeURIComponent(name) + "=on").join("");
                    const missing = missingIn(raw);
                    if (missing.length) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "screen", step: s.name, message: "الشاشة في eservices اتغيرت: الخطوة دي بتستخدم حاجات مش موجودة في الصفحة دلوقتي", details: missing.slice(0, 8) });
                    }

                    if (TEACH && attempts === 1 && window.__acidTeach) await window.__acidTeach(s.poll ? { title: s.name, marks: [], note: "الأداة هنا بتستنى النظام يخلّص تنفيذ القواعد والرسوم، مفيش حاجة بتتداس" } : { title: s.name, marks: teachMarks(raw) });

                    let r, t, netError = null;
                    for (let net = 1; net <= 4; net++) {
                        try {
                            r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-MicrosoftAjax": "Delta=true", "X-Requested-With": "XMLHttpRequest" }, body: raw });
                            t = await r.text(); window.__acidLast = t; if (window.__acidKeep) window.__acidKeep[s.name] = t;
                            netError = null;
                            if (/Request Rejected|The requested URL was rejected/i.test(t) && net < 4) {
                                await say("   الـ firewall رفض \"" + s.name + "\" مؤقتاً، إعادة (" + net + ")");
                                await new Promise(res => setTimeout(res, 3000 * net));
                                continue;
                            }
                            break;
                        } catch (e) {
                            netError = String(e);
                            await say("   مشكلة شبكة في \"" + s.name + "\"، إعادة (" + net + ")");
                            await new Promise(res => setTimeout(res, 2000 * net));
                        }
                    }
                    if (netError) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "network", step: s.name, message: "مش قادر يوصل لـ eservices", details: [netError] });
                    }

                    if (!t && /Close final warnings/.test(s.name)) {
                        await say("✓ " + s.name);
                        break;
                    }
                    if (!t.startsWith("1|#||")) {
                        await say("✗ " + s.name);
                        const login = /رمز التحقق|كلمة السر|OpenIDConnectLogin/.test(t);
                        return fail({ done: false, kind: login ? "session" : /Request Rejected|URL was rejected/i.test(t) ? "waf" : "server", step: s.name, message: login ? "جلسة eservices خلصت في النص" : /Request Rejected|URL was rejected/i.test(t) ? "الـ firewall بتاع eservices رفض الخطوة" : "eservices رجّعت صفحة مش متوقعة (HTTP " + r.status + ")", details: [t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300)] });
                    }
                    const redirect = pick(t, /\|pageRedirect\|\|([^|]*)\|/);
                    if (redirect && /Close final warnings/.test(s.name)) {
                        await say("✓ " + s.name);
                        break;
                    }
                    if (redirect) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "session", step: s.name, message: "جلسة eservices خلصت في النص (الصفحة حوّلت على " + decodeURIComponent(redirect).slice(0, 80) + ")", details: [] });
                    }
                    if (s.check && !new RegExp(">\\s*" + s.check.text + "\\s*<").test(t)) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "validation", step: s.name, message: s.check.message, details: [] });
                    }
                    const err = pick(t, /\|error\|[^|]*\|([^|]+)\|/);
                    if (err) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "server", step: s.name, message: "eservices رجّعت خطأ من السيرفر", details: [err] });
                    }

                    learn(t);
                    if (TEACH) await applyDelta(t);
                    const vs = pick(t, /\|hiddenField\|__VIEWSTATEKEY\|([^|]*)\|/); if (vs) vars.vsKey = vs;
                    const ev = pick(t, /\|hiddenField\|__EVENTVALIDATION\|([^|]*)\|/); if (ev) vars.evVal = ev;
                    const tk = pick(t, /(tk_[0-9a-f]{32})/); if (tk) vars.tk = tk;

                    let newWindow = null;
                    const fresh = [];
                    for (const m of t.matchAll(/_mw_((?:ww[0-9A-Za-z]+_)*ww[0-9A-Za-z]+)_wf/g)) {
                        const id = m[1].split("_").pop();
                        if (!seen.includes(id) && !fresh.some(f => f.id === id)) fresh.push({ id, chain: m[1] });
                    }
                    for (const f of fresh) seen.push(f.id);
                    if (fresh.length) {
                        const newest = fresh.reduce((a, b) => windowNumber(b.id) > windowNumber(a.id) ? b : a);
                        newWindow = newest.chain;
                        if (s.openAlias) map[s.openAlias] = newest.id;
                        if (["ww4", "ww5", "ww6"].includes(s.openAlias) && isEmptyWindow(t, newest.chain)) {
                            await say("✗ " + s.name);
                            return fail({ done: false, kind: "stale", step: s.name, message: "eservices فتح النافذة " + newest.id + " فاضية (الجلسة قديمة)", details: [] });
                        }
                    }

                    let allowed = false;
                    if (s.popupFails && newWindow) {
                        const d = dialog(t, newWindow);
                        allowed = !!(s.popupAllow && d.items.some(x => x.includes(s.popupAllow)));
                        if (allowed) {
                            vars[s.popupFlag] = "1";
                            await say("   " + d.items.join(" ").trim().slice(0, 90));
                        } else if (d.header || d.items.length) {
                            await say("✗ " + s.name);
                            return fail({ done: false, kind: "validation", step: s.name, message: [d.header, ...d.items].filter(Boolean).join(" — "), details: d.items });
                        }
                    }

                    if (s.rowPick) {
                        const row = choose(t, vars[s.rowPrefer]);
                        if (!row) {
                            await say("✗ " + s.name);
                            return fail({ done: false, kind: "validation", step: s.name, message: "قائمة «نوع الصنف» فاضية للبند ده", details: [] });
                        }
                        vars[s.rowPick] = "RowDoubleClick$" + row.index;
                        await say("   نوع الصنف: " + row.cells.slice(0, 2).join(" ").slice(0, 80) + (row.cells.includes("معتمد") ? "" : " (" + (row.cells[row.cells.length - 1] || "") + ")"));
                    }

                    if (newWindow && !allowed) {
                        const d = dialog(t, newWindow);
                        if (d.isError) {
                            await say("✗ " + s.name);
                            const banned = pick(t, /ctl11\$ctl00\$ctl00\$ctl03\$ctl00\$cn\$tx" type="text" value="([^"]+)"/);
                            const details = banned ? d.items.concat("تذييلات الحظر: " + banned) : d.items;
                            return fail({ done: false, kind: "validation", step: s.name, message: (d.header || "نافذة رفضت الطلب") + (banned ? " (" + banned + ")" : ""), details });
                        }
                        if (d.isWarning && d.items.length)
                            for (const w of d.items) await say("   تنبيه: " + w);
                    }

                    if (s.poll && t.includes(vars.tk) && !newWindow) {
                        if (attempts >= Math.ceil(120000 / (s.pollMs || 1000))) {
                            await say("✗ " + s.name);
                            return fail({ done: false, kind: "timeout", step: s.name, message: "تنفيذ القواعد والرسوم مخلصش بعد دقيقتين", details: [] });
                        }
                        await new Promise(res => setTimeout(res, s.pollMs || 1000));
                        continue;
                    }

                    if (s.opens && !newWindow) {
                        await say("✗ " + s.name);
                        return fail({ done: false, kind: "screen", step: s.name, message: "الخطوة دي كان المفروض تفتح نافذة (زي التسجيل) ومفتحتش: غالباً الشاشة أو ترتيب الخطوات اتغير", details: [] });
                    }

                    await say("✓ " + s.name + (attempts > 1 ? " (" + attempts + ")" : ""));
                    break;
                }
            }
            unblock();
            return { done: true, state: { vars, map, seen, known: [...known] } };
        }, { STEPS: list || steps, VALUE, START: start || 0, STATE: state || null, TEACH: !!this.guide, KEEP: this.keepChecked || [] });
    }

    async closeVerifier() {
        if (this.verifier && this.verifier.page && !this.verifier.page.isClosed()) await this.verifier.page.close().catch(() => {});
        this.verifier = null;
    }

    async openVerifier(exporter) {
        this.log("تجهيز طلب مبدئي للتحقق من البنود");
        const p = await this.createPreliminary(exporter, true);
        const page = await this.context.newPage();
        const saved = this.ePage;
        this.ePage = page;
        try { await this.openRequestWithRetry(p.documentId); }
        finally { this.ePage = saved; }
        const list = [stepNamed("Payment method + add item"), stepNamed("open tariff search")];
        const r = await this.completeRequest(page, [0, 1], { vars: {}, map: { ww4: "ww4" }, seen: [], known: [] }, list);
        if (!r.done) { page.close().catch(() => {}); throw new ToolError(r.kind, "تجهيز التحقق فشل: " + r.message, r.details); }
        this.verifier = { page, state: r.state, number: p.number };
    }

    async verifyTariff(code, exporter) {
        code = String(code || "").replace(/\D/g, "");
        if (code.length < 4) throw new ToolError("setup", "اكتب 4 أرقام على الأقل");
        for (let attempt = 1; attempt <= 2; attempt++) {
            if (!this.verifier || this.verifier.page.isClosed()) await this.openVerifier(exporter);
            const step = { ...stepNamed("Tariff search"), vars: { tariff: code } };
            const r = await this.completeRequest(this.verifier.page, [0], this.verifier.state, [step]);
            if (!r.done) { this.verifier.page.close().catch(() => {}); this.verifier = null; if (attempt === 2) throw new ToolError(r.kind, r.message, r.details); continue; }
            this.verifier.state = r.state;
            const raw = await this.verifier.page.evaluate(() => window.__acidLast || "");
            const rows = [];
            for (const m of raw.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
                const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1].replace(/<[^>]+>/g, "").replace(/&nbsp;?/g, " ").replace(/\s+/g, " ").trim());
                const at = cells.findIndex(c => /^\d{8,12}$/.test(c));
                if (at >= 0) rows.push({ code: cells[at], name: cells.slice(at + 1).find(c => c && !/^\d+([.,]\d+)?%?$/.test(c)) || "" });
            }
            const unique = [...new Map(rows.map(r => [r.code, r])).values()];
            return { code, exists: unique.some(r => r.code === code), matches: unique.slice(0, 50) };
        }
    }

    async fillItemDeterminants(documentId) {
        const { Cycle46 } = require("./cycle46");
        const ui = new Cycle46(this, line => this.log(line), () => {});
        ui.guide = this.guide || null;
        ui.lapName = "محددات البنود الجمركية";
        await this.openRequestWithRetry(documentId);
        this.ePage.removeAllListeners("dialog");
        this.ePage.on("dialog", d => d.accept().catch(() => {}));
        await ui.stable();
        return ui.itemDeterminants();
    }

    async requestUi(documentId, lapName) {
        const { Cycle46 } = require("./cycle46");
        const ui = new Cycle46(this, line => this.log(line), () => {});
        ui.guide = this.guide || null;
        ui.lapName = lapName;
        await this.openRequestWithRetry(documentId);
        this.ePage.removeAllListeners("dialog");
        this.ePage.on("dialog", d => d.accept().catch(() => {}));
        await ui.stable();
        return ui;
    }

    async addOptionalSystems(documentId, codes) {
        const ui = await this.requestUi(documentId, "النظم الاختيارية");
        const filled = await ui.itemDeterminants();
        if (filled.length)
            this.log("✓ محددات البنود: " + filled.join(" · "));
        return ui.optionalSystems(codes);
    }

    async declareSpecs(documentId) {
        const ui = await this.requestUi(documentId, "اقرارات المتعامل");
        const name = await ui.specsDeclaration();
        this.keepChecked = [name];
    }

    async readAcid(documentId) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            const header = await this.openRequestWithRetry(documentId);
            const acid = (header.match(/ACID : (\d{19})/) || [])[1];
            if (acid) return { acid, header };
            if (attempt < 3) {
                this.log("رقم الـ ACID لسه مظهرش، إعادة القراءة (" + attempt + ")");
                await this.ePage.waitForTimeout(4000);
            } else {
                return { acid: null, header };
            }
        }
    }

    async run(exporter, existing, plan) {
        if (!isTeach())
            return this.runSteps(exporter, existing, plan);
        this.guide = null;
        try {
            const result = await this.runSteps(exporter, existing, plan);
            if (this.guide) {
                if (this.ePage) await this.guide.step(this.ePage, { title: "الـ ACID طلع: " + result.acid });
                this.guide.finish("الـ ACID طلع: " + result.acid, "ACID " + result.acid);
                result.guide = this.guide.url;
                this.log("شرح الخطوات: " + path.join(this.guide.dir, "index.html"));
            }
            return result;
        } catch (e) {
            if (this.guide) {
                await this.guide.fail(e.stash ? e.stash.page : this.ePage, e.message);
                e.guide = this.guide.url;
                this.log("شرح الخطوات: " + path.join(this.guide.dir, "index.html"));
            }
            throw e;
        } finally {
            this.guide = null;
        }
    }

    async runSteps(exporter, existing, plan) {
        plan = normalizePlan(plan || this.plan);
        this.plan = plan;
        const list = buildSteps(plan);
        let skipPayment = false;
        let determinantsFilled = false;
        let optionalAdded = false;
        let specsDeclared = false;
        this.keepChecked = [];
        let declarantTax = plan.declarant || "";
        let declarantFixed = false;
        if (declarantTax) this.log("مقدم البيان: " + declarantTax);
        this.stepsStarted = false;
        const preliminary = existing || await this.createPreliminary(exporter);
        this.lastPreliminary = preliminary;
        this.log("الرقم المبدئي: " + preliminary.number + " (DocumentID " + preliminary.documentId + ")");
        if (isTeach() && !this.guide) this.guide = preliminary.guide || new TeachGuide("ACID - طلب مبدئي " + preliminary.number, "acid");
        const savedIndex = list.findIndex(s => s.name.includes("Save request"));
        const requestIndex = steps.findIndex(s => s.name.includes("Request ACID"));
        const retryable = ["network", "server", "session", "open", "timeout", "waf"];

        const relogin = async () => {
            this.log("جلسة eservices وقعت، دخول تاني وتكملة");
            await this.signIn(true);
        };
        for (let round = 1; round <= 4; round++) {
            this.log("فتح الطلب في eservices" + (round > 1 ? " (محاولة " + round + ")" : ""));
            let opened;
            try {
                opened = await this.openRequestWithRetry(preliminary.documentId);
            } catch (e) {
                if (round < 4 && !e.refused && retryable.includes(e.kind)) {
                    this.log("فشل فتح الطلب، إعادة: " + e.message);
                    if (e.kind === "session") await relogin();
                    continue;
                }
                throw e;
            }
            this.log("اتفتح: " + opened);
            if (this.guide) await this.guide.step(this.ePage, { title: "فتح الطلب المبدئي " + preliminary.number + " في eservices", note: round > 1 ? "محاولة " + round : "" });
            const issued = (opened.match(/ACID : (\d{19})/) || [])[1];
            if (issued) {
                this.log("الطلب ده طلع له ACID");
                this.lastPreliminary = null;
                return { preliminary: preliminary.number, documentId: preliminary.documentId, acid: issued, header: opened };
            }
            if (process.env.SKIP_OPEN_CHECK !== "1" && opened.includes("Pre ACID : " + preliminary.number) === false)
                throw new ToolError("screen", "صفحة الطلب اتفتحت بس عنوانها مش فيه 'Pre ACID : " + preliminary.number + "': يا اتفتح طلب تاني يا شكل العنوان اتغير", [opened]);
            const hasItem = await this.ePage.evaluate(code => document.body.innerText.includes(code), plan.items[0].tariff).catch(() => false);
            let result;
            let savedAt = savedIndex;
            this.stepsStarted = true;
            if (hasItem) {
                const replay = replaySteps(plan);
                replay.list = withDeclarant(replay.list, declarantTax);
                this.currentList = replay.list;
                savedAt = replay.list.findIndex(s => s.name.includes("Save request"));
                this.log("الطلب فيه البنود من المحاولة اللي فاتت، هكمّل من غير ما أضيفها تاني");
                result = await this.completeRequest(this.ePage, replay.list.map((x, k) => k), replay.state, replay.list);
            } else {
                let current = list;
                if (skipPayment) {
                    this.log("طريقة السداد اتحفظت من المحاولة اللي فاتت، هكمّل من بعدها");
                    const head = [makeStep("عدد بنود الفاتورة", COUNT_FIELD, { [COUNT_FIELD]: "{{itemCount}}" }), makeStep("أسلوب السداد", PAY_FIELD, { [PAY_FIELD]: "Open Account" })];
                    current = list.flatMap(s => /^03\./.test(s.name) ? head : /^04\./.test(s.name) ? [] : [s]);
                }
                current = withDeclarant(current, declarantTax);
                this.currentList = current;
                savedAt = current.findIndex(s => s.name.includes("Save request"));
                result = await this.completeRequest(this.ePage, 0, null, current);
            }
            if (result.done) {
                this.log("قراءة رقم الـ ACID");
                const read = await this.acidFor(preliminary);
                if (!read.acid)
                    throw new ToolError("screen", "الخطوات كلها عدّت بس مش لاقي رقم ACID في عنوان الطلب: يا الإصدار اتأخر يا شكل العنوان اتغير", [read.header]);
                this.lastPreliminary = null;
                return { preliminary: preliminary.number, documentId: preliminary.documentId, acid: read.acid, header: read.header };
            }

            const failedIndex = result.index;
            if (result.kind === "session" && round < 4) {
                await relogin();
                continue;
            }
            if (result.kind === "stale" && round < 4) {
                if (skipPayment || result.index > list.findIndex(s => s.name.startsWith("04."))) skipPayment = true;
                this.log(result.message + "، جلسة eservices جديدة وإعادة الطلب");
                await this.resetEservices();
                continue;
            }
            if (retryable.includes(result.kind) && failedIndex < savedAt && round < 4) {
                this.log("الخطوة \"" + result.step + "\" فشلت (" + result.message + ")، الطلب لسه ماتحفظش فهعيد من الأول");
                continue;
            }
            const said = [result.message].concat(result.details || []).join(" ");
            if (result.kind === "validation" && /محددات البنود الجمركية/.test(said) && !determinantsFilled && round < 4) {
                determinantsFilled = true;
                this.log("البند محتاج «محددات البنود الجمركية»، بملاها بـ «خلاف ما ذكر» وأعيد طلب الـ ACID");
                const filled = await this.fillItemDeterminants(preliminary.documentId);
                this.log("✓ محددات البنود: " + (filled.join(" · ") || "مفيش محدد فاضي"));
                continue;
            }
            const banned = ((said.match(/حظرت[^()]*\(([^)]*)\)/) || ["", ""])[1].match(/\d{3,5}/g)) || [];
            if (banned.length && !optionalAdded) {
                optionalAdded = true;
                this.log("فيه تذييل حظر (" + banned.join("، ") + ")، بضيف النظام الاختياري على بند الفاتورة وأعيد طلب الـ ACID");
                const added = await this.addOptionalSystems(preliminary.documentId, banned);
                this.log("✓ النظم الاختيارية: " + (added.join(" · ") || "متضافة من قبل"));
                round--;
                continue;
            }
            if (/الاقرار بالالتزام بالمواصفات القياسية/.test(said) && !specsDeclared) {
                specsDeclared = true;
                this.log("eservices طالب «الإقرار بالالتزام بالمواصفات القياسية»، بعلّم عليه في «اقرار/طلبات المتعامل» وأعيد طلب الـ ACID");
                await this.declareSpecs(preliminary.documentId);
                this.log("✓ الإقرار بالمواصفات القياسية");
                round--;
                continue;
            }
            const companyTax = String((this.org || {}).tax_number || "");
            if (result.kind === "validation" && (/مقدم البيان|صاحب الشأن|تفويض/.test(said) || (/Save request/.test(result.step || "") && !(result.details || []).length)) && declarantTax !== companyTax && !declarantFixed && companyTax && round < 4) {
                declarantFixed = true;
                this.log("«مقدم البيان»" + (declarantTax ? " (" + declarantTax + ")" : "") + " اترفض: " + said.replace(/\s+/g, " ").slice(0, 160) + " · بحط الرقم الضريبي لصاحب الشأن (" + companyTax + ") وأعيد الحفظ");
                declarantTax = companyTax;
                continue;
            }
            const stash = this.stashPage(result);
            if (retryable.includes(result.kind) && failedIndex >= savedAt) {
                this.log("الخطوة \"" + result.step + "\" فشلت بعد الحفظ، هشوف لو الـ ACID طلع");
                const read = await this.readAcid(preliminary.documentId).catch(() => ({ acid: null }));
                if (read.acid) {
                    this.dropStash(stash);
                    this.lastPreliminary = null;
                    return { preliminary: preliminary.number, documentId: preliminary.documentId, acid: read.acid, header: read.header };
                }
            }
            const shot = await this.saveScreenshot(stash ? stash.page : null);
            if (shot) result.details = (result.details || []).concat("صورة الشاشة: " + shot);
            const error = new ToolError(result.kind, "الخطوة \"" + result.step + "\": " + result.message, result.details);
            error.stash = stash;
            throw error;
        }
        throw new ToolError("open", "الطلب ماكملش في eservices بعد 4 محاولات");
    }
}

module.exports = { allowLocalSigner, networkArgs, BATCH_WORKERS, AcidSession, createBody, ToolError, buildSteps, normalizePlan, replaySteps, profileDir, chromium, browserPath, blockHeavy };
