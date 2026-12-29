const { PROFILES, NEW_UCR_URL, UcrError } = require("./ucr-flow");
const STEPS = require("./ucr-steps.json");
const fs = require("fs");
const path = require("path");
const { AcidSession, chromium, browserPath, blockHeavy, networkArgs, profileDir } = require("./acid-core");
const { TeachGuide, isTeach } = require("./teach");

const UCR_WORKERS = 3;
const FROM_PARTY_MOBILE = "_mw$wf$lf$ph$ctl00$ctl01$ctl02$ctl00$ctl00$ctl03$cn$tx";
const UCR_PATTERN = /\b(\d{9}[14]\d{4}2\d{4})\b/g;

let lastStamp = 0;
function nextStamp() {
    lastStamp = Math.max(lastStamp + 1, Date.now() % 100000000);
    return String(lastStamp).padStart(8, "0");
}

function ucrVars(opts) {
    const base = PROFILES[opts.transport === "air" ? "air" : "sea"];
    const c = opts.codes || {};
    const p = { ...base, customs: c.customs || base.customs, loading: c.loading || base.loading, arrival: c.arrival || base.arrival, storage: c.storage || base.storage, agent: c.agent || base.agent };
    const stamp = nextStamp();
    const items = ucrItems(opts);
    const sum = items.reduce((a, i) => a + i.value, 0);
    return {
        exporter: opts.exporter,
        regime: "698",
        submission: "1",
        declared: String(sum * 1000),
        mode: p.mode,
        customs: p.customs,
        loading: p.loading,
        arrival: p.arrival,
        agent: p.agent || "",
        storage: p.storage,
        invoiceNumber: "INV-" + stamp,
        importerName: opts.importerName || "TEST IMPORTER GMBH",
        importerCountry: opts.importerCountry || "DE",
        invoiceTotal: String(sum),
        itemCount: String(items.length),
        stamp,
        itemDesc: "MECHANICAL SEALS",
        origin: "EG",
    };
}

function ucrItems(opts) {
    const list = opts.items && opts.items.length ? opts.items : [{ tariff: opts.tariff || "8484900000", value: opts.value || 1000 }];
    return list.map(i => ({ tariff: String(i.tariff), value: Math.round(Number(i.value) || 1000) }));
}

function buildSteps(transport, items, stamp) {
    const base = STEPS.filter(s => !s.seaOnly || transport === "sea");
    const a = base.findIndex(s => s.item === "start");
    const b = base.findIndex(s => s.item === "end");
    const out = base.slice(0, a);
    items.forEach((it, k) => {
        base.slice(a, b + 1).forEach((s, j) => {
            const step = { ...s, name: items.length > 1 ? s.name + " " + (k + 1) : s.name };
            if (j === 0) step.vars = { tariff: it.tariff, itemValue: String(it.value), productCode: "P-" + stamp + "-" + (k + 1) };
            out.push(step);
        });
    });
    return out.concat(base.slice(b + 1));
}

const order = u => Number(u.slice(10, 14)) * 1000 + Number(u.slice(15, 18));

async function isDown(page) {
    const text = await page.evaluate(() => document.body ? document.body.innerText.slice(0, 300) : "").catch(() => "");
    return /no healthy upstream|Service Unavailable|503/i.test(text);
}

async function openForm(page, sso) {
    await page.goto(NEW_UCR_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    if (await isDown(page)) throw new UcrError("فتح الطلب", "الـ sandbox واقع دلوقتي (SSO أو eservices مش بيرد)، جرّب بعد شوية", []);
    await sso(page);
    if (await isDown(page)) throw new UcrError("فتح الطلب", "الـ sandbox واقع دلوقتي (SSO أو eservices مش بيرد)، جرّب بعد شوية", []);
    await page.waitForSelector("[name=__VIEWSTATEKEY]", { state: "attached", timeout: 90000 });
    await pageReady(page);
}

async function pageReady(page) {
    await page.waitForLoadState("load", { timeout: 60000 }).catch(() => {});
    await page.waitForFunction(() => window.Sys && Sys.WebForms && Sys.WebForms.PageRequestManager && Sys.WebForms.PageRequestManager.getInstance(), null, { timeout: 30000 }).catch(() => {});
}

async function submitUcr(session, page, opts, sso, say) {
    const transport = opts.transport === "air" ? "air" : "sea";
    say("فتح طلب UCR جديد (" + (transport === "air" ? "جوي" : "بحري") + ")");
    await openForm(page, sso);
    if (session.guide) await session.guide.step(page, { title: "فتح طلب UCR جديد (" + (transport === "air" ? "جوي" : "بحري") + ")" });
    const shown = await page.waitForFunction(() => { const e = document.getElementById("_mw_wf_lf_ph_ctl00_ctl01_ctl02_ctl00_ctl00_ctl00_cn_tx"); return e && e.value.trim() ? e.value : false; }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => "");
    opts = { ...opts, exporter: opts.exporter || shown.replace(/\D/g, "") };
    if (!opts.exporter) throw new UcrError("فتح الطلب", "eservices مرجعتش الرقم الضريبي للمُصدر في الشاشة", []);
    const vars = ucrVars(opts);
    const contact = await page.$eval("#_mw_wf_lf_ph_ctl00_ctl01_ctl02_ctl00_ctl03_ctl01_cn_tx", e => e.value).catch(() => "");
    vars.mobile = opts.mobile || contact.replace(/^\+?20/, "0") || "01000000000";
    const list = buildSteps(transport, ucrItems(opts), vars.stamp);
    await page.evaluate(() => { window.__acidKeep = {}; });
    const split = list.findIndex(x => x.name === "أضف فاتورة");
    let r = await session.completeRequest(page, 0, { vars, map: {}, seen: [], known: [] }, split > 0 ? list.slice(0, split) : list);
    if (r.done && split > 0) {
        const saved = await page.evaluate(() => {
            const m = (window.__acidLast || "").match(/<input[^>]*_mw_wf_lf_ph_ctl00_ctl01_ctl02_ctl00_ctl00_ctl03_cn_tx[^>]*>/);
            return m ? ((m[0].match(/value="([^"]*)"/) || [, ""])[1]) : "";
        }).catch(() => "");
        const fix = saved && !(saved.length === 11 && saved.startsWith("01"));
        if (fix) say("رقم محمول الشركة في eservices (" + saved + ") مش 11 رقم بيبدأ بـ 01، هبعت رقم مقدم الطلب " + vars.mobile);
        const rest = list.slice(split).map(x => fix ? { ...x, body: x.body + "&" + encodeURIComponent(FROM_PARTY_MOBILE) + "={{mobile}}" } : x);
        r = await session.completeRequest(page, 0, r.state, rest);
    }
    const pre = await page.evaluate(() => {
        const counts = {};
        for (const t of Object.values(window.__acidKeep || {})) for (const m of t.matchAll(/Pre UCR\s*:\s*(\d+)/g)) counts[m[1]] = (counts[m[1]] || 0) + 1;
        window.__acidKeep = null;
        return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "";
    }).catch(() => "");
    if (!r.done) {
        const e = new UcrError(r.step, r.message, r.details);
        e.retryable = r.kind === "screen" || r.kind === "stale" || r.kind === "network";
        throw e;
    }
    return { invoice: vars.invoiceNumber, pre, prefix: opts.exporter + (transport === "air" ? "4" : "1") };
}

const BROWSE_URL = "https://eservices.nafeza.gov.eg/NafezaIPSYSTest/OpenIDConnectLogin.aspx?Service=BrowseRecords&RecordType=7003&TypeCode=1020&SubTypeCode=0&RSPAgency=EMOFECA";

async function postBack(page, act) {
    const reply = page.waitForResponse(r => /MainForm\.aspx/.test(r.url()) && r.request().method() === "POST", { timeout: 60000 }).catch(() => null);
    await act();
    await reply;
    await page.waitForTimeout(300);
}

async function readLatest(page, sso) {
    await page.goto(BROWSE_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    await sso(page);
    await page.waitForSelector("[name=__VIEWSTATEKEY]", { state: "attached", timeout: 90000 });
    await pageReady(page);
    await postBack(page, () => page.locator("span").filter({ hasText: /^بحث$/ }).last().click());
    const sort = page.locator("th a").filter({ hasText: /ت\.أول حفظ/ }).first();
    if (await sort.count()) {
        await postBack(page, () => sort.click());
        await postBack(page, () => page.locator("th a").filter({ hasText: /ت\.أول حفظ/ }).first().click());
    }
    const html = await page.content();
    return [...new Set([...html.matchAll(UCR_PATTERN)].map(m => m[1]))];
}

class UcrRunner {
    constructor(log) {
        this.log = log || (() => {});
        this.browser = null;
        this.user = null;
        this.workers = [];
        this.reader = null;
        this.ssoLock = Promise.resolve();
        this.readLock = Promise.resolve();
    }

    newSession(label) {
        const s = new AcidSession(line => this.log(line.replace(/^(\d\d:\d\d:\d\d) /, "$1 " + label)));
        s.user = this.user;
        s.pass = this.pass;
        return s;
    }

    async newPage(storageState) {
        const context = await this.browser.newContext({ storageState, locale: "ar-EG", viewport: { width: 1400, height: 900 } });
        await blockHeavy(context);
        return context.newPage();
    }

    sso(session) {
        return page => {
            const run = this.ssoLock.then(() => session.ssoIfNeeded(page));
            this.ssoLock = run.catch(() => {});
            return run;
        };
    }

    async open(user, pass, count) {
        if (this.browser && this.user !== user) await this.close();
        this.user = user;
        this.pass = pass;
        if (!this.browser) {
            this.browser = await chromium.launch({ headless: true, executablePath: browserPath, args: await networkArgs() });
            this.workers = [];
            this.reader = null;
        }
        if (!this.reader) this.reader = { session: this.newSession(""), page: await this.newPage() };
        this.need = Math.min(UCR_WORKERS, Math.max(1, count));
    }

    async ssoState() {
        const state = await this.reader.page.context().storageState();
        state.cookies = state.cookies.filter(c => /eservices/i.test(c.domain) === false);
        return state;
    }

    async addWorkers() {
        const need = this.need;
        if (this.workers.length < need) {
            const state = await this.reader.page.context().storageState();
            state.cookies = state.cookies.filter(c => /eservices/i.test(c.domain) === false);
            while (this.workers.length < need) this.workers.push({ session: this.newSession(""), page: await this.newPage(state) });
        }
        this.workers.forEach((w, k) => { w.session.onLog = line => this.log(line.replace(/^(\d\d:\d\d:\d\d) /, "$1 " + (need > 1 ? "[" + (k + 1) + "] " : ""))); });
    }

    async readFresh(baseline) {
        const run = this.readLock.then(() => readLatest(this.reader.page, this.sso(this.reader.session)));
        this.readLock = run.catch(() => {});
        return (await run).filter(u => !baseline.has(u));
    }

    async runBatch(opts, count, onItem) {
        const reader = this.reader;
        this.log(new Date().toISOString().slice(11, 19) + " قراءة آخر الـ UCRs قبل البدء");
        await openForm(reader.page, this.sso(reader.session));
        await this.addWorkers();
        const baseline = new Set(await readLatest(reader.page, this.sso(reader.session)));
        const submitted = [];
        const assigned = new Set();
        const results = new Array(count);
        let next = 0;

        const resolve = async (item) => {
            const end = Date.now() + 240000;
            while (Date.now() < end) {
                if (item.ucr) return item.ucr;
                const seen = await this.readFresh(baseline).catch(() => null);
                if (seen) {
                    const fresh = seen.filter(u => u.startsWith(item.prefix) && !assigned.has(u)).sort((a, b) => order(a) - order(b));
                    const waiting = submitted.filter(x => !x.ucr && x.prefix === item.prefix).sort((a, b) => a.at - b.at);
                    for (const u of fresh) {
                        const x = waiting.shift();
                        if (!x) break;
                        x.ucr = u;
                        assigned.add(u);
                    }
                    if (item.ucr) return item.ucr;
                }
                await new Promise(r => setTimeout(r, 2000));
            }
            return null;
        };

        const work = async (w) => {
            while (next < count) {
                const index = ++next;
                let item;
                w.session.guide = isTeach() ? new TeachGuide("UCR " + index + " - " + new Date().toLocaleTimeString("en-GB"), "ucr") : null;
                try {
                    let r;
                    for (let attempt = 1; ; attempt++) {
                        try { r = await submitUcr(w.session, w.page, opts, this.sso(w.session), l => w.session.log(l)); break; }
                        catch (e) {
                            if (!(e.retryable || /net::ERR|Timeout/i.test(e.message)) || attempt >= 3) throw e;
                            w.session.log("✗ " + (e.step || e.message.split(/\r?\n/)[0].slice(0, 80)) + "، إعادة الطلب من الأول");
                            await w.page.context().close().catch(() => {});
                            w.page = await this.newPage(await this.ssoState());
                        }
                    }
                    const entry = { index, prefix: r.prefix, at: Date.now(), ucr: null };
                    submitted.push(entry);
                    w.session.log("قراءة رقم الـ UCR" + (r.pre ? " (المبدئي " + r.pre + ")" : ""));
                    const ucr = await resolve(entry);
                    if (!ucr) throw new UcrError("قراءة الرقم", "الطلب اتقدم بس رقم الـ UCR مظهرش في البحث بعد 4 دقايق", []);
                    w.session.log("✓ رقم الـ UCR: " + ucr);
                    item = { index, label: "UCR", acid: ucr };
                    if (w.session.guide) {
                        w.session.guide.finish("رقم الـ UCR: " + ucr, "UCR " + ucr);
                        item.guide = w.session.guide.url;
                    }
                } catch (e) {
                    const message = (e.step ? e.step + ": " : "") + e.message;
                    let shot = "";
                    if (w.page && !w.page.isClosed()) {
                        const file = path.join(path.dirname(profileDir), "ucr-last-error-" + index + ".png");
                        await w.page.screenshot({ path: file, timeout: 15000 }).then(() => { shot = file; }).catch(() => {});
                    }
                    item = { index, label: "UCR", error: { kind: e.kind || "unknown", message, details: e.details || [], shot } };
                    if (w.session.guide) {
                        await w.session.guide.fail(w.page, message).catch(() => {});
                        item.error.guide = w.session.guide.url;
                    }
                }
                w.session.guide = null;
                results[index - 1] = item;
                onItem(item);
            }
        };

        await Promise.all(this.workers.slice(0, Math.min(UCR_WORKERS, count)).map(work));
        const ok = results.filter(x => x && x.acid).sort((a, b) => order(a.acid) - order(b.acid));
        const bad = results.filter(x => x && !x.acid);
        const sorted = [...ok, ...bad].map((x, k) => ({ ...x, index: k + 1 }));
        for (let k = 0; k < sorted.length; k++) if (!results[k] || results[k].acid !== sorted[k].acid || results[k].error !== sorted[k].error) onItem({ ...sorted[k], reorder: true });
        return sorted;
    }

    async close() {
        if (this.browser) await this.browser.close().catch(() => {});
        this.browser = null; this.user = null; this.workers = []; this.reader = null;
    }
}

module.exports = { UcrRunner, UCR_WORKERS, openForm, readLatest };
