const fs = require("fs");
const path = require("path");
const https = require("https");
const { docsRoot } = require("./docs-generator");
const { CaseRecorder, errorShot } = require("./recorder");
const { TeachGuide, isTeach } = require("./teach");

const P = "_mw_wf_lf_ph_ctl00_";
const ATTACH_GRID = P + "ctl00_ctl08_ctl00_ctl03_ctl03gv";
const ATTACH_FORM = P + "ctl01_ctl02_ctl00_";
const ATTACH_SAVE = P + "ctl01_ctl02_ctl00_ctl01_ctl07";
const ATTACH_PANEL = P + "ctl01_ctl02_ctl01_ctl00_";
const ATTACH_SHOW = P + "ctl00_ctl08_ctl00_ctl00_ctl02";
const VIEW = P + "ctl01_ctl08_ctl00_ctl00_ctl07";
const SIGN_LINK = P + "ctl01_ctl08_ctl00_ctl00_ctl05_ifbb_lb";
const VIEWER = P + "ctl01_ctl08_ctl00_ctl00";
const DECLARED = P + "ctl01_ctl02_ctl00_ctl02_ctl08_cn_tx";
const LOCATION_CODE = P + "ctl01_ctl02_ctl00_ctl10_ctl01_cn_ctl00_cn_tx";
const LOCAL_VALUE = P + "ctl01_ctl23_ctl00_ctl00_ctl04_ctl00_ctl05_cn_tx";
const EXPENSES_GRID = P + "ctl01_ctl23_ctl00_ctl00_ctl21_ctl08_ctl00_ctl05_ctl03_ctl03gv";
const DETERMINANTS_TOGGLE = P + "ctl01_ctl08_ctl01_ctl00_ctl00_im";
const DETERMINANT = n => P + "ctl01_ctl08_ctl00_ctl03_ctl0" + n + "_cn_dl";

const STEP_ATTACH = "بيانات المرفقات";
const STEP_SIGN = "التوقيع";
const STEP_HEADER = "المحددات وموقع التسليم والقيمة";
const STEP_ITEMS = "تعديل بيانات الأصناف";
const STEP_TEMP = "صنف السماح المؤقت";
const STEP_OPTIONAL = "النظم الاختيارية";
const STEP_CAR = "كارتة سيارة";
const SUBTYPE = P + "ctl01_ctl02_ctl00_ctl02_ctl04_cn_dl";
const CAR_SUBTYPE = "اقرار سيارات";
const VEHICLE_TARIFF = /^87(02|03|04|05|11)/;
const STEP_FINISH = "إنهاء التوقيع و المراجعة";
const STEP_START = "بدء الإجراءات الجمركية";
const POST_WAIT = 60 * 1000;
const START_WAIT = 210 * 1000;

const DEFAULTS = {
    location: "2005514",
    locationAir: "978",
    locationSearch: "الاسكندرية",
    determinants: ["نعم", "لا", "لا", "لا", "لا", "لا", "لا"],
    labels: [],
    itemType: "43924",
    gpc: "10000624",
    car: { ownerType: "خاص", firstOwner: "نعم", owner: "TEST OWNER", isNew: "نعم", license: "1", fuel: "سولار", brand: "001", year: "2026", capacity: "6000", cylinders: "6", doors: "2" },
};

const vehicleItems = info => (info.items || []).filter(i => VEHICLE_TARIFF.test(String(i.tariff)));

const LOCATIONS = [
    ["2005514", "محطة حاويات الاسكندرية"],
    ["201201", "ساحة صادر منشور 26 الاسكندرية"],
    ["2005519", "منطقة فحص 1 الاسكندرية"],
    ["2005534", "مخازن خارجية الاسكندرية"],
    ["2005535", "ساحات السيارات الاسكندرية"],
    ["200200", "ساحة صادر الاسكندرية"],
    ["3", "مخازن دخان داخلي الاسكندرية"],
];

const AIR_LOCATIONS = [
    ["978", "ساحة كشف اير فرانس"],
    ["324", "منافست لوفتهانزا"],
    ["2005580", "مستودع DHL"],
    ["2001822", "مؤسسة مصر الطيران"],
    ["109", "مستودع فيديكس"],
    ["209", "مستودع البريد السريع"],
    ["32401", "مطار القاهرة شحن جوي CT2"],
];
const locationCode = (settings, info) => info && info.env === "local" && info.transport === "air" ? settings.locationAir : settings.location;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function signerCall(method, body) {
    return new Promise(resolve => {
        const data = body ? JSON.stringify(body) : "";
        const req = https.request({ host: "localhost", port: 5548, path: "/Main/" + method, method: "POST", rejectUnauthorized: false, timeout: 8000, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, res => {
            let raw = "";
            res.on("data", c => raw += c);
            res.on("end", () => { try { resolve(JSON.parse(raw)); } catch { resolve(null); } });
        });
        req.on("error", () => resolve(null));
        req.on("timeout", () => { req.destroy(); resolve(null); });
        req.end(data);
    });
}

async function tokenStatus() {
    const ping = await signerCall("Ping", { clientVersion: "1.0.4" });
    if (!ping)
        return { ok: false, message: "برنامج MTS Digital Signature مش شغال (localhost:5548 مش بيرد)" };

    const list = await signerCall("ListTokenCertificates");
    const certs = list && Array.isArray(list.certifiates) ? list.certifiates : [];
    if (!certs.length)
        return { ok: false, message: "مفيش توكن متركب: حط الـ ePass في الجهاز" };

    return { ok: true, certs: certs.length };
}

class Cycle46 {
    constructor(session, log, emit, ask) {
        this.session = session;
        this.log = log;
        this.emit = emit;
        this.ask = ask;
        this.seen = [];
    }

    get page() { return this.session.ePage; }

    raw(fn, arg) {
        const page = this.page;
        return (page.__raw || page.evaluate.bind(page))(fn, arg);
    }

    lap() {
        const now = Date.now();
        const trace = this.trace || [];
        if (this.lapName && this.lapStart) {
            const slow = trace.slice().sort((a, b) => b.ms - a.ms)[0];
            const seconds = ms => (ms / 1000).toFixed(1) + "ث";
            this.log("46 · ⏱ " + this.lapName + ": " + seconds(now - this.lapStart) + " · " + trace.length + " طلب" + (slow ? " · أبطأ طلب " + seconds(slow.ms) + " (" + slow.what + ")" : ""));
        }
        this.trace = [];
        this.lapStart = now;
    }

    step(acid, name, extra) {
        this.checkCancelled();
        this.lap();
        this.lapName = name;
        this.log("46 · " + acid + " · " + name);
        this.emit({ acid, state: "step", step: name, ...(extra || {}) });
    }

    target(id) {
        return "_" + id.slice(1).replace(/_lb$/, "").replace(/_tx$/, "").replace(/_/g, "$");
    }

    async stable() {
        let good = 0;
        for (let i = 0; i < 600; i++) {
            const ok = await this.raw(() => {
                if (!window.__leaveHook) {
                    window.__leaveHook = true;
                    window.addEventListener("beforeunload", () => { window.__leaving = true; });
                }
                const prm = window.Sys && Sys.WebForms && Sys.WebForms.PageRequestManager && Sys.WebForms.PageRequestManager.getInstance();
                return document.readyState === "complete" && !window.__leaving && !!prm && !prm.get_isInAsyncPostBack() && !!document.querySelector("[name=__VIEWSTATEKEY]");
            }).catch(() => false);
            good = ok ? good + 1 : 0;
            if (good >= 2) return;
            await wait(80);
        }
        throw new Error("صفحة eservices ماخلصتش تحميل في دقيقة");
    }

    async postBack(target, arg, fields) {
        if (this.guide) await this.teachStep(target, arg, fields);
        const began = Date.now();
        const patience = this.patience || POST_WAIT;
        const token = "t" + Date.now() + Math.random().toString(36).slice(2, 8);
        const result = await this.raw(({ target, arg, fields, token, patience }) => new Promise(resolve => {
            window.__pbToken = token;
            if (!window.__leaveHook) {
                window.__leaveHook = true;
                window.addEventListener("beforeunload", () => { window.__leaving = true; });
            }
            for (const [id, value] of Object.entries(fields)) {
                const e = document.getElementById(id);
                if (!e) continue;
                if (e.disabled) e.disabled = false;
                if (e.type === "checkbox") e.checked = !!value;
                else e.value = String(value);
            }
            const prm = window.Sys && Sys.WebForms && Sys.WebForms.PageRequestManager && Sys.WebForms.PageRequestManager.getInstance();
            if (!prm) return resolve({ missing: true });
            const timer = setTimeout(() => resolve({ timeout: true }), patience);
            const done = (sender, args) => {
                prm.remove_endRequest(done);
                clearTimeout(timer);
                const error = args.get_error();
                if (error) args.set_errorHandled(true);
                let text = "";
                try { text = args.get_response().get_responseData() || ""; } catch (e) {}
                resolve({ error: error ? String(error.message || error) : "", redirect: /\|pageRedirect\|/.test(text) });
            };
            prm.add_endRequest(done);
            setTimeout("__doPostBack(" + JSON.stringify(target) + "," + JSON.stringify(arg) + ")", 0);
        }), { target, arg: arg || "", fields: fields || {}, token, patience }).catch(e => {
            if (/Execution context was destroyed|navigat|Target closed|frame was detached/i.test(String(e && e.message)))
                return { navigated: true };
            throw e;
        });

        if (result.missing)
            throw new Error("صفحة eservices مش جاهزة للطلبات");
        if (result.timeout)
            throw new Error("eservices ماردش في " + patience / 1000 + " ثانية على " + target.split("$").slice(-3).join("$"));
        if (result.redirect && !result.navigated) {
            for (let i = 0; i < 400; i++) {
                const same = await this.raw(token => window.__pbToken === token, token).catch(() => false);
                if (!same) break;
                await wait(50);
            }
        }
        await wait(60);
        await this.stable();
        (this.trace = this.trace || []).push({ what: target.split("$").slice(-3).join("$") + (arg ? " " + String(arg).slice(0, 16) : ""), ms: Date.now() - began });
        if (result.error && !/ParserErrorException/.test(result.error))
            this.log("46 · eservices رجّع خطأ على الطلب: " + result.error.slice(0, 160));
        return result;
    }

    async taskId(text) {
        return this.raw(text => {
            const hit = [...document.querySelectorAll("span[id^='_mw_wf_lf_ph_ctl00_ctl00_ctl02_ctl00_ctl'][id$='_lb']")].find(e => e.textContent.trim() === text && e.getClientRects().length);
            return hit ? hit.id : "";
        }, text);
    }

    async task(text, fields) {
        const id = await this.taskId(text);
        if (!id)
            throw new Error("مهمة \"" + text + "\" مش موجودة في الصفحة دلوقتي");
        return this.postBack(this.target(id), "", fields);
    }

    async windows() {
        return this.raw(() => {
            const shown = e => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).display !== "none";
            return [...document.querySelectorAll("div[id$='_wp']")]
                .filter(e => /^_[a-z]+_ww[0-9A-F]+(_ww[0-9A-F]+)*_wp$/.test(e.id) && shown(e) && e.innerText.trim())
                .map(e => ({ id: e.id.replace(/_wp$/, ""), text: e.innerText.replace(/\s+/g, " ").slice(0, 900) }));
        });
    }

    async windowButton(windowId, labels) {
        return this.raw(({ windowId, labels }) => {
            const win = document.getElementById(windowId);
            if (!win) return "";
            const spans = [...win.querySelectorAll("span[id$='_lb']")].filter(e => e.getClientRects().length && e.id.startsWith(windowId + "_wf_"));
            for (const label of labels) {
                const hit = spans.find(e => e.textContent.trim() === label);
                if (hit) return hit.id;
            }
            return "";
        }, { windowId, labels });
    }

    async follow(tag, stopAt) {
        let errors = "";
        const warnings = [];
        let idle = 0;
        let rulesUntil = 0;
        this.seen = [];
        for (let i = 1; i <= 120; i++) {
            const wins = (await this.windows()).filter(w => w.id !== stopAt);
            if (!wins.length) {
                if (++idle >= 2) break;
                await wait(250);
                continue;
            }
            idle = 0;
            const top = wins[wins.length - 1];
            if (/تنفيذ القواعد/.test(top.text) && !/الأخطاء/.test(top.text)) {
                rulesUntil = rulesUntil || Date.now() + 240000;
                if (Date.now() > rulesUntil)
                    throw new Error(tag + ": «تنفيذ القواعد» ماخلصش في 4 دقايق");
                await wait(400);
                i--;
                continue;
            }
            this.seen.push(top.text);
            if (/لا يمكن إتمام العملية/.test(top.text))
                errors = top.text.replace(/^.*?التالية/, "").replace(/إغلاق\s*$/, "").trim();
            if (/هل تريد الأستمرار/.test(top.text))
                warnings.push(top.text.replace(/^.*?التالية؟/, "").replace(/نعم لا\s*$/, "").trim());
            const order = /هل تريد الأستمرار|منأكد|متأكد/.test(top.text) ? ["نعم", "موافق"] : ["موافق", "نعم", "إغلاق"];
            const button = await this.windowButton(top.id, order);
            if (!button) {
                await wait(500);
                continue;
            }
            await this.postBack(this.target(button));
        }
        if (warnings.length)
            this.log("46 · " + tag + " · تنبيهات اتقبلت: " + warnings.join(" / ").slice(0, 400));
        return errors;
    }

    async onAttachments() {
        return this.raw(id => { const e = document.getElementById(id); return !!(e && e.getClientRects().length); }, ATTACH_GRID).catch(() => false);
    }

    async toMain(documentId) {
        await this.stable().catch(() => {});
        if (await this.onAttachments())
            await this.task("عودة").catch(() => {});
        const onMain = !(await this.onAttachments()) && await this.taskId("حفظ").catch(() => "");
        if (!onMain)
            await this.reopen(documentId);
    }

    cancel() {
        this.cancelled = true;
        const page = this.session.ePage;
        if (page && !page.isClosed()) page.close().catch(() => {});
    }

    checkCancelled() {
        if (this.cancelled) throw new Error("اتلغى");
    }

    async reopen(documentId) {
        this.checkCancelled();
        if (this.session.eContext) {
            await this.session.closeWorkers();
            this.session.eReady = false;
        }
        await this.session.openRequestWithRetry(documentId);
        const page = this.page;
        if (!page.__safeEvaluate) {
            const evaluate = page.evaluate.bind(page);
            page.__raw = evaluate;
            page.evaluate = async (fn, arg) => {
                for (let attempt = 1; ; attempt++) {
                    try {
                        return await evaluate(fn, arg);
                    } catch (e) {
                        if (attempt >= 6 || !/Execution context was destroyed|navigation|Target closed/i.test(e.message))
                            throw e;
                        await page.waitForLoadState("domcontentloaded").catch(() => {});
                        await wait(300);
                    }
                }
            };
            page.__safeEvaluate = true;
            page.setDefaultTimeout(20000);
        }
        page.removeAllListeners("dialog");
        page.on("dialog", d => d.accept().catch(() => {}));
        await this.stable();
    }

    async near(label) {
        return this.raw(label => {
            const l = [...document.querySelectorAll("*")].find(e => e.children.length === 0 && e.textContent.trim() === label);
            let p = l;
            for (let k = 0; k < 6 && p; k++) {
                const i = p.querySelector && p.querySelector("input[type=text]");
                if (i) return i.value;
                p = p.parentElement;
            }
            return "";
        }, label);
    }

    async value(id) {
        return this.raw(id => { const e = document.getElementById(id); return e ? String(e.value || "") : ""; }, id);
    }

    async codeEnter(inputId, code) {
        await this.postBack(this.target(inputId), "EnterKeyPressed", { [inputId]: String(code) });
        return this.lookupText(inputId, code);
    }

    async lookupText(inputId, code) {
        return this.raw(({ id, code }) => {
            const root = document.getElementById(id.replace(/_ctl00_cn_tx$/, ""));
            if (!root) return "";
            const texts = [...root.querySelectorAll("input[type=text]")].map(x => x.value)
                .concat([...root.querySelectorAll("span, div, td")].filter(x => x.children.length === 0).map(x => x.textContent))
                .map(t => t.trim()).filter(t => t && t !== code && !/لا توجد بيانات مطابقة/.test(t));
            return texts[0] || "";
        }, { id: inputId, code: String(code) });
    }

    async attachments() {
        if (!(await this.onAttachments()))
            await this.task("صور المرفقات");
        return this.raw(id => [...document.querySelectorAll("#" + id + " tr")].slice(1)
            .map((r, index) => ({ index, text: r.innerText.replace(/\s+/g, " ").trim() }))
            .filter(r => r.text && !/عدد السجلات/.test(r.text)), ATTACH_GRID);
    }

    async waitAttachments(acid, documentId) {
        const end = Date.now() + 20 * 60000;
        const hasImage = file => /✔/.test(file.text);
        let told = false;
        for (let round = 0; ; round++) {
            let files = [];
            try {
                files = await this.attachments();
            } catch (e) {
                if (/اتلغى/.test(e.message)) throw e;
                this.log("46 · المرفقات لسه مش ظاهرة في الطلب: " + e.message);
            }
            const bl = files.find(f => /بوليصة/.test(f.text));
            const invoice = files.find(f => /فاتورة/.test(f.text));
            const listed = !!bl && !!invoice;
            if (listed && hasImage(bl) && hasImage(invoice)) {
                if (round === 0)
                    return files;
                this.log("46 · ملفات المرفقات وصلت (توجد صورة ✔) · بستنى النظام يخلّص تسجيلها وبفتح الطلب من جديد");
                await wait(5000);
                await this.reopen(documentId);
                return this.attachments();
            }
            if (Date.now() > end && listed)
                throw new Error("مرفقات CargoX ظهرت في الطلب بس ملفاتها ماوصلتش في 20 دقيقة (عمود «توجد صورة» فاضي)");
            if (Date.now() > end)
                throw new Error("مرفقات CargoX ماوصلتش للطلب في 20 دقيقة");
            if (round === 0) this.step(acid, "مستني مرفقات CargoX توصل للطلب");
            if (listed && !told) {
                told = true;
                this.log("46 · المرفقات ظهرت في الطلب بس ملفاتها لسه ماوصلتش (عمود «توجد صورة» فاضي) · مستني الملفات");
            }
            await wait(listed ? 10000 : 30000);
            await this.reopen(documentId);
        }
    }

    async openAttachForm() {
        const shown = () => this.raw(id => { const e = document.getElementById(id); return !!(e && e.getClientRects().length && getComputedStyle(e).visibility === "visible"); }, ATTACH_FORM + "ctl01_ctl00_cn_tx");
        if (await shown())
            return;
        this.log("46 · بفتح «عرض بيانات المُرفق»");
        await this.postBack(this.target(ATTACH_SHOW));
        await this.stable();
        if (await shown())
            return;
        this.log("46 · بفتح لوحة المرفق من السهم");
        await this.page.click("#" + ATTACH_PANEL + "ctl04", { timeout: 5000 }).catch(() => {});
        await wait(600);
        await this.stable();
        if (!(await shown()))
            throw new Error("فورم بيانات المرفق مش بيظهر لا بـ «عرض بيانات المُرفق» ولا بالسهم");
    }

    async saveAttachment(file, fields, enterId) {
        await this.postBack(this.target(ATTACH_GRID), "RowClick$" + file.index);
        await this.openAttachForm();
        const first = Object.keys(fields)[0];
        if (await this.value(first) === String(fields[first])) {
            this.log("46 · " + file.text.slice(0, 30) + ": البيانات محفوظة من قبل");
            return;
        }
        const lastSave = ATTACH_FORM + "ctl05_ctl03_cn_tx";
        const before = await this.value(lastSave);
        const saved = async () => this.seen.some(t => /تم التنفيذ/.test(t)) || ((await this.value(lastSave)) || before) !== before;
        if (enterId) {
            await this.postBack(this.target(enterId), "EnterKeyPressed", fields);
            await wait(400);
            await this.stable();
            await this.postBack(this.target(ATTACH_SAVE));
        } else {
            await this.postBack(this.target(ATTACH_SAVE), "", fields);
        }
        let errors = await this.follow("حفظ المرفق");
        if (errors)
            throw new Error(file.text.slice(0, 30) + ": " + errors);
        if (await saved())
            return;
        this.log("46 · " + file.text.slice(0, 30) + ": الحفظ ماأكدش، بملا الحقول وبدوس «حفظ» من الشاشة");
        for (const [id, value] of Object.entries(fields))
            await this.page.fill("#" + id, String(value)).catch(() => {});
        if (enterId) {
            await this.page.press("#" + enterId, "Enter").catch(() => {});
            await wait(1500);
            await this.stable();
        }
        await this.page.click("#" + ATTACH_SAVE, { timeout: 10000 });
        await wait(800);
        errors = await this.follow("حفظ المرفق");
        if (errors)
            throw new Error(file.text.slice(0, 30) + ": " + errors);
        if (await saved()) {
            this.log("46 · " + file.text.slice(0, 30) + ": اتحفظ من زرار الشاشة");
            return;
        }
        throw new Error(file.text.slice(0, 30) + ": الحفظ ماأكدش (مفيش تم التنفيذ بنجاح وتاريخ آخر حفظ ماتغيرش)");
    }

    async attachmentData(acid, info) {
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.attachmentDataOnce(acid, info);
            } catch (e) {
                if (/اتلغى|WATCHDOG|في 20 دقيقة/.test(e.message) || attempt === 3)
                    throw e;
                this.log("46 · بيانات المرفقات ماتحفظتش (" + e.message.slice(0, 120) + ") · بفتح الطلب من جديد وأعيد الحفظ (" + attempt + ")");
                await wait(15000);
                await this.reopen(info.documentId);
            }
        }
    }

    async attachmentDataOnce(acid, info) {
        const files = await this.waitAttachments(acid, info.documentId);
        const bl = (info.transport === "air" ? "AWB" : "BL") + info.acid;
        const blFile = files.find(f => /بوليصة/.test(f.text));
        const invoiceFile = files.find(f => /فاتورة/.test(f.text));
        await this.saveAttachment(blFile, { [ATTACH_FORM + "ctl01_ctl00_cn_tx"]: bl, [ATTACH_FORM + "ctl01_ctl01_cn_ctl00_cn_tx"]: info.invoice.originPort }, ATTACH_FORM + "ctl01_ctl01_cn_ctl00_cn_tx");
        await this.saveAttachment(invoiceFile, { [ATTACH_FORM + "ctl01_ctl00_cn_tx"]: info.invoice.number, [ATTACH_FORM + "ctl02_ctl00_cn_tx"]: String(info.total), [ATTACH_FORM + "ctl02_ctl01_cn_tx"]: String(info.items.length) });
        return { "رقم البوليصة": bl, "ميناء الشحن": info.invoice.originPort, "رقم الفاتورة": info.invoice.number, "إجمالي الفاتورة": info.total, "عدد السطور": info.items.length };
    }

    async signFile(index) {
        const page = this.page;
        const state = { called: false, asked: false, signed: false, failure: "", dialogs: [] };
        const onResponse = async res => {
            if (!/localhost:5548\/Main\//.test(res.url())) return;
            state.called = true;
            if (!/CreateSigX/.test(res.url())) return;
            const body = await res.json().catch(() => null);
            const bad = !body || res.status() !== 200 || (body.errorCode && body.errorCode !== 0) || body.errorMessage;
            if (bad) state.failure = "برنامج التوقيع رفض: " + ((body && body.errorMessage) || res.status());
            else state.signed = true;
        };
        const onRequest = req => {
            if (/localhost:5548\/Main\/CreateSigX/.test(req.url()) && !state.asked) {
                state.asked = true;
                this.log("46 · التوقيع: اتطلب التوقيع (شاشة الـ PIN)");
            }
        };
        const onDialog = d => state.dialogs.push(d.message());
        const traffic = new Map();
        const onEnd = req => { const t = req.timing(); if (state.signed && t.startTime > 0) traffic.set(req.url().split("?")[0], Date.now() - t.startTime); };
        page.on("requestfinished", onEnd);
        page.on("requestfailed", onEnd);
        page.on("response", onResponse);
        page.on("request", onRequest);
        page.on("dialog", onDialog);
        const laps = [];
        let last = Date.now();
        const lap = label => { laps.push(label + " " + ((Date.now() - last) / 1000).toFixed(1) + "ث"); last = Date.now(); };
        try {
            await this.postBack(this.target(ATTACH_GRID), "RowClick$" + index);
            await this.postBack(this.target(VIEW));
            lap("تجهيز الملف");
            const link = page.locator("#" + SIGN_LINK);
            await link.waitFor({ state: "attached", timeout: 20000 });
            const locked = await link.evaluate(e => { for (let p = e; p; p = p.parentElement) if (p.disabled || /aspNetDisabled/.test(p.className || "")) return true; return false; });
            if (locked) {
                const hint = await this.raw(id => {
                    const root = document.getElementById(id);
                    const label = root && [...root.querySelectorAll("span")].find(e => e.children.length === 0 && /لإتاحة توقيع الملف/.test(e.textContent));
                    return label ? label.textContent.trim() : "";
                }, VIEWER);
                if (hint)
                    return { ok: false, message: hint, data: true };
                return { ok: true, message: "متوقّع من قبل" };
            }

            await this.raw(() => { window.__signDoc = true; });
            await link.click({ timeout: 15000 });
            const picker = page.getByText("Select Signing Certificate", { exact: true }).locator("visible=true");
            await picker.waitFor({ timeout: 45000 }).catch(() => {});
            if (!(await picker.count())) {
                const why = state.dialogs.join(" / ");
                return { ok: false, message: (state.called ? "برنامج التوقيع اتنادى بس مفيش شهادة ظهرت (التوكن متركّب؟)" : "الصفحة مانادتش برنامج التوقيع (برنامج MTS شغال؟)") + (why ? " · " + why : "") };
            }
            await page.locator("tr", { hasText: "@" }).locator("visible=true").last().click();
            await wait(100);
            await page.getByText("OK", { exact: true }).locator("visible=true").last().click();
            lap("قراءة التوكن");

            for (let i = 0; i < 1800 && !state.signed && !state.failure; i++) await wait(100);
            lap("الـ PIN");
            if (state.signed) this.log("46 · التوقيع: الـ PIN اتقبل ✓ · بستنى نافذة تحفظ التوقيع");
            if (state.failure)
                return { ok: false, message: state.failure };
            if (!state.signed)
                return { ok: false, message: state.asked ? "الـ PIN مادخلش في 3 دقايق" : "طلب التوقيع ماتبعتش لبرنامج MTS" };

            for (let i = 0; i < 20; i++) {
                const moved = await this.raw(() => !window.__signDoc || !!window.__leaving).catch(() => true);
                if (moved) break;
                await wait(50);
            }
            await this.stable();
            const errors = await this.follow("التوقيع");
            lap("رفع التوقيع");
            const slow = [...traffic.values()].sort((a, b) => b - a)[0] || 0;
            if (slow > 5000)
                this.log("46 · أبطأ طلب وقت رفع التوقيع " + (slow / 1000).toFixed(1) + "ث: " + [...traffic].find(x => x[1] === slow)[0].slice(0, 160));
            if (errors)
                return { ok: false, message: errors };
            return { ok: true, laps: laps.join(" · ") };
        } finally {
            page.off("requestfinished", onEnd);
            page.off("requestfailed", onEnd);
            page.off("response", onResponse);
            page.off("request", onRequest);
            page.off("dialog", onDialog);
        }
    }

    async signing(acid, history, repair) {
        const name = f => f.text.replace(/\s*✔.*$/, "").trim();
        const signed = new Set(history.signed());
        const repaired = new Set();
        let files = await this.attachments();
        let chain = false;
        for (;;) {
            const view = files.map(f => ({ ...f, signed: signed.has(name(f)) }));
            if (view.length && view.every(f => f.signed))
                return;
            let file = chain ? files.find(f => !signed.has(name(f))) : null;
            if (!file) {
                const answer = await this.ask(acid, "sign", { files: view });
                if (answer.done)
                    return;
                file = files.find(f => f.index === Number(answer.index));
                if (!file)
                    continue;
            }
            this.emit({ acid, state: "signing", files: view, index: file.index });
            this.step(acid, "توقيع: " + name(file));
            const result = await this.signFile(file.index).catch(e => ({ ok: false, message: e.message.split("\n")[0] }));
            if (result.data && repair && !repaired.has(name(file))) {
                repaired.add(name(file));
                this.log("46 · التوقيع: " + name(file) + " مقفول (" + result.message + ") · بحفظ بيانات المرفقات تاني");
                const failure = await repair().then(() => "", e => e.message.split("\n")[0]);
                if (!failure) {
                    files = await this.attachments();
                    chain = true;
                    continue;
                }
                result.message += " · " + failure;
            }
            if (result.ok) {
                signed.add(name(file));
                history.sign(name(file));
            }
            chain = result.ok;
            this.log("46 · التوقيع: " + name(file) + (result.ok ? " ✓ " + (result.laps || result.message || "") : " ✗ " + result.message));
            this.emit({ acid, state: "signed", index: file.index, ok: result.ok, message: result.message || "" });
            await this.stable().catch(() => {});
            files = await this.attachments();
        }
    }

    async determinants(settings) {
        const answer = n => settings.determinants[n] === "نعم" ? "نعم" : "لا";
        const set = list => Object.fromEntries(list.map(n => [DETERMINANT(n), answer(n)]));
        await this.raw(id => { const e = document.getElementById(id); if (e) e.click(); }, DETERMINANTS_TOGGLE);
        await this.postBack(this.target(DETERMINANT(1)), "", set([0, 1]));
        await this.postBack(this.target(DETERMINANT(2)), "", set([2]));
        await this.postBack(this.target(DETERMINANT(6)), "", set([3, 4, 5, 6]));
        const read = await this.raw(ids => ids.map(id => {
            const e = document.getElementById(id);
            let label = "";
            for (let p = e, i = 0; p && i < 6 && !label; i++) {
                p = p.parentElement;
                const l = p && [...p.querySelectorAll("span,label,td")].find(x => x.children.length === 0 && x.textContent.trim().length > 2 && !x.contains(e));
                if (l) label = l.textContent.trim();
            }
            return { value: e ? (e.options[e.selectedIndex] || {}).text || "" : "", label };
        }), [0, 1, 2, 3, 4, 5, 6].map(DETERMINANT));
        const wrong = read.map((r, n) => r.value === answer(n) ? 0 : n + 1).filter(Boolean);
        if (wrong.length)
            throw new Error("المحددات دي مااتحفظتش: " + wrong.join("، "));
        return read.map(r => r.label);
    }

    async location(settings, info) {
        const code = locationCode(settings, info);
        const name = await this.codeEnter(LOCATION_CODE, code);
        if (!name)
            throw new Error("كود موقع التسليم " + code + " ماتعرفش");
        return name;
    }

    // The field sits under a different control number on sandbox and local, so it is found by its label.
    async declarant(info) {
        const field = await this.raw(() => {
            const label = [...document.querySelectorAll("span[id^='_mw_wf_lf_ph_ctl00_ctl01_ctl02_ctl00_'][id$='_lb']")].find(e => e.textContent.trim() === "مقدم البيان");
            const input = label && document.getElementById(label.id.replace(/_lb$/, "_cn_ctl00_cn_tx"));
            return input ? { id: input.id, value: input.value.trim() } : null;
        });
        if (!field)
            throw new Error("مش لاقي خانة مقدم البيان في الشاشة");
        if (field.value)
            return field.value;
        const tax = String((info.importer || {}).tax || "").replace(/\D/g, "");
        const name = tax && await this.codeEnter(field.id, tax);
        if (!name)
            throw new Error("الرقم الضريبي " + tax + " ماتعرفش في خانة مقدم البيان");
        this.log("46 · مقدم البيان كان فاضي · حطيت صاحب الشأن: " + tax + " " + name);
        return tax;
    }

    async declaredValue() {
        const data = await this.raw(({ grid, local }) => {
            const number = text => Number(String(text || "").replace(/,/g, "").trim()) || 0;
            const rows = [...document.querySelectorAll("#" + grid + " tr")].map(r => [...r.cells].map(c => c.textContent.trim()));
            return { rows, local: number((document.getElementById(local) || {}).value) };
        }, { grid: EXPENSES_GRID, local: LOCAL_VALUE });
        const number = text => Number(String(text || "").replace(/,/g, "").trim()) || 0;
        const read = data.rows.map(cells => number(cells[cells.length - 1])).reduce((a, b) => a + b, 0);
        const minimum = data.local * 0.17;
        const expenses = Math.max(read, minimum);
        const declared = Math.ceil(data.local + expenses) + 1;
        if (!(declared > 0))
            throw new Error("مش قادر أقرا قيمة الفاتورة المحلية عشان أحسب القيمة المقر عنها");
        return { local: data.local, expenses: Math.round(expenses * 100) / 100, declared };
    }

    async header(settings, info) {
        if (info && vehicleItems(info).length)
            await this.carSubtype();
        const labels = await this.determinants(settings);
        const place = await this.location(settings, info);
        if (info && (info.env === "local" || this.needDeclarant))
            await this.declarant(info);
        const value = await this.declaredValue();
        const errors = await this.saveHeader(value.declared);
        return { labels, place, value, errors };
    }

    async saveHeader(declared) {
        await this.task("حفظ", declared ? { [DECLARED]: String(declared) } : {});
        return this.follow("حفظ");
    }

    async items(info, settings) {
        if (info.env === "local" && !(await this.taskId(STEP_ITEMS)))
            throw new Error("أصناف الفاتورة مش موجودة في الطلب. ارفع المستندات تاني من صفحة «رفع المستندات» وبعدها كمّل الـ 46");
        await this.task(STEP_ITEMS);
        const win = await this.raw(() => {
            const hit = [...document.querySelectorAll("span[id$='_wf_lf_ph_ctl00_ctl02_ctl00_ctl00_ctl03_lb']")].filter(e => e.textContent.trim() === "استرجع" && e.getClientRects().length).pop();
            return hit ? hit.id.replace(/_wf_lf_ph_.*$/, "") : "";
        });
        if (!win)
            throw new Error("نافذة تعديل بيانات الأصناف مافتحتش");
        const F = win + "_wf_lf_ph_ctl00_";
        await this.postBack(this.target(F + "ctl02_ctl00_ctl00_ctl03"));

        const tariffs = [...new Set(info.items.map(i => String(i.tariff)))];
        const done = [];
        for (const tariff of tariffs) {
            const result = await this.classifyItems(win, F, tariff, tariffs, settings);
            if (result) done.push(result);
        }
        if (!done.length)
            throw new Error("مفيش أصناف رجعت في نافذة تعديل الأصناف");
        if ((await this.windows()).some(w => w.id === win))
            await this.postBack(this.target(F + "ctl09_ctl00"));
        await this.follow("قفل نافذة الأصناف");
        return { tariff: done.map(d => d.tariff).join(" / "), type: done[0].type, gpc: done[0].gpc };
    }

    async itemRows(F, tariff, tariffs) {
        const rows = await this.raw(F => [...document.querySelectorAll("#" + F + "ctl08_ctl08gv tr[dgr]")].map(r => ({
            check: (r.querySelector("input[type=checkbox][id*='_RCk']") || {}).id || "",
            cells: [...r.cells].map(c => c.textContent.trim()),
        })).filter(r => r.check), F);
        const own = r => tariffs.find(t => r.cells.includes(t)) || tariffs[0];
        return rows.map(r => ({ check: r.check, mine: own(r) === tariff }));
    }

    async classifyItems(win, F, tariff, tariffs, settings) {
        const rows = await this.itemRows(F, tariff, tariffs);
        if (!rows.some(r => r.mine)) return null;
        for (const row of rows) await this.page.locator("#" + row.check).setChecked(row.mine, { force: true });

        await this.postBack(this.target(F + "ctl05_ctl00_ctl00_ctl00_cn_ctl02_ctl00"));
        const pop = await this.raw(win => {
            const hit = [...document.querySelectorAll("div[id^='" + win + "_ww'][id$='_wp']")].filter(e => e.getClientRects().length && /الإستعلام عن بند/.test(e.innerText)).pop();
            return hit ? hit.id.replace(/_wp$/, "") : "";
        }, win);
        if (!pop)
            throw new Error("نافذة البحث عن بند التعريفة مافتحتش");
        const Q = pop + "_wf_lf_ph_ctl00_";
        await this.page.locator("#" + Q + "ctl02_ctl00_ctl00_ctl00_ck_ck").check({ force: true });
        await this.postBack(this.target(Q + "ctl02_ctl00_ctl00_ctl02"), "", { [Q + "ctl02_ctl00_ctl00_ctl00_cn_tx"]: tariff, [Q + "ctl02_ctl00_ctl00_ctl00_ck_ck"]: true });
        const found = await this.raw(({ id, tariff }) => { const g = document.getElementById(id); return !!(g && g.innerText.includes(tariff)); }, { id: Q + "ctl05_ctl05gv", tariff });
        if (!found)
            throw new Error("بند التعريفة " + tariff + " مش موجود في البحث");
        await this.postBack(this.target(Q + "ctl09_ctl00"));
        const shown = await this.raw(id => [...document.querySelectorAll("[id^='" + id + "'] input[type=text]")].map(i => i.value).join(" ").trim(), F + "ctl05_ctl00_ctl00_ctl00");
        if (!shown)
            throw new Error("بند التعريفة " + tariff + " مااتحطش على الصنف");

        const type = await this.itemType(F, settings.itemType);
        if (!type)
            throw new Error("نوع الصنف للبند " + tariff + ": الكود " + settings.itemType + " مش من أنواعه وقايمة أنواعه فاضية");
        const gpc = await this.codeEnter(F + "ctl05_ctl00_ctl03_ctl00_cn_ctl00_cn_tx", settings.gpc);
        if (!gpc)
            throw new Error("كود GPC " + settings.gpc + " ماتعرفش");

        await this.postBack(this.target(F + "ctl05_ctl00_ctl03_ctl01"));
        const errors = await this.follow("تعديل الأصناف", win);
        const applied = this.seen.some(t => /تم التنفيذ/.test(t));
        if (errors)
            throw new Error(errors);
        if (!applied)
            throw new Error("تعديل الأصناف ماأكدش (مفيش تم التنفيذ بنجاح)");
        return { tariff, type, gpc };
    }

    async grid(scope, header) {
        return this.raw(({ scope, header }) => {
            const inScope = e => scope ? e.id.startsWith(scope + "_") : !e.closest("[id^='_mw_ww']");
            const gv = [...document.querySelectorAll("[id$='gv']")].find(g => inScope(g) && g.textContent.includes(header));
            if (!gv) return null;
            const rows = [...gv.querySelectorAll("tr[dgr]")].map(r => ({
                index: r.getAttribute("dgr"),
                cells: [...r.cells].map(c => c.textContent.replace(/\s+/g, " ").trim()),
                check: (r.querySelector("input[type=checkbox]") || {}).id || "",
            }));
            return { id: gv.id, rows };
        }, { scope, header });
    }

    async gridButton(gridId, label) {
        return this.raw(({ gridId, label }) => {
            const common = id => { let n = 0; while (n < id.length && id[n] === gridId[n]) n++; return n; };
            const spans = [...document.querySelectorAll("span[id$='_lb']")].filter(e => e.textContent.trim() === label);
            spans.sort((a, b) => common(b.id) - common(a.id));
            return spans.length ? spans[0].id : "";
        }, { gridId, label });
    }

    async expand(scope, title) {
        const toggle = await this.raw(({ scope, title }) => {
            const inScope = e => scope ? e.id && e.id.startsWith(scope + "_") || !!e.closest("[id^='" + scope + "_']") : !e.closest("[id^='_mw_ww']");
            const head = [...document.querySelectorAll("span, td, div, label")].find(e => e.children.length === 0 && e.textContent.trim() === title && inScope(e));
            for (let p = head; p; p = p.parentElement) {
                const im = p.querySelector && p.querySelector("[id$='_im']");
                if (im) return im.id;
            }
            return "";
        }, { scope, title });
        if (!toggle)
            return false;
        await this.raw(id => document.getElementById(id).click(), toggle);
        await wait(300);
        await this.stable();
        return true;
    }

    async newestWindow(before) {
        const wins = await this.windows();
        const fresh = wins.filter(w => !(before || []).includes(w.id));
        return fresh.length ? fresh[fresh.length - 1].id : "";
    }

    async openRow(grid, row, label) {
        const before = (await this.windows()).map(w => w.id);
        if (row.check) await this.page.locator("#" + row.check).check({ force: true }).catch(() => {});
        await this.postBack(this.target(grid.id), "RowClick$" + row.index);
        const button = await this.gridButton(grid.id, label || "أفتح");
        if (button) await this.postBack(this.target(button));
        let win = await this.newestWindow(before);
        if (!win) {
            await this.postBack(this.target(grid.id), "RowDoubleClick$" + row.index);
            win = await this.newestWindow(before);
        }
        return win;
    }

    async closeWindow(win) {
        if (!(await this.windows()).some(w => w.id === win)) return;
        const button = await this.windowButton(win, ["إغلاق", "عودة"]);
        if (button) await this.postBack(this.target(button));
        await this.follow("قفل النافذة");
    }

    async optionalSystems(codes) {
        const items = await this.grid("", "مسلسل البند الجمركي");
        if (!items || !items.rows.length)
            throw new Error("مش لاقي جدول بنود الفاتورة في الطلب");
        const added = [];
        const text = id => this.raw(id => { const e = document.getElementById(id); return e ? (e.value || e.textContent || "").trim() : ""; }, id);
        for (const row of items.rows) {
            const win = await this.openRow(items, row);
            if (!win)
                throw new Error("بند الفاتورة " + (row.cells[0] || row.index) + " مااتفتحش");
            const banId = await this.inputNear(win, "قائمة تذييلات الحظر");
            const ban = banId ? await text(banId) : "";
            let field = await this.inputNear(win, "قائمة النظم الإختيارية و الإضافات");
            const visible = field && await this.raw(id => document.getElementById(id).getClientRects().length > 0, field);
            if (!visible) {
                await this.expand(win, "الاضافات والنظم الاختيارية");
                field = await this.inputNear(win, "قائمة النظم الإختيارية و الإضافات");
            }
            if (!field)
                throw new Error("خانة قائمة النظم الإختيارية و الإضافات مش موجودة في بند الفاتورة");
            const base = field.replace(/ctl00_cn_tx$/, "");
            let changed = false;
            for (const code of codes) {
                if (banId && ban && !ban.includes(code))
                    continue;
                if ((await text(base + "ctl01_lb")).includes("ق" + code))
                    continue;
                let before = (await this.windows()).map(w => w.id);
                await this.postBack(this.target(base + "ctl02_ctl00"));
                let pop = await this.newestWindow(before);
                if (!pop)
                    throw new Error("نافذة النظم الاختيارية مافتحتش");
                let list = "";
                const more = await this.windowButton(pop, ["أختر سجلات أضافية"]);
                if (more) {
                    list = pop;
                    before = (await this.windows()).map(w => w.id);
                    await this.postBack(this.target(more));
                    pop = await this.newestWindow(before);
                    if (!pop)
                        throw new Error("نافذة اختيار سجلات النظم الاختيارية مافتحتش");
                }
                const Q = pop + "_wf_lf_ph_ctl00_ctl02_";
                await this.postBack(this.target(Q + "ctl03_ctl00"), "", { [Q + "ctl02_ctl00_ctl00_cn_tx"]: code, [Q + "ctl02_ctl00_ctl00_ck_ck"]: true, [Q + "ctl02_ctl00_ctl01_ck_ck"]: false });
                const found = await this.grid(pop, "رمز السجل");
                const hit = found ? found.rows.find(r => r.cells.includes(code)) : null;
                if (!hit || !hit.check)
                    throw new Error("النظام الاختياري " + code + " مش موجود في القايمة");
                await this.page.locator("#" + hit.check).check({ force: true });
                await this.postBack(this.target(pop + "_wf_lf_ph_ctl00_ctl03_ctl00"));
                if (list && (await this.windows()).some(w => w.id === list)) {
                    const ok = await this.windowButton(list, ["موافق"]);
                    if (ok) await this.postBack(this.target(ok));
                }
                await this.follow(STEP_OPTIONAL, win);
                if (!(await text(base + "ctl01_lb")))
                    throw new Error("النظام الاختياري " + code + " مااتحطش على بند الفاتورة");
                added.push(code);
                changed = true;
            }
            if (!changed) {
                await this.closeWindow(win);
                continue;
            }
            const save = await this.windowButton(win, ["حفظ"]);
            if (!save)
                throw new Error("زرار حفظ بند الفاتورة مش موجود");
            await this.postBack(this.target(save));
            const errors = await this.follow("حفظ بند الفاتورة");
            if (errors)
                throw new Error(errors);
            await this.closeWindow(win);
        }
        if (added.length) {
            await this.task("حفظ");
            const errors = await this.follow("حفظ الطلب");
            if (errors)
                throw new Error(errors);
        }
        return added;
    }

    async isTempAdmission() {
        return this.raw(() => [...document.querySelectorAll("input[type=text], select, span, td, div")].some(e => {
            if (e.closest("[id^='_mw_ww']")) return false;
            let text = "";
            if (e.tagName === "SELECT") text = (e.selectedOptions[0] || {}).text || "";
            else if (e.tagName === "INPUT") text = e.value;
            else if (!e.children.length) text = e.textContent;
            return /برسم السماح المؤقت/.test(text);
        })).catch(() => false);
    }

    async inputNear(scope, label) {
        return this.raw(({ scope, label }) => {
            const leaf = [...document.querySelectorAll("[id^='" + scope + "_'] *")].find(e => e.children.length === 0 && e.textContent.trim() === label);
            for (let p = leaf, k = 0; p && k < 6; p = p.parentElement, k++) {
                const input = p.querySelector && p.querySelector("input[type=text]");
                if (input) return input.id;
            }
            return "";
        }, { scope, label });
    }

    async tempProducts(settings) {
        const items = await this.grid("", "رقم الصنف لدي");
        if (!items || !items.rows.length)
            throw new Error("مش لاقي جدول بيانات الأصناف في الطلب");
        const wanted = settings.tempProducts || [];
        const used = [];
        let changed = false;
        for (const [n, row] of items.rows.entries()) {
            const win = await this.openRow(items, row);
            if (!win)
                throw new Error("الصنف " + (row.cells[1] || row.index) + " مااتفتحش");
            const number = await this.inputNear(win, "رقم صنف السماح المؤقت");
            if (!number)
                throw new Error("خانة رقم صنف السماح المؤقت مش موجودة في نافذة الصنف");
            const already = await this.value(number);
            if (already) {
                used.push(already);
                await this.closeWindow(win);
                continue;
            }
            const originId = await this.inputNear(win, "دولة المنشأ");
            const origin = originId ? await this.value(originId) : "";
            const icon = await this.raw(({ win, number }) => {
                const inputs = [...document.querySelectorAll("[id^='" + win + "_'] input[type=text]")];
                const next = inputs.slice(inputs.findIndex(e => e.id === number) + 1).find(e => /_cn_ctl00_cn_tx$/.test(e.id));
                return next ? next.id.replace(/_ctl00_cn_tx$/, "_ctl02_ctl00") : "";
            }, { win, number });
            if (!icon)
                throw new Error("زرار البحث عن صنف السماح المؤقت مش موجود");
            const before = (await this.windows()).map(w => w.id);
            await this.postBack(this.target(icon));
            const pop = await this.newestWindow(before);
            if (!pop)
                throw new Error("نافذة البحث عن صنف السماح المؤقت مافتحتش");
            const Q = pop + "_wf_lf_ph_ctl00_";
            const nameCheck = Q + "ctl02_ctl02_ctl00_ctl01_ck_ck";
            await this.page.locator("#" + nameCheck).uncheck({ force: true }).catch(() => {});
            await wait(300);
            await this.stable();
            await this.postBack(this.target(Q + "ctl02_ctl03_ctl00"), "", { [nameCheck]: false });
            const found = await this.grid(pop, "رقم المنتج");
            const free = found ? found.rows.filter(r => r.cells[0] && !used.includes(r.cells[0])) : [];
            if (!free.length)
                throw new Error("المستورد ده مالوش أصناف سماح مؤقت مسجلة (البحث رجع فاضي)");
            const pick = free.find(r => r.cells[0] === String(wanted[n] || "")) || free[0];
            await this.postBack(this.target(found.id), "RowClick$" + pick.index);
            await this.postBack(this.target(Q + "ctl03_ctl00"));
            await this.follow(STEP_TEMP, win);
            const chosen = await this.value(number);
            if (!chosen)
                throw new Error("صنف السماح المؤقت " + pick.cells[0] + " مااتحطش على الصنف");
            if (originId && origin && (await this.value(originId)) !== origin)
                await this.codeEnter(originId, origin);
            const save = await this.windowButton(win, ["حفظ"]);
            if (!save)
                throw new Error("زرار حفظ الصنف مش موجود");
            await this.postBack(this.target(save));
            const errors = await this.follow("حفظ الصنف");
            if (errors)
                throw new Error(errors);
            await this.closeWindow(win);
            used.push(chosen);
            changed = true;
        }
        if (changed) {
            await this.task("حفظ");
            const errors = await this.follow("حفظ الطلب");
            if (errors)
                throw new Error(errors);
        }
        return { changed, values: { "أصناف السماح المؤقت": used.join(" / ") } };
    }

    async specsDeclaration() {
        const find = () => this.raw(() => {
            const label = [...document.querySelectorAll("span,div,td,label")].find(e => e.children.length === 0 && /الالتزام بالمواصفات القياسية/.test(e.textContent) && !e.closest("[id^='_mw_ww']"));
            for (let p = label, k = 0; p && k < 4; p = p.parentElement, k++) {
                for (let prev = p.previousElementSibling; prev; prev = prev.previousElementSibling) {
                    const box = prev.querySelector("input[type=checkbox]");
                    if (box) return { id: box.id, name: box.name, checked: box.checked, shown: box.getClientRects().length > 0 };
                }
            }
            return null;
        });
        let box = await find();
        if (!box || !box.shown) {
            await this.raw(() => {
                const tab = [...document.querySelectorAll("div,span,a,td")].find(e => e.children.length === 0 && e.getClientRects().length && e.textContent.trim() === "اقرار/طلبات المتعامل");
                if (tab) tab.click();
            });
            await wait(800);
            await this.stable();
            box = await find();
        }
        if (!box)
            throw new Error("علامة «الإقرار بالالتزام بالمواصفات القياسية» مش موجودة في تبويب «اقرار/طلبات المتعامل»");
        if (box.checked)
            return box.name;
        await this.task("حفظ", { [box.id]: true });
        const errors = await this.follow("حفظ الطلب");
        if (errors)
            throw new Error(errors);
        return box.name;
    }

    async itemDeterminants() {
        const items = await this.grid("", "مسلسل البند الجمركي");
        if (!items || !items.rows.length)
            throw new Error("مش لاقي جدول بنود الفاتورة في الطلب");
        const filled = [];
        for (const row of items.rows) {
            const win = await this.openRow(items, row);
            if (!win)
                throw new Error("الصنف " + (row.cells[1] || row.index) + " مااتفتحش");
            const section = "المواصفات النمطية / متغييرات التذييل";
            let vars = await this.grid(win, "القيمة المدرجة");
            if (!vars || !vars.rows.length) {
                await this.expand(win, section);
                vars = await this.grid(win, "القيمة المدرجة");
            }
            for (let round = 0; vars && round < 10; round++) {
                const empty = vars.rows.find(r => !r.cells[r.cells.length - 1]);
                if (!empty) break;
                const name = empty.cells.filter(Boolean).pop() || "محدد";
                const pop = await this.openRow(vars, empty);
                if (!pop)
                    throw new Error("المحدد «" + name + "» مااتفتحش");
                const code = await this.raw(pop => {
                    const box = [...document.querySelectorAll("input[type=text][id$='_cn_ctl00_cn_tx']")].find(e => e.id.startsWith(pop + "_wf_") && !e.disabled && !e.readOnly);
                    return box ? box.id : "";
                }, pop);
                if (!code)
                    throw new Error("مش لاقي خانة القيمة في المحدد «" + name + "»");
                const value = await this.codeEnter(code, "0");
                if (!value)
                    throw new Error("المحدد «" + name + "»: القيمة 0 (خلاف ما ذكر) مش موجودة في قايمته");
                const save = await this.windowButton(pop, ["حفظ"]);
                if (save) await this.postBack(this.target(save));
                const errors = await this.follow("حفظ المحدد", win);
                if (errors)
                    throw new Error("المحدد «" + name + "»: " + errors);
                filled.push(name + " = " + value);
                vars = await this.grid(win, "القيمة المدرجة");
            }
            const save = await this.windowButton(win, ["حفظ"]);
            if (save) await this.postBack(this.target(save));
            const errors = await this.follow("حفظ الصنف", win);
            if (errors)
                throw new Error("حفظ الصنف: " + errors);
            await this.closeWindow(win);
        }
        return filled;
    }

    async carSubtype() {
        const now = await this.raw(id => { const e = document.getElementById(id); return e ? (e.options[e.selectedIndex] || {}).text || "" : null; }, SUBTYPE);
        if (now === null)
            throw new Error("خانة «النوع الفرعي» مش موجودة في الطلب");
        if (now.trim() === CAR_SUBTYPE) return;
        const value = await this.raw(({ id, text }) => { const o = [...document.getElementById(id).options].find(x => x.text.trim() === text); return o ? o.value : ""; }, { id: SUBTYPE, text: CAR_SUBTYPE });
        if (!value)
            throw new Error("«" + CAR_SUBTYPE + "» مش موجود في قايمة النوع الفرعي");
        await this.postBack(this.target(SUBTYPE), "", { [SUBTYPE]: value });
    }

    async optionValue(id, text) {
        return this.raw(({ id, text }) => {
            const e = document.getElementById(id);
            if (!e) return "";
            const o = [...e.options].find(x => x.text.trim() === text);
            return o ? o.value : "";
        }, { id, text });
    }

    async carCards(info, settings) {
        const car = { ...DEFAULTS.car, ...(settings.car || {}) };
        const cars = vehicleItems(info);
        let cards = await this.grid("", "رقم الشاسيه");
        if (!cards) {
            await this.expand("", "كارتة سيارة");
            cards = await this.grid("", "رقم الشاسيه");
        }
        if (!cards)
            throw new Error("قسم «كارتة سيارة» مش ظاهر: النوع الفرعي لازم يبقى «" + CAR_SUBTYPE + "» ويتحفظ الأول");
        const done = [];
        for (let n = cards.rows.length; n < cars.length; n++) {
            const tariff = String(cars[n].tariff);
            const before = (await this.windows()).map(w => w.id);
            const add = await this.gridButton(cards.id, "أضف");
            if (!add)
                throw new Error("زرار «أضف» في كارتة سيارة مش موجود");
            await this.postBack(this.target(add));
            const win = await this.newestWindow(before);
            if (!win)
                throw new Error("بطاقة السيارة مااتفتحتش");
            const F = win + "_wf_lf_ph_ctl00_ctl01_";
            const H = F + "ctl02_ctl01_";
            const V = F + "ctl05_ctl01_";
            const lookups = [["بند التعريفة", H + "ctl03_cn_ctl00_cn_tx", tariff], ["صفة الترخيص", V + "ctl02_cn_ctl00_cn_tx", car.license], ["الماركة", V + "ctl06_cn_ctl00_cn_tx", car.brand]];
            for (const [label, id, code] of lookups)
                if (!(await this.codeEnter(id, code)))
                    throw new Error("كارتة سيارة: كود " + label + " " + code + " ماتعرفش");
            const chassis = ("NF" + Date.now().toString(36) + Math.random().toString(36).slice(2)).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 17);
            const engine = "EN" + Date.now().toString().slice(-8);
            const fields = {
                [H + "ctl02_cn_tx"]: car.owner,
                [V + "ctl00_cn_tx"]: chassis,
                [V + "ctl04_cn_tx"]: engine,
                [V + "ctl07_cn_tx"]: car.year,
                [V + "ctl08_cn_tx"]: car.capacity,
                [V + "ctl09_cn_tx"]: car.cylinders,
                [V + "ctl10_cn_tx"]: car.doors,
            };
            for (const [id, text] of [[H + "ctl00_cn_dl", car.ownerType], [H + "ctl01_cn_dl", car.firstOwner], [V + "ctl01_cn_dl", car.isNew], [V + "ctl03_cn_dl", car.fuel]]) {
                const value = await this.optionValue(id, text);
                if (!value)
                    throw new Error("كارتة سيارة: «" + text + "» مش موجود في القايمة");
                fields[id] = value;
            }
            const save = await this.windowButton(win, ["حفظ"]);
            if (!save)
                throw new Error("زرار حفظ بطاقة السيارة مش موجود");
            await this.postBack(this.target(save), "", fields);
            const errors = await this.follow("حفظ كارتة سيارة", win);
            if (errors)
                throw new Error("كارتة سيارة: " + errors);
            await this.closeWindow(win);
            cards = await this.grid("", "رقم الشاسيه");
            if (!cards || !cards.rows.some(r => r.cells.includes(chassis)))
                throw new Error("كارتة سيارة اتحفظت بس مش ظاهرة في الجدول (الشاسيه " + chassis + ")");
            done.push(chassis);
        }
        return { "عدد الكارتات": String((cards ? cards.rows.length : 0)), "شاسيه": done.join(" / ") || "موجودة من قبل" };
    }

    async itemType(F, preferred) {
        const input = F + "ctl05_ctl00_ctl01_ctl01_cn_ctl00_cn_tx";
        const name = await this.codeEnter(input, preferred);
        if (name) return name;
        const before = (await this.windows()).map(w => w.id);
        await this.postBack(this.target(F + "ctl05_ctl00_ctl01_ctl01_cn_ctl02_ctl00"));
        const pop = await this.newestWindow(before);
        if (!pop) return "";
        const list = await this.grid(pop, "");
        const row = list && (list.rows.find(r => r.cells.includes("معتمد")) || list.rows[0]);
        if (!row) {
            await this.closeWindow(pop);
            return "";
        }
        await this.postBack(this.target(list.id), "RowDoubleClick$" + row.index);
        if ((await this.windows()).some(w => w.id === pop)) {
            const ok = await this.windowButton(pop, ["موافق"]);
            if (ok) await this.postBack(this.target(ok));
        }
        const code = await this.value(input);
        this.log("46 · نوع الصنف " + preferred + " مش من أنواع البند، اخترت من قايمته: " + code + " " + row.cells.filter(Boolean).slice(0, 2).join(" ").slice(0, 60));
        return this.lookupText(input, code);
    }

    async read46() {
        const title = await this.raw(() => (document.body.innerText.match(/طلب افراج عن شحنة وارد[^\n]*/) || [""])[0]);
        const number = (title.match(/\d{4}-\d+-\d+-\d+/) || [""])[0];
        return { number, title, date: await this.near("تاريخ 46"), status: await this.near("الحالة"), submitted: await this.near("تاريخ التقديم") };
    }

    fixesFor(errors) {
        const rules = [
            [/محددات الاقرار|محددات الإقرار/, "header", "المحددات"],
            [/القيمة المقر عنها/, "header", "القيمة المقر عنها"],
            [/موقع تسليم/, "header", "موقع التسليم"],
            [/مقدم البيان/, "header", "مقدم البيان"],
            [/نوع الصنف|التصنيف العالمي|GPC/, "items", "نوع الصنف والـ GPC"],
            [/رقم المستند|بيانات المرفق/, "attachments", "بيانات المرفقات"],
            [/كارتة السيارة|كارتة سيارة/, "car", STEP_CAR],
            [/تذييلات حظرت|حظرت الاقرار|حظرت الإقرار/, "optional", STEP_OPTIONAL],
        ];
        const banned = ((errors.match(/حظرت[^()]*\(([^)]*)\)/) || ["", ""])[1].match(/\d{3,5}/g)) || [];
        return rules.filter(r => r[0].test(errors)).map(r => ({ key: r[1], title: r[2], codes: r[1] === "optional" ? banned : [] }));
    }

    async applyFixes(acid, fixes, info, settings) {
        const keys = fixes.map(x => x.key);
        if (keys.includes("attachments")) {
            await this.toMain(info.documentId);
            await this.attachmentData(acid, info);
        }
        if (keys.includes("header")) {
            if (fixes.some(x => x.title === "مقدم البيان")) this.needDeclarant = true;
            await this.toMain(info.documentId);
            const result = await this.header(settings, info);
            if (result.errors) return result.errors;
        }
        if (keys.includes("items")) {
            await this.toMain(info.documentId);
            await this.items(info, settings);
        }
        if (keys.includes("optional")) {
            const codes = [...new Set(fixes.flatMap(x => x.codes || []).concat(settings.optionalSystems || []))];
            if (!codes.length)
                return "eservices قال فيه تذييل حظر بس رقم التذييل مش مكتوب في الرسالة";
            await this.toMain(info.documentId);
            const added = await this.optionalSystems(codes);
            if (!added.length)
                return "تذييل الحظر " + codes.join("، ") + ": النظام الاختياري متضاف من قبل ولسه الحظر موجود";
        }
        if (keys.includes("car")) {
            await this.toMain(info.documentId);
            if (!vehicleItems(info).length)
                return "eservices طالب كارتة سيارة بس البنود مفيهاش بند سيارات (8702/8703/8704/8705/8711)";
            const result = await this.header(settings, info);
            if (result.errors) return result.errors;
            await this.toMain(info.documentId);
            await this.carCards(info, settings);
        }
        return "";
    }

    async withRepair(acid, label, info, settings, action) {
        let errors = await action();
        for (let attempt = 1; errors && attempt <= 3; attempt++) {
            const fixes = this.fixesFor(errors);
            if (!fixes.length)
                throw new Error(errors);
            this.step(acid, label + ": eservices قال \"" + errors.slice(0, 120) + "\" ← بصلّح " + [...new Set(fixes.map(x => x.title))].join(" و ") + " وأعيد");
            errors = await this.applyFixes(acid, fixes, info, settings) || await action();
        }
        if (errors)
            throw new Error(errors);
    }

    async finishReview(info) {
        await this.toMain(info.documentId);
        if (!(await this.taskId(STEP_FINISH)))
            return "";
        await this.task(STEP_FINISH);
        return this.follow(STEP_FINISH);
    }

    async startProcedures(info) {
        const review = await this.finishReview(info);
        if (review)
            return review;
        await this.toMain(info.documentId);
        this.patience = START_WAIT;
        try { await this.task(STEP_START); }
        catch (e) {
            if (!/eservices ماردش/.test(e.message)) throw e;
            this.log("46 · " + e.message + " · بشوف الرقم طلع ولا لأ");
            return "";
        }
        finally { this.patience = POST_WAIT; }
        return this.follow(STEP_START);
    }

    async retryStale(info, work) {
        const stale = /برجاء إنهاء التوقيع و المراجعة|تم تغيير حالة/;
        let errors = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
            errors = await work();
            if (!stale.test(errors) || attempt === 3)
                return errors;
            this.log("46 · الطلب اتغيّر من ناحية النظام (" + errors.slice(0, 90) + ") · بفتحه من جديد وأعيد الخطوة (" + attempt + ")");
            await wait(5000);
            await this.reopen(info.documentId);
        }
        return errors;
    }

    async startWithRetry(info) {
        return this.retryStale(info, () => this.startProcedures(info));
    }

    history(dir) {
        const file = path.join(dir, "c46-progress.json");
        let data = { steps: {}, signed: [] };
        try { data = { steps: {}, signed: [], ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch {}
        const save = () => fs.writeFileSync(file, JSON.stringify(data, null, 1));
        return {
            has: name => !!data.steps[name],
            get: name => data.steps[name],
            mark: (name, values) => { data.steps[name] = { at: new Date().toISOString(), values: values || {} }; save(); },
            signed: () => data.signed,
            sign: name => { if (!data.signed.includes(name)) data.signed.push(name); save(); },
            forget: names => { for (const name of names) delete data.steps[name]; if (names.includes(STEP_SIGN)) data.signed = []; save(); },
        };
    }

    async guard(acid, label, seconds, documentId, work) {
        for (let attempt = 1; attempt <= 2; attempt++) {
            let timer;
            const limit = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error("WATCHDOG")), seconds * 1000); });
            try {
                const job = work();
                job.catch(() => {});
                return await Promise.race([job, limit]);
            } catch (e) {
                if (e.message !== "WATCHDOG")
                    throw e;
                if (attempt === 2)
                    throw new Error("الخطوة دي عدّت " + seconds + " ثانية مرتين");
                this.step(acid, label + ": عدّت " + seconds + " ثانية، بفتح الطلب من جديد وأعيدها");
                await this.page.close().catch(() => {});
                await this.reopen(documentId);
            } finally {
                clearTimeout(timer);
            }
        }
    }

    async run(acid, settings) {
        this.cancelled = false;
        this.needDeclarant = false;
        const dir = path.join(docsRoot, acid);
        const info = JSON.parse(fs.readFileSync(path.join(dir, "data.json"), "utf8"));
        if (!info.documentId)
            throw new Error("الـ DocumentID بتاع " + acid + " مش متسجل");

        const history = this.history(dir);
        const rec = new CaseRecorder("46-" + acid);
        this.guide = isTeach() ? new TeachGuide("الـ 46 - " + acid, "46") : null;
        this.teachKey = "";
        const shot = (title, fields) => rec.step(this.page, title, { fields });
        const started = Date.now();
        const skip = name => {
            if (!history.has(name)) return false;
            this.step(acid, name + " ✓ (متعمل من قبل " + history.get(name).at.slice(0, 16).replace("T", " ") + ")");
            return true;
        };
        let current = "فتح الطلب";
        try {
            this.step(acid, current);
            await this.reopen(info.documentId);
            let state = await this.read46();
            await shot(current, { ACID: acid, DocumentID: info.documentId });
            if (state.number) {
                this.log("46 · " + acid + " · الـ 46 طالع من قبل: " + state.number);
                return this.finish(dir, state, rec);
            }

            current = STEP_ATTACH;
            if (!skip(current)) {
                this.step(acid, current);
                let sent = "";
                try { sent = String(((JSON.parse(fs.readFileSync(path.join(dir, "cargox-progress.json"), "utf8")).steps || {})["رفع المرفقات"] || {}).values?.files || ""); } catch {}
                if (sent && !/BLC_/.test(sent))
                    throw new Error("البوليصة ماتبعتتش على CargoX مع الـ ACID ده (اللي اتبعت: " + sent + ")، فالـ 46 مش هيلاقيها. ابعت مستندات الـ ACID ده تاني من «رفع المستندات (CargoX)» وبعدين اعمل الـ 46");
                await this.waitAttachments(acid, info.documentId);
                const values = await this.guard(acid, current, 120, info.documentId, () => this.attachmentData(acid, info));
                history.mark(current, values);
                await shot(current, values);
            }

            const doHeader = async () => {
                current = STEP_HEADER;
                this.step(acid, current);
                const result = await this.guard(acid, current, 120, info.documentId, async () => {
                    await this.toMain(info.documentId);
                    let out = await this.header(settings, info);
                    for (let attempt = 1; out.errors && attempt <= 2; attempt++) {
                        this.step(acid, current + ": eservices قال \"" + out.errors.slice(0, 120) + "\" ← بعيد الخطوة");
                        await this.toMain(info.documentId);
                        out = await this.header(settings, info);
                    }
                    if (out.errors)
                        throw new Error(out.errors);
                    return out;
                });
                const values = { "موقع التسليم": locationCode(settings, info) + " " + result.place, "المحددات": settings.determinants.join("/"), "القيمة المحلية": result.value.local, "المصاريف": result.value.expenses, "القيمة المقر عنها": result.value.declared };
                history.mark(current, values);
                await shot(current, values);
                this.emit({ acid, state: "labels", labels: result.labels });
            };

            current = STEP_TEMP;
            if (!history.has(current)) {
                await this.toMain(info.documentId);
                if (await this.isTempAdmission()) {
                    if (!history.has(STEP_HEADER)) {
                        await doHeader();
                        current = STEP_TEMP;
                    }
                    if (!history.has(STEP_ITEMS)) {
                        this.step(acid, STEP_ITEMS + ": نوع الصنف لازم يتملي قبل صنف السماح المؤقت");
                        await this.guard(acid, STEP_ITEMS, 120, info.documentId, async () => {
                            await this.toMain(info.documentId);
                            return this.items(info, settings);
                        });
                    }
                    this.step(acid, current);
                    const result = await this.guard(acid, current, 240, info.documentId, async () => {
                        await this.toMain(info.documentId);
                        return this.tempProducts(settings);
                    });
                    if (result.changed)
                        history.forget([STEP_SIGN, STEP_ITEMS]);
                    history.mark(current, result.values);
                    await shot(current, result.values);
                }
            }

            current = STEP_SIGN;
            if (!skip(current)) {
                this.step(acid, current);
                await this.signing(acid, history, () => this.attachmentData(acid, info));
                history.mark(current, { "الملفات": history.signed().join(" / ") });
                await shot(current);
            }
            if (settings.mode === "sign") {
                this.log("46 · " + acid + " · ✓ التوقيع خلص، ووقفت هنا (اختيار «توقيع بس»)");
                if (this.guide) { this.guide.finish("التوقيع خلص"); this.guide = null; }
                return { status: "signed", signedOnly: true, number: "", at: new Date().toISOString() };
            }

            if (!skip(STEP_HEADER))
                await doHeader();

            current = STEP_ITEMS;
            if (!skip(current)) {
                this.step(acid, current);
                const item = await this.guard(acid, current, 120, info.documentId, async () => {
                    await this.toMain(info.documentId);
                    return this.items(info, settings);
                });
                const values = { "بند التعريفة": item.tariff, "نوع الصنف": item.type.slice(0, 60), "GPC": item.gpc.slice(0, 60) };
                history.mark(current, values);
                await shot(current, values);
            }

            current = STEP_CAR;
            if (vehicleItems(info).length && !skip(current)) {
                this.step(acid, current);
                const values = await this.guard(acid, current, 180, info.documentId, async () => {
                    await this.toMain(info.documentId);
                    return this.carCards(info, settings);
                });
                history.mark(current, values);
                await shot(current, values);
            }

            current = STEP_FINISH;
            this.step(acid, current);
            await this.guard(acid, current, 120, info.documentId, () => this.withRepair(acid, current, info, settings, () => this.retryStale(info, () => this.finishReview(info))));
            history.mark(current);
            await shot(current);

            current = STEP_START;
            this.step(acid, current);
            const start = () => this.guard(acid, STEP_START, 240, info.documentId, () => this.withRepair(acid, STEP_START, info, settings, () => this.startWithRetry(info)));
            try {
                await start();
            } catch (e) {
                if (!/لم يتم التوقيع|بعد التوقيع علي/.test(e.message))
                    throw e;
                current = STEP_SIGN;
                this.step(acid, current + ": eservices طالب توقيع المرفقات من جديد");
                history.forget([STEP_SIGN, STEP_ITEMS]);
                current = STEP_ITEMS;
                this.step(acid, current + ": برجّع الطلب لحالة تسمح بالتوقيع");
                const item = await this.guard(acid, current, 120, info.documentId, async () => {
                    await this.toMain(info.documentId);
                    return this.items(info, settings);
                });
                history.mark(current, { "بند التعريفة": item.tariff, "نوع الصنف": item.type.slice(0, 60), "GPC": item.gpc.slice(0, 60) });
                current = STEP_SIGN;
                this.step(acid, current);
                await this.toMain(info.documentId);
                await this.signing(acid, history, () => this.attachmentData(acid, info));
                history.mark(current, { "الملفات": history.signed().join(" / ") });
                current = STEP_START;
                this.step(acid, current);
                await start();
            }

            current = "قراءة الـ 46";
            this.step(acid, current);
            state = await this.read46().catch(() => ({ number: "" }));
            for (let attempt = 1; attempt <= 6 && !state.number; attempt++) {
                if (attempt > 1)
                    await wait(3000);
                await this.reopen(info.documentId);
                state = await this.read46();
            }
            await shot(current, { "46": state.number, "الحالة": state.status });
            if (!state.number)
                throw new Error("الإجراءات بدأت بس الـ 46 لسه مطلعش (الحالة: " + (state.status || "?") + ")");
            this.lap();
            this.lapName = "";
            this.log("46 · " + acid + " · خلص في " + Math.round((Date.now() - started) / 1000) + " ثانية");
            return this.finish(dir, state, rec);
        } catch (e) {
            await rec.error(this.page, e, current);
            await errorShot(this.page, e, "46-" + acid).catch(() => {});
            if (this.guide) {
                await this.guide.fail(this.page, current + ": " + e.message.split("\n")[0]).catch(() => {});
                e.guide = this.guide.url;
                this.guide = null;
            }
            await this.page.content().then(html => fs.writeFileSync(path.join(dir, "46-error.html"), html)).catch(() => {});
            const shot = path.join(dir, "46-error.png");
            await this.page.screenshot({ path: shot, timeout: 15000 }).then(() => { e.shot = shot; }).catch(() => {});
            e.message = current + ": " + e.message.split("\n")[0];
            throw e;
        }
    }

    async teachStep(target, arg, fields) {
        const list = Object.entries(fields || {});
        const key = target + "|" + (arg || "") + "|" + JSON.stringify(list);
        if (this.teachKey === key) return;
        this.teachKey = key;
        const marks = list.map(([id, value]) => ({ id, value: value === true ? "on" : value === false ? "" : value, kind: "fill" }));
        if (!list.some(([id]) => this.target(id) === target)) marks.push({ id: target, arg: arg || "", kind: "click" });
        await this.guide.step(this.page, { title: this.lapName || "خطوة", marks }).catch(() => {});
    }

    finish(dir, state, rec) {
        const result = { status: "issued", number: state.number, date: state.date, customsStatus: state.status, submitted: state.submitted, at: new Date().toISOString(), case: rec.enabled ? rec.dir : "" };
        fs.writeFileSync(path.join(dir, "c46.json"), JSON.stringify(result, null, 1));
        if (this.guide) {
            this.guide.finish("الـ 46 طلع: " + state.number);
            result.guide = this.guide.url;
            this.guide = null;
        }
        return result;
    }
}

module.exports = { Cycle46, DEFAULTS, LOCATIONS, AIR_LOCATIONS, tokenStatus };
