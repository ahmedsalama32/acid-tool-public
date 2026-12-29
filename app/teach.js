const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "videos");
const OLD_ROOT = path.join(__dirname, "..", "guides");
try { if (fs.existsSync(OLD_ROOT) && !fs.existsSync(ROOT)) fs.renameSync(OLD_ROOT, ROOT); } catch {}
try { fs.mkdirSync(ROOT, { recursive: true }); } catch {}

let on = false;
const setTeach = value => { on = !!value; };
const isTeach = () => on;

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const safe = text => String(text).replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60);
const escape = text => String(text ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function drawMarks(marks) {
    const clean = t => String(t || "").replace(/\s+/g, " ").replace(/[:：*]\s*$/, "").trim();
    const secret = el => !!el && (el.type === "password" || /otp|one-time|pin|password|passcode|verification|رمز|كلمة/i.test([el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute("aria-label")].join(" ")));
    const find = id => {
        if (id.startsWith("[data-teach=")) return document.querySelector(id);
        const under = id.replace(/\$/g, "_");
        const tries = [id, under, under + "_tx", under + "_dl", under + "_ck", under + "_lb"];
        for (const t of tries) {
            const e = document.getElementById(t) || document.getElementsByName(t)[0];
            if (e) return e;
        }
        return null;
    };
    const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const labelOf = el => {
        if (el.id) {
            const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
            if (l && clean(l.innerText)) return clean(l.innerText);
        }
        const lbText = id => { const l = id && document.getElementById(id + "_lb"); return l && l !== el && !l.contains(el) ? clean(l.textContent) : ""; };
        const cell = el.closest("td");
        const grid = cell && cell.closest("table");
        if (grid && /gv$/.test(grid.id || "")) {
            const head = grid.querySelector("tr");
            const th = head && head.children[cell.cellIndex];
            const t = th && clean(th.textContent);
            if (t) return "عمود «" + t + "»";
        }
        for (let a = el, up = 0; a && a !== document.body && up < 6; a = a.parentElement, up++) {
            const t = lbText(a.id);
            if (t) return t;
        }
        for (let a = el, up = 0; a && a !== document.body && up < 5; a = a.parentElement, up++) {
            const p = a.previousElementSibling;
            const t = p && lbText(p.id);
            if (t) return "الحقل اللي بعد «" + t + "»";
        }
        if (/[$_]RCk$/.test(el.name || el.id || "")) return "علامة اختيار الصف";
        if (/[$_]HCk$/.test(el.name || el.id || "")) return "علامة اختيار كل الصفوف";
        if (/^_mw_/.test(el.id || el.name || "")) return "";
        let n = el;
        for (let up = 0; up < 7 && n && n !== document.body; up++, n = n.parentElement) {
            let p = n.previousElementSibling;
            for (let k = 0; k < 3 && p; k++, p = p.previousElementSibling) {
                const t = clean(p.innerText);
                if (t && t.length <= 70 && !p.contains(el)) return t;
            }
        }
        return clean(el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "");
    };
    const textOf = el => clean(el.innerText || el.value || el.getAttribute("title") || "").slice(0, 70);

    const out = [];
    const layer = document.createElement("div");
    layer.id = "__teachLayer";
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    for (const m of marks) {
        let el = find(m.id);
        let label = "";
        let value = m.value ?? "";
        if (m.kind === "click") {
            const row = /Row(?:Double)?Click\$(\d+)/.exec(m.arg || "");
            if (el && row) {
                const tr = el.querySelector('tr[dgr="' + row[1] + '"]') || el.querySelectorAll("tr")[Number(row[1]) + 1];
                if (tr) { el = tr; label = "صف: " + textOf(tr); }
            }
            if (el && !label) {
                const own = textOf(el);
                const near = own ? "" : labelOf(el);
                label = own || (near && el.querySelector("img") ? "عدسة البحث بتاعة «" + near + "»" : near);
            }
            if (el && /EnterKeyPressed/.test(m.arg || "")) label = (labelOf(el) || label) + " (Enter)";
        } else if (m.kind === "press") {
            if (el) label = labelOf(el) || textOf(el);
            if (secret(el) && /^\d$/.test(String(value))) value = "•";
        } else if (m.kind === "file" || m.kind === "check") {
            if (el) label = labelOf(el) || textOf(el);
        } else if (el) {
            label = labelOf(el);
            if (secret(el) || m.mask) {
                value = value ? "••••••" : "";
            } else if (el.tagName === "SELECT") {
                const opt = [...el.options].find(o => o.value === String(value) || clean(o.text) === String(value));
                if (opt) { if (!m.live) el.value = opt.value; value = clean(opt.text) || value; }
            } else if (el.type === "checkbox") {
                if (!m.live) el.checked = !!value;
                value = value ? "✓" : "✗";
            } else if ("value" in el && !m.live) {
                el.value = String(value);
            }
        }
        if (m.label) label = m.label;
        const fallback = m.id.startsWith("[data-teach=") ? (el ? "حقل" : "عنصر مش ظاهر") : (el ? "حقل" : "حقل مخفي") + " (" + m.id.split("$").slice(-3).join("$") + ")";
        const item = { kind: m.kind, label: label || fallback, value: m.kind === "click" ? "" : String(value), found: shown(el) };
        out.push({ item, el });
    }
    const focus = out.find(x => x.item.found && (x.item.kind === "click" || x.item.kind === "press")) || out.find(x => x.item.found);
    if (focus) {
        focus.el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const frame = () => new Promise(r => setTimeout(r, 50));
        const until = Date.now() + 1500;
        let last = null, still = 0;
        while (Date.now() < until && still < 3) {
            await frame();
            const top = focus.el.getBoundingClientRect().top;
            still = top === last ? still + 1 : 0;
            last = top;
        }
    }
    const inView = e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
    const onTop = e => {
        const r = e.getBoundingClientRect();
        const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
        const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
        const top = document.elementFromPoint(x, y);
        if (!top) return false;
        if (top === e || e.contains(top)) return true;
        for (let a = e.parentElement, up = 0; a && up < 3; a = a.parentElement, up++) if (a === top) return true;
        const row = e.closest("tr");
        return !!row && row.contains(top);
    };
    let count = 0;
    for (const { item, el } of out) {
        if (!item.found) continue;
        if (!inView(el)) { item.off = true; continue; }
        if (!onTop(el)) { item.found = false; item.covered = true; continue; }
        item.n = ++count;
    }
    const badges = new Map();
    for (const { item, el } of out) {
        if (!item.n) continue;
        const r = el.getBoundingClientRect();
        const shift = (badges.get(el) || 0) * 28;
        badges.set(el, (badges.get(el) || 0) + 1);
        const color = item.kind === "click" || item.kind === "press" ? "#e11d48" : "#2563eb";
        const box = document.createElement("div");
        box.style.cssText = "position:fixed;left:" + (r.left - 3) + "px;top:" + (r.top - 3) + "px;width:" + (r.width + 6) + "px;height:" + (r.height + 6) + "px;box-sizing:border-box;border:2px solid " + color + ";border-radius:6px;box-shadow:0 0 0 3px " + color + "33";
        const badge = document.createElement("div");
        badge.textContent = item.n;
        badge.style.cssText = "position:fixed;left:" + (Math.max(2, r.left - 16) + shift) + "px;top:" + Math.max(2, r.top - 16) + "px;min-width:24px;height:24px;padding:0 6px;border-radius:12px;background:" + color + ";color:#fff;font:700 14px/24px Segoe UI,Tahoma,sans-serif;text-align:center;box-shadow:0 2px 6px #0005";
        layer.appendChild(box);
        layer.appendChild(badge);
    }
    document.body.appendChild(layer);
    return out.map(x => x.item);
}

function caption({ n, title, note, error }) {
    const layer = document.getElementById("__teachLayer");
    if (!layer) return;
    const bar = document.createElement("div");
    bar.dir = "rtl";
    bar.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);max-width:80vw;display:flex;gap:10px;align-items:center;padding:8px 16px;border-radius:12px;background:" + (error ? "#b91c1c" : "#0f172aee") + ";color:#fff;font:600 18px/1.5 Segoe UI,Tahoma,sans-serif;box-shadow:0 6px 20px #0006";
    const num = document.createElement("span");
    num.textContent = n;
    num.style.cssText = "flex:none;min-width:30px;height:30px;border-radius:15px;background:#fff;color:" + (error ? "#b91c1c" : "#4f46e5") + ";display:grid;place-items:center;font-weight:800";
    const text = document.createElement("span");
    text.textContent = title + (note && error ? " · " + note : "");
    text.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    bar.append(num, text);
    layer.appendChild(bar);
}

const TITLES = [
    ["Invoice total", "إجمالي الفاتورة والعملة"],
    ["Payment: one installment", "طريقة الدفع: دفعة واحدة"],
    ["Confirm tariff", "تأكيد بند التعريفة"],
    ["Confirm", "تأكيد (هل أنت متأكد؟)"],
    ["Payment method + add item", "أسلوب السداد وإضافة صنف"],
    ["Item: open tariff search", "فتح البحث عن بند التعريفة"],
    ["Tariff search", "البحث برقم البند"],
    ["Pick", "اختيار البند من النتيجة"],
    ["Country of origin", "دولة المنشأ"],
    ["Loading place", "ميناء الشحن"],
    ["Item field", "غرض الاستخدام"],
    ["Standard:", "نوع المواصفة"],
    ["Save item", "حفظ الصنف"],
    ["Close item dialog", "إغلاق نافذة الصنف"],
    ["Save request", "حفظ الطلب"],
    ["Close warnings", "إغلاق التنبيهات"],
    ["Request ACID", "طلب رقم ACID"],
    ["Wait for rules and fees", "انتظار تنفيذ القواعد والرسوم"],
    ["Close final warnings", "إغلاق التنبيهات الأخيرة"],
];
function arabicTitle(title) {
    const text = String(title || "").replace(/^\d+\.\s*/, "");
    const hit = TITLES.find(([prefix]) => text.startsWith(prefix));
    if (!hit) return text;
    const item = text.match(/ (\d+)$/);
    const numbered = item && !/= \d+$/.test(text);
    return hit[1] + (numbered ? " " + item[1] : "");
}

class TeachGuide {
    constructor(title, kind) {
        this.title = title;
        this.kind = kind || "";
        this.started = new Date();
        this.name = safe(title) + "-" + stamp();
        this.dir = path.join(ROOT, this.name);
        this.steps = [];
        this.result = null;
        fs.mkdirSync(this.dir, { recursive: true });
    }

    get url() {
        return "/guides/" + encodeURIComponent(this.name) + "/index.html";
    }

    async record(page) {
        this.recs = this.recs || [];
        const old = this.recs.find(r => r.page === page);
        if (old) return old;
        const rec = { page, file: "video-" + (this.recs.length + 1) + ".webm", t0: 0, ok: false };
        this.recs.push(rec);
        const start = () => page.screencast.start({ path: path.join(this.dir, rec.file), size: { width: 1400, height: 900 } });
        try {
            await start().catch(async () => { await page.screencast.stop().catch(() => {}); await start(); });
            rec.t0 = Date.now();
            rec.ok = true;
            const close = page.close.bind(page);
            page.close = async (...args) => {
                if (!rec.stopped) { rec.stopped = true; await page.screencast.stop().catch(() => {}); }
                return close(...args);
            };
            page.once("close", () => { rec.stopped = true; });
        } catch {}
        return rec;
    }

    async stopVideos() {
        for (const rec of this.recs || []) {
            if (!rec.ok || rec.stopped) continue;
            rec.stopped = true;
            await rec.page.screencast.stop().catch(() => {});
        }
    }

    async step(page, { title, marks, note, error }) {
        const n = this.steps.length + 1;
        const name = arabicTitle(title);
        let items = [];
        let at = null;
        let shot = "";
        this.filled = this.filled || new Map();
        marks = (marks || []).filter(m => !(m.kind === "fill" && !m.live && this.filled.get(m.id) === String(m.value ?? "")));
        for (const m of marks) if (m.kind === "fill" && !m.live) this.filled.set(m.id, String(m.value ?? ""));
        const rec = page.isClosed() ? null : await this.record(page);
        try {
            items = await page.evaluate(drawMarks, marks);
            await page.evaluate(caption, { n, title: name, note: note || "", error: !!error });
            if (rec && rec.ok) {
                at = Math.max(0, (Date.now() - rec.t0) / 1000 - 0.3);
                await page.waitForTimeout(error ? 2500 : 1100);
            } else {
                shot = String(n).padStart(3, "0") + ".png";
                await page.waitForTimeout(120);
                await page.screenshot({ path: path.join(this.dir, shot), timeout: 15000 });
            }
        } catch {}
        await page.evaluate(() => { const l = document.getElementById("__teachLayer"); if (l) l.remove(); }).catch(() => {});
        const video = rec && rec.ok ? rec.file : "";
        this.steps.push({ n, title: name, note: note || "", items, video, at, shot: shot && fs.existsSync(path.join(this.dir, shot)) ? shot : "", error: !!error });
        this.save();
    }

    async fail(page, message) {
        if (page && !page.isClosed()) await this.step(page, { title: "وقف هنا", note: message, error: true });
        this.result = { ok: false, text: message };
        await this.stopVideos();
        this.save();
    }

    finish(text, title) {
        if (title) this.title = title;
        this.result = { ok: true, text };
        this.save();
        this.stopVideos().then(() => this.save());
    }

    save() {
        try {
            fs.writeFileSync(path.join(this.dir, "index.html"), render(this));
            fs.writeFileSync(path.join(this.dir, "guide.json"), JSON.stringify({ title: this.title, kind: this.kind, started: this.started.toISOString(), steps: this.steps.length, result: this.result }));
        } catch {}
    }
}

function render(g) {
    const when = g.started.toLocaleString("ar-EG");
    const videos = [...new Set(g.steps.filter(s => s.video).map(s => s.video))];
    const seek = s => s.video ? " data-v='" + escape(s.video) + "' data-t='" + s.at.toFixed(1) + "'" : "";
    const clock = t => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
    const toc = g.steps.map(s => "<a href='#s" + s.n + "' id='t" + s.n + "' class='" + (s.error ? "bad" : "") + "'" + seek(s) + "><b>" + s.n + "</b><span>" + escape(s.title) + "</span>" + (s.video ? "<em>" + clock(s.at) + "</em>" : "") + "</a>").join("");
    const cards = g.steps.map(s => {
        const rows = s.items.map(i => {
            const red = i.kind === "click" || i.kind === "press";
            const verb = { click: "داس على", press: "داس زرار", fill: "ملأ", file: "رفع ملف في", check: "علّم على" }[i.kind] || "ملأ";
            const val = i.kind === "click" ? "" : i.kind === "check" ? "" : " <span class='val'>" + escape(i.value || "(فاضي)") + "</span>";
            const what = "<span class='verb " + (red ? "click" : "fill") + "'>" + verb + "</span> <b>" + escape(i.label) + "</b>" + val;
            return "<li class='" + (i.found ? "" : "hidden") + "'>" + (i.n ? "<i class='" + (red ? "click" : "fill") + "'>" + i.n + "</i>" : "<i class='none'>·</i>") + what + (i.off ? " <small>(برّه الصورة)</small>" : i.covered ? " <small>(مش باين في الصورة: القسم بتاعه مقفول أو متغطي)</small>" : i.found ? "" : " <small>(مش ظاهر في الشاشة)</small>") + "</li>";
        }).join("");
        return "<section id='s" + s.n + "' class='" + (s.error ? "err" : "") + "'" + seek(s) + ">"
            + "<header><span class='num'>" + s.n + "</span><h2>" + escape(s.title) + "</h2>" + (s.video ? "<button type='button' class='play'>▶ " + clock(s.at) + (videos.length > 1 ? " · فيديو " + (videos.indexOf(s.video) + 1) : "") + "</button>" : "") + "</header>"
            + (rows ? "<ul class='acts'>" + rows + "</ul>" : "")
            + (s.note ? "<p class='note'>" + escape(s.note) + "</p>" : "")
            + (s.shot ? "<figure><img loading='lazy' src='" + s.shot + "' alt='" + escape(s.title) + "'></figure>" : "")
            + "</section>";
    }).join("");
    const res = g.result ? "<div class='res " + (g.result.ok ? "ok" : "bad") + "'>" + (g.result.ok ? "✓ " : "✗ ") + escape(g.result.text) + "</div>" : "<div class='res run'>لسه شغال…</div>";
    return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(g.title)} · شرح الخطوات</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.7 "Segoe UI",Tahoma,sans-serif;background:#f3f5f9;color:#0f172a}
.top{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e2e8f0;padding:14px 24px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.top h1{margin:0;font-size:20px}.top .meta{color:#64748b;font-size:13.5px}.res{margin-inline-start:auto;padding:6px 14px;border-radius:999px;font-weight:600;font-size:14px}
.res.ok{background:#dcfce7;color:#166534}.res.bad{background:#fee2e2;color:#b91c1c}.res.run{background:#eef2ff;color:#4338ca}
.wrap{display:grid;grid-template-columns:260px 1fr;gap:24px;max-width:1500px;margin:0 auto;padding:24px}
nav{position:sticky;top:84px;align-self:start;max-height:calc(100vh - 110px);overflow:auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:8px}
nav a{display:flex;gap:10px;align-items:baseline;padding:6px 10px;border-radius:8px;color:#334155;text-decoration:none;font-size:13.5px}
nav a:hover{background:#f1f5f9}nav a b{color:#4f46e5;min-width:22px}nav a.bad b,nav a.bad{color:#b91c1c}
.legend{display:flex;gap:14px;font-size:13px;color:#475569;margin:0 0 14px}.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-inline-end:6px;vertical-align:-1px}
section{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:18px 20px;margin-bottom:22px;box-shadow:0 1px 3px rgba(15,23,42,.05);scroll-margin-top:90px}
section.err{border:2px solid #fca5a5}
section header{display:flex;gap:12px;align-items:center}section h2{margin:0;font-size:17px}
.num{flex:none;width:32px;height:32px;border-radius:50%;background:#eef2ff;color:#4f46e5;display:grid;place-items:center;font-weight:700}
section.err .num{background:#fee2e2;color:#b91c1c}
.acts{list-style:none;padding:0;margin:12px 0 0;display:grid;gap:6px}
.acts li{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.acts li.hidden{color:#94a3b8}
.acts i{font-style:normal;flex:none;min-width:24px;height:24px;border-radius:12px;color:#fff;display:grid;place-items:center;font-size:13px;font-weight:700;padding:0 6px}
.acts i.click{background:#e11d48}.acts i.fill{background:#2563eb}.acts i.none{background:#cbd5e1}
.verb{font-size:13px;padding:1px 8px;border-radius:6px}.verb.click{background:#ffe4e6;color:#be123c}.verb.fill{background:#dbeafe;color:#1d4ed8}
.val{font-family:Consolas,monospace;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:6px;padding:0 8px;direction:ltr;unicode-bidi:isolate}
.note{color:#475569;background:#f1f5f9;border-radius:8px;padding:8px 12px;margin:12px 0 0}section.err .note{color:#b91c1c;background:#fef2f2}
figure{margin:14px 0 0;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;cursor:zoom-in;background:#f8fafc}
figure img{display:block;width:100%}
#lb{position:fixed;inset:0;background:rgba(15,23,42,.85);display:none;z-index:20;overflow:auto;cursor:zoom-out}#lb.on{display:block}#lb img{display:block;margin:20px auto;max-width:none}
nav a em{margin-inline-start:auto;font-style:normal;font-size:12px;color:#94a3b8;font-family:Consolas,monospace}
nav a.on{background:#eef2ff;color:#3730a3;font-weight:600}
.player{position:sticky;top:76px;z-index:4;background:#0f172a;border-radius:14px;overflow:hidden;margin-bottom:18px;box-shadow:0 8px 24px rgba(15,23,42,.25)}
.player video{display:block;width:100%;max-height:62vh;background:#000}
.vtabs{display:flex;gap:6px;padding:8px 10px;background:#0f172a}.vtabs button{border:0;border-radius:8px;padding:4px 12px;background:#1e293b;color:#cbd5e1;font:600 13px Segoe UI,Tahoma,sans-serif;cursor:pointer}.vtabs button.on{background:#4f46e5;color:#fff}
section[data-v]{cursor:pointer}section.on{border-color:#6366f1;box-shadow:0 0 0 2px #6366f155}
.play{margin-inline-start:auto;border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:999px;padding:3px 12px;font:600 13px Segoe UI,Tahoma,sans-serif;cursor:pointer;direction:ltr}
.play:hover{background:#4f46e5;color:#fff}
@media(max-width:900px){.wrap{grid-template-columns:1fr}nav{display:none}.player{top:60px}}
</style></head><body>
<div class="top"><h1>${escape(g.title)}</h1><span class="meta">${escape(when)} · ${g.steps.length} خطوة</span>${res}</div>
<div class="wrap"><nav>${toc}</nav><main>
<div class="legend"><span><i style="background:#2563eb"></i>حقل اتملى</span><span><i style="background:#e11d48"></i>زرار/صف اتداس عليه</span><span>${videos.length ? "الأرقام على الفيديو = أرقام الليستة · دوس على أي خطوة يروح لها في الفيديو" : "الأرقام على الصورة = أرقام الليستة"}</span></div>
${videos.length ? "<div class='player'><video id='vid' controls preload='metadata' src='" + escape(videos[0]) + "'></video>" + (videos.length > 1 ? "<div class='vtabs'>" + videos.map((v, i) => "<button type='button' data-v='" + escape(v) + "' data-t='0'" + (i ? "" : " class='on'") + ">فيديو " + (i + 1) + "</button>").join("") + "</div>" : "") + "</div>" : ""}
${cards}</main></div><div id="lb"><img alt=""></div>
<script>(()=>{const vid=document.getElementById("vid");if(!vid)return;const marks=[...document.querySelectorAll("section[data-v]")].map(s=>({s,v:s.dataset.v,t:+s.dataset.t,a:document.getElementById("t"+s.id.slice(1))}));
const go=(v,t)=>{const run=()=>{vid.currentTime=t;vid.play().catch(()=>{})};if(vid.getAttribute("src")!==v){vid.src=v;vid.addEventListener("loadedmetadata",run,{once:true})}else run();document.querySelectorAll(".vtabs button").forEach(b=>b.classList.toggle("on",b.dataset.v===v))};
document.addEventListener("click",e=>{const el=e.target.closest("[data-v]");if(!el)return;e.preventDefault();go(el.dataset.v,+el.dataset.t);if(el.tagName==="A"||el.closest(".vtabs"))scrollTo({top:0,behavior:"smooth"})});
vid.addEventListener("timeupdate",()=>{const v=vid.getAttribute("src");let cur=null;for(const m of marks)if(m.v===v&&m.t<=vid.currentTime+.05)cur=m;for(const m of marks){const on=m===cur;m.s.classList.toggle("on",on);if(m.a)m.a.classList.toggle("on",on)}if(cur&&cur.a&&!cur.a.dataset.seen){cur.a.scrollIntoView({block:"nearest"})}})})();
document.addEventListener("click",e=>{const lb=document.getElementById("lb");if(e.target.closest("#lb")){lb.classList.remove("on");return}const f=e.target.closest("figure");if(f){lb.querySelector("img").src=f.querySelector("img").src;lb.classList.add("on")}});document.addEventListener("keydown",e=>{if(e.key==="Escape")document.getElementById("lb").classList.remove("on")});</script>
</body></html>`;
}

const HOOKED = Symbol("teachHooked");
let tagCount = 0;

function hookLocators(page) {
    const proto = Object.getPrototypeOf(page.locator("body"));
    if (proto[HOOKED]) return;
    proto[HOOKED] = true;
    const wrap = (name, kind, valueOf) => {
        const original = proto[name];
        if (typeof original !== "function") return;
        proto[name] = async function (...args) {
            const owner = typeof this.page === "function" ? this.page() : null;
            const context = owner && owner.context();
            const guide = context && context.__teachGuide;
            if (guide && !context.__teachBusy) {
                context.__teachBusy = true;
                try {
                    const key = "t" + (++tagCount);
                    const tagged = await this.first().evaluate((el, k) => { el.setAttribute("data-teach", k); return true; }, key, { timeout: 4000 }).catch(() => false);
                    if (tagged) {
                        const value = valueOf(args);
                        await guide.step(owner, { title: context.__teachTitle || "خطوة", marks: [{ id: '[data-teach="' + key + '"]', kind, value, live: true, mask: kind === "fill" && /^\d{4,8}$/.test(value) }] });
                    }
                } catch {}
                finally { context.__teachBusy = false; }
            }
            return original.apply(this, args);
        };
    };
    wrap("click", "click", () => "");
    wrap("dblclick", "click", () => "");
    wrap("fill", "fill", a => String(a[0] ?? ""));
    wrap("press", "press", a => String(a[0] ?? ""));
    wrap("check", "check", () => "");
    wrap("selectOption", "fill", a => String((a[0] && a[0].label) || a[0] || ""));
    wrap("setInputFiles", "file", a => [].concat(a[0]).map(f => typeof f === "string" ? path.basename(f) : (f && f.name) || "").join(", "));
}

module.exports = { TeachGuide, setTeach, isTeach, hookLocators, ROOT };
