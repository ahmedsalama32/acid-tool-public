const NEW_UCR_URL = "https://eservices.nafeza.gov.eg/NafezaIPSYSTest/OpenIDConnectLogin.aspx?Service=OpenNewRecord&RecordType=7003&TypeCode=1020&SubTypeCode=0&RSPAgency=EMOFECA&CommandArgs=81";

const PROFILES = {
    sea: { mode: "نقل بحرى", customs: "407", loading: "EGSOK", arrival: "ITPMO", storage: "954", agent: "335065120" },
    air: { mode: "نقل جوى", customs: "110", loading: "EGCAI", arrival: "DEFRA", storage: "2005793", agent: null },
};

const HEAD = "_mw$wf$lf$ph$ctl00$ctl01$";
const F = {
    applier: HEAD + "ctl02$ctl00$ctl04$ctl00$cn$ctl00$cn$tx",
    value: HEAD + "ctl02$ctl00$ctl04$ctl06$cn$tx",
    regime: HEAD + "ctl02$ctl00$ctl06$ctl00$cn$ctl00$cn$tx",
    submission: HEAD + "ctl02$ctl00$ctl06$ctl01$cn$ctl00$cn$tx",
    procCustoms: HEAD + "ctl02$ctl00$ctl07$ctl00$cn$ctl00$cn$tx",
    exporter: HEAD + "ctl02$ctl00$ctl00$ctl00$cn$tx",
    mode: HEAD + "ctl11$ctl00$ctl00$ctl00$ctl00$cn$dl",
    shipType: HEAD + "ctl11$ctl00$ctl00$ctl00$ctl01$cn$dl",
    finalCustoms: HEAD + "ctl11$ctl00$ctl00$ctl00$ctl02$cn$ctl00$cn$tx",
    loading: HEAD + "ctl11$ctl00$ctl00$ctl00$ctl03$cn$ctl00$cn$tx",
    arrival: HEAD + "ctl11$ctl00$ctl00$ctl00$ctl04$cn$ctl00$cn$tx",
    agent: HEAD + "ctl11$ctl00$ctl00$ctl01$ctl00$cn$ctl00$cn$tx",
    storage: HEAD + "ctl11$ctl00$ctl00$ctl02$ctl02$cn$ctl00$cn$tx",
    invNumber: HEAD + "ctl17$ctl00$ctl00$ctl02$ctl00$ctl00$cn$tx",
    invIncoterm: HEAD + "ctl17$ctl00$ctl00$ctl02$ctl00$ctl02$cn$dl",
    invImporter: HEAD + "ctl17$ctl00$ctl00$ctl02$ctl00$ctl04$cn$tx",
    invCountry: HEAD + "ctl17$ctl00$ctl00$ctl02$ctl00$ctl05$cn$ctl00$cn$tx",
    invValue: HEAD + "ctl17$ctl00$ctl00$ctl03$ctl00$ctl00$cn$tx",
    invCurrency: HEAD + "ctl17$ctl00$ctl00$ctl03$ctl00$ctl01$cn$ctl00$cn$tx",
    invLocal: HEAD + "ctl17$ctl00$ctl00$ctl03$ctl00$ctl03$cn$tx",
    invCount: HEAD + "ctl17$ctl00$ctl00$ctl03$ctl00$ctl04$cn$tx",
    invPayment: HEAD + "ctl17$ctl00$ctl00$ctl04$ctl00$ctl00$cn$dl",
};
const ITEM = {
    code: "ctl02$ctl00$ctl00$ctl03$cn$tx",
    numbering: "ctl02$ctl00$ctl00$ctl05$cn$dl",
    details: "ctl02$ctl00$ctl00$ctl12$cn$tx",
    origin: "ctl05$ctl01$ctl06$cn$ctl00$cn$tx",
    purpose: "ctl05$ctl01$ctl07$cn$ctl00$cn$tx",
    kind: "ctl05$ctl01$ctl12$cn$ctl00$cn$tx",
    lots: "ctl05$ctl01$ctl15$cn$tx",
    qty: "ctl05$ctl01$ctl32$cn$tx",
    qtyUnit: "ctl05$ctl01$ctl33$cn$ctl00$cn$tx",
    weight: "ctl05$ctl01$ctl34$cn$tx",
    weightUnit: "ctl05$ctl01$ctl35$cn$ctl00$cn$tx",
    netWeight: "ctl05$ctl01$ctl41$cn$tx",
    amount: "ctl08$ctl01$ctl00$cn$tx",
};

class UcrError extends Error {
    constructor(step, message, details) { super(message); this.kind = "ucr"; this.step = step; this.details = details || []; }
}

const windowIds = page => page.evaluate(() => [...document.querySelectorAll("[id^=_mw_]")].map(e => e.id).filter(i => /^_mw_(ww[0-9A-Za-z]+_)*ww[0-9A-Za-z]+$/.test(i)));
const windowText = (page, id) => page.evaluate(i => { const e = document.getElementById(i); return e ? e.innerText.replace(/\s+/g, " ").trim() : ""; }, id);
const sel = name => '[name="' + name + '"]';

const busy = page => page.evaluate(() => { const o = document.getElementById("_ubaMainProgressOverlay"); return !!(o && (o.offsetWidth || o.offsetHeight) && getComputedStyle(o).display !== "none" && getComputedStyle(o).visibility === "visible"); }).catch(() => true);

async function idle(page, timeout) {
    for (let i = 0; i < (timeout || 120); i++) {
        if (!(await busy(page))) return;
        await page.waitForTimeout(500);
    }
}

async function settle(page, ms) {
    await page.waitForTimeout(ms || 1500);
    await idle(page);
}

async function newWindow(page, before, timeout) {
    for (let i = 0; i < (timeout || 15); i++) {
        await page.waitForTimeout(300);
        const now = await windowIds(page);
        const fresh = now.filter(w => !before.includes(w));
        if (fresh.length) return fresh[fresh.length - 1];
    }
    return null;
}

async function clickIn(page, win, text) {
    await page.locator("#" + win + " span").filter({ hasText: new RegExp("^" + text + "$") }).first().click();
}

// handles the dialogs that pop after an action: accepts "continue?" warnings, closes info, throws on errors
async function resolveDialogs(page, step, keep, timeout) {
    const warnings = [];
    let quiet = 0;
    for (let i = 0; i < (timeout || 20); i++) {
        await page.waitForTimeout(350);
        await idle(page);
        const wins = (await windowIds(page)).filter(w => !(keep || []).includes(w));
        if (!wins.length) { if (++quiet >= 3) return warnings; continue; }
        quiet = 0;
        const w = wins[wins.length - 1];
        const t = await windowText(page, w);
        if (/هل تريد الأستمرار/.test(t)) { warnings.push(t.replace(/^.*?التالية؟/, "").replace(/نعم لا$/, "").trim()); await clickIn(page, w, "نعم"); await settle(page, 500); continue; }
        if (/لا يمكن إتمام|تصحيح الأخطاء/.test(t)) {
            const items = t.replace(/^.*?التالية/, "").replace(/إغلاق$/, "").trim();
            await clickIn(page, w, "إغلاق").catch(() => {});
            throw new UcrError(step, "eservices رفض الخطوة \"" + step + "\"", [items]);
        }
        if (/تنبيه/.test(t) && /موافق$/.test(t)) {
            const msg = t.replace(/^تنبيه/, "").replace(/موافق$/, "").trim();
            await clickIn(page, w, "موافق").catch(() => {});
            throw new UcrError(step, "eservices: " + msg);
        }
    }
    return warnings;
}

async function fill(page, name, value, key) {
    const e = page.locator(sel(name));
    if (!(await e.count())) throw new UcrError("fill", "الحقل مش موجود في الشاشة", [name]);
    await e.scrollIntoViewIfNeeded().catch(() => {});
    await e.fill(String(value));
    if (key === "Enter") {
        await Promise.all([
            page.waitForNavigation({ waitUntil: "load", timeout: 20000 }).catch(() => {}),
            e.press("Enter"),
        ]);
        await page.waitForSelector("[name=__VIEWSTATEKEY]", { state: "attached", timeout: 30000 }).catch(() => {});
        await settle(page, 200);
        return;
    }
    await e.press(key || "Tab");
    await settle(page, 300);
}

async function lookup(page, name, value, step) {
    await fill(page, name, value, "Enter");
    const got = await page.locator(sel(name)).inputValue().catch(() => "");
    const label = await page.evaluate(n => { const e = document.querySelector('[name="' + n + '"]'); const row = e && e.closest("[id$='_cn']"); return row ? row.innerText.replace(/\s+/g, " ").trim() : ""; }, name);
    if (/لا توجد بيانات مطابقة/.test(label)) throw new UcrError(step, "الكود " + value + " مش موجود في \"" + step + "\"");
    return got;
}

async function choose(page, name, label) {
    await page.locator(sel(name)).scrollIntoViewIfNeeded().catch(() => {});
    await page.selectOption(sel(name), { label });
    await settle(page, 400);
}

async function save(page, step) {
    await page.locator("span").filter({ hasText: /^حفظ$/ }).first().click();
    return resolveDialogs(page, step || "حفظ");
}

async function pickFromPopup(page, imgId, setup, rowPredicate, step) {
    const before = await windowIds(page);
    await page.click("#" + imgId);
    const w = await newWindow(page, before);
    if (!w) throw new UcrError(step, "نافذة البحث مافتحتش");
    if (setup) await setup(w);
    let cell = null;
    for (let i = 0; i < 20 && !cell; i++) {
        await page.waitForTimeout(400);
        const cells = page.locator("#" + w + " td");
        const n = await cells.count();
        for (let k = 0; k < n; k++) { const tx = (await cells.nth(k).innerText()).trim(); if (rowPredicate(tx)) { cell = cells.nth(k); break; } }
    }
    if (!cell) { await clickIn(page, w, "تراجع").catch(() => {}); throw new UcrError(step, "مالقيتش القيمة في نافذة البحث"); }
    await cell.click();
    await page.waitForTimeout(400);
    await clickIn(page, w, "موافق");
    await settle(page, 600);
}

async function createUcr(page, opts, log) {
    const say = log || (() => {});
    const p = PROFILES[opts.transport === "air" ? "air" : "sea"];
    const items = opts.items && opts.items.length ? opts.items : [{ tariff: "8484900000", value: 1000 }];
    const total = items.reduce((s, i) => s + Number(i.value), 0);
    const stamp = String(Date.now()).slice(-8);

    say("فتح طلب UCR جديد (" + (opts.transport === "air" ? "جوي" : "بحري") + ")");
    await page.goto(NEW_UCR_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    if (opts.sso) await opts.sso(page);
    await page.waitForSelector("[name=__VIEWSTATEKEY]", { state: "attached", timeout: 90000 });
    await settle(page, 800);
    const head = await page.evaluate(() => ((document.body ? document.body.innerText : "").match(/طلب افراج عن شحنة صادر[^\n]*/) || [""])[0]);
    if (!/Pre UCR/.test(head)) throw new UcrError("فتح الطلب", "الصفحة مافتحتش طلب UCR", [head]);

    const exporter = (await page.locator(sel(F.exporter)).inputValue()).trim();
    say("المُصدر: " + exporter);
    await lookup(page, F.applier, exporter, "مقدم البيان");
    await lookup(page, F.regime, "698", "النظام الجمركي");
    await lookup(page, F.submission, "1", "نظام الخضوع");
    await lookup(page, F.procCustoms, p.customs, "جمرك الإجراءات");
    await fill(page, F.value, String(total * 1000));
    await choose(page, F.mode, p.mode);
    await choose(page, F.shipType, "حاويات كاملة");
    await lookup(page, F.finalCustoms, p.customs, "جمرك التصدير النهائي");
    await lookup(page, F.loading, p.loading, "ميناء الشحن");
    await lookup(page, F.arrival, p.arrival, "ميناء الوصول");
    if (p.agent) await lookup(page, F.agent, p.agent, "التوكيل الملاحي");
    await lookup(page, F.storage, p.storage, "موقع تخزين البضاعة");
    say("✓ بيانات الطلب والشحنة");
    let warnings = await save(page, "حفظ الطلب");
    const pre = await page.evaluate(() => { const e = document.querySelector('[name$="ctl02$ctl00$ctl01$ctl04$cn$tx"]'); return e ? e.value : ""; });
    say("✓ اتحفظ، الرقم المبدئي " + pre);
    if (opts.stopAfterSave) return { preliminary: pre, page };

    const beforeInv = await windowIds(page);
    await page.getByText("أضف فاتورة", { exact: true }).first().scrollIntoViewIfNeeded();
    await page.getByText("أضف فاتورة", { exact: true }).first().click();
    await settle(page, 800);
    await resolveDialogs(page, "أضف فاتورة", beforeInv, 3);
    await fill(page, F.invNumber, "INV-" + stamp);
    await choose(page, F.invIncoterm, "FOB");
    await fill(page, F.invImporter, opts.importerName || "TEST IMPORTER GMBH");
    await lookup(page, F.invCountry, opts.importerCountry || "DE", "دولة المستورد الأجنبي");
    await fill(page, F.invValue, String(total));
    await lookup(page, F.invCurrency, "USD", "العملة");
    await fill(page, F.invCount, String(items.length));
    await choose(page, F.invPayment, "Open Account");
    warnings = warnings.concat(await save(page, "حفظ الفاتورة"));
    say("✓ الفاتورة INV-" + stamp);

    for (let k = 0; k < items.length; k++) {
        const it = items[k];
        const before = await windowIds(page);
        const add = page.getByText("أضف", { exact: true });
        const n = await add.count();
        let idx = -1;
        for (let i = 0; i < n; i++) {
            const inItems = await add.nth(i).evaluate(e => { let q = e; for (let d = 0; d < 14 && q; d++) { if (/بيانات الأصناف/.test(q.innerText || "") && /مسلسل الصنف/.test(q.innerText || "")) return true; q = q.parentElement; } return false; });
            if (inItems) idx = i;
        }
        if (idx < 0) throw new UcrError("إضافة صنف", "مش لاقي زرار إضافة الصنف");
        await add.nth(idx).scrollIntoViewIfNeeded();
        await add.nth(idx).click();
        const w = await newWindow(page, before, 20);
        if (!w) throw new UcrError("إضافة صنف", "نافذة الصنف مافتحتش");
        const W = "_mw$" + w.replace(/^_mw_/, "").replace(/_/g, "$") + "$wf$lf$ph$ctl00$ctl01$";
        const Wid = w + "_wf_lf_ph_ctl00_ctl01_";
        await fill(page, W + ITEM.code, "P-" + stamp + "-" + (k + 1));
        await choose(page, W + ITEM.numbering, "ترقيم المُصدر");
        await fill(page, W + ITEM.details, "Test export item " + (k + 1) + " HS " + it.tariff);
        await pickFromPopup(page, Wid + "ctl05_ctl01_ctl04_cn_ctl02_ctl00_im", async (pw) => {
            await page.locator("#" + pw + " input[type=checkbox]").first().check();
            await page.waitForTimeout(500);
            await page.locator("#" + pw + " input[type=text]").first().fill(it.tariff);
            await page.locator("#" + pw + " span").filter({ hasText: /^استرجع$/ }).first().click();
        }, tx => tx === it.tariff, "بند التعريفة " + it.tariff);
        await lookup(page, W + ITEM.origin, opts.origin || "EG", "دولة المنشأ");
        await lookup(page, W + ITEM.purpose, "4", "غرض التصدير");
        await pickFromPopup(page, Wid + "ctl05_ctl01_ctl12_cn_ctl02_ctl00_im", null, tx => /^\d{3,}$/.test(tx), "نوع الصنف");
        await fill(page, W + ITEM.lots, "1");
        await fill(page, W + ITEM.qty, String(it.value));
        await lookup(page, W + ITEM.qtyUnit, "KGM", "وحدة الكمية");
        await fill(page, W + ITEM.weight, String(it.value));
        await lookup(page, W + ITEM.weightUnit, "KGM", "وحدة الوزن");
        await fill(page, W + ITEM.netWeight, String(it.value));
        await fill(page, W + ITEM.amount, String(it.value));
        const open = await windowIds(page);
        await page.locator("#" + w + " span").filter({ hasText: /^حفظ$/ }).first().click();
        warnings = warnings.concat(await resolveDialogs(page, "حفظ الصنف " + (k + 1), open, 15));
        await page.locator("#" + w + " span").filter({ hasText: /^إغلاق$/ }).first().click();
        for (let i = 0; i < 10 && (await page.locator("#" + w).count()); i++) await page.waitForTimeout(300);
        say("✓ الصنف " + (k + 1) + " (" + it.tariff + ")");
    }

    const local = Number((await page.locator(sel(F.invLocal)).inputValue().catch(() => "")).replace(/,/g, "")) || 0;
    if (local > total * 1000) { await fill(page, F.value, String(Math.ceil(local))); }
    warnings = warnings.concat(await save(page, "حفظ الأصناف"));

    say("طلب رقم UCR");
    const seenCodes = new Set();
    const modeDigit = opts.transport === "air" ? "4" : "1";
    const ucrPattern = new RegExp("\\b(" + exporter + modeDigit + "\\d{4}2\\d{4})\\b", "g");
    const onResponse = async r => {
        if (r.request().method() !== "POST" || !/MainForm/.test(r.url())) return;
        const t = await r.text().catch(() => "");
        for (const m of t.matchAll(ucrPattern)) seenCodes.add(m[1]);
    };
    page.on("response", onResponse);
    const found = () => [...seenCodes].sort((a, b) => (a.slice(10, 14) + a.slice(15, 18)).localeCompare(b.slice(10, 14) + b.slice(15, 18))).pop() || null;
    await page.locator("span").filter({ hasText: /^(UCR طلب رقم|طلب رقم UCR)$/ }).first().click();
    try {
    for (let i = 0; i < 120; i++) {
        await page.waitForTimeout(500);
        const wins = await windowIds(page);
        if (wins.length) {
            const w = wins[wins.length - 1];
            const t = await windowText(page, w);
            if (/هل تريد الأستمرار/.test(t)) { warnings.push(t); await clickIn(page, w, "نعم"); await settle(page, 500); continue; }
            if (/لا يمكن إتمام|تصحيح الأخطاء/.test(t)) { await clickIn(page, w, "إغلاق").catch(() => {}); throw new UcrError("طلب رقم UCR", "eservices رفض طلب رقم UCR", [t.replace(/^.*?التالية/, "").replace(/إغلاق$/, "").trim()]); }
        }
        const title = await page.evaluate(() => ((document.body ? document.body.innerText : "").match(/طلب افراج عن شحنة صادر[^\n]*/) || [""])[0]);
        const ucr = (title.match(/UCR : (\d{19})/) || [])[1];
        if (ucr) return { ucr, preliminary: pre, warnings };
        const onForm = await page.evaluate(() => !!document.querySelector('[name$="ctl02$ctl00$ctl01$ctl04$cn$tx"]')).catch(() => true);
        if (!onForm) {
            await page.waitForTimeout(1500);
            const rows = await page.evaluate(() => [...document.querySelectorAll("tr")].map(r => r.innerText.replace(/\s+/g, " ").trim()).filter(t => /طلب افراج عن شحنة صادر \[/.test(t) && t.length < 300)).catch(() => []);
            return { ucr: found(), preliminary: pre, warnings, closed: true, rows: rows.slice(0, 5) };
        }
    }
    throw new UcrError("طلب رقم UCR", "طلب رقم UCR مخلصش بعد دقيقتين");
    } finally {
        page.off("response", onResponse);
    }
}

module.exports = { createUcr, UcrError, PROFILES, NEW_UCR_URL };
