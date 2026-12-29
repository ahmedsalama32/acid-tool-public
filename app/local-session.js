const dns = require("dns").promises;
const fs = require("fs");
const path = require("path");
const { allowLocalSigner, AcidSession, ToolError, createBody, normalizePlan, profileDir, chromium, browserPath } = require("./acid-core");

const PORTAL = "https://nafeza.local";
const EFORM = "http://192.168.2.100/Ajax/MainForm.aspx";
const ESERVICES_LOGIN = "http://192.168.2.100/Ajax/OpenIDConnectLogin.aspx";
const LOGIN_WAIT_MS = 40000;
const CAPTCHA_WAIT_MS = 5 * 60 * 1000;
const CAPTCHA = "script[src*=recaptcha], iframe[src*=recaptcha], .g-recaptcha";
const localRoot = path.dirname(profileDir);
const localProfile = path.join(localRoot, "local-profile");
const PORT_NAMES = { FRLEH: "Le Havre", FRCDG: "Paris Charles de Gaulle", CNPVG: "Shanghai Pudong" };
const SHIPPING = {
    sea: { type: "SEA", destination: "EGALY", origins: { FR: "FRLEH", CN: "CNALC" } },
    air: { type: "AIR", destination: "EGCAI", origins: { FR: "FRCDG", CN: "CNPVG" } },
};
const DEFAULT_EXPORTERS = [{ name: "AUTOMOBILES PEUGEOT", network_id: "89a712ea-740f-4678-a369-2bcd2fec4e1f", country: "فرنسا", country_code: "FR", reg_number: "55214450301271", vat_number: "FR23552144503", branch: "" }];
const PASSWORD_BOX = "input[type=password]:visible";

const toExporter = m => ({ name: m.name, network_id: m.cargox_id || "", country: m.main_country_name || m.country_code || "", country_code: m.country_code || "", reg_number: m.reg_number || "", vat_number: m.vat_number || "", branch: m.branch || "" });

class LocalSession extends AcidSession {
    async start(user, pass, show) {
        const token = {};
        this.startToken = token;
        const stillMine = () => { if (this.startToken !== token) throw new ToolError("cancelled", "الدخول اتلغى"); };
        await this.close();
        stillMine();
        if (!browserPath) throw new ToolError("setup", "مفيش Chrome ولا Edge على الجهاز");
        this.user = user;
        this.pass = pass;
        this.show = !!show;
        this.userChanged = false;
        this.organizations = null;
        this.locks = new Map();
        const address = await dns.lookup("nafeza.local").then(r => r.address, () => "192.168.10.52");
        this.log("الشبكة: nafeza.local ← " + address);
        this.netArgs = ["--host-resolver-rules=MAP nafeza.local " + address, "--unsafely-treat-insecure-origin-as-secure=http://192.168.2.100"];
        const marker = path.join(localRoot, "last-user-local.txt");
        let last = "";
        try { last = fs.readFileSync(marker, "utf8").trim(); } catch { }
        allowLocalSigner(localProfile, "http://192.168.2.100:80");
        this.context = await chromium.launchPersistentContext(localProfile, { headless: !show, locale: "ar-EG", viewport: { width: 1400, height: 900 }, ignoreHTTPSErrors: true, executablePath: browserPath, args: this.netArgs });
        stillMine();
        const current = String(user).trim().toUpperCase();
        if (last && last !== current) await this.context.clearCookies().catch(() => {});
        fs.writeFileSync(marker, current);
        this.portalPage = this.context.pages()[0] || await this.context.newPage();
        this.page = this.portalPage;
        this.ePage = null;
    }

    async locked(name, work) {
        const previous = this.locks.get(name) || Promise.resolve();
        const current = previous.then(work);
        this.locks.set(name, current.catch(() => {}));
        return current;
    }

    async waitFor(page, done) {
        const until = Date.now() + LOGIN_WAIT_MS;
        while (Date.now() < until) {
            if (!this.context || page.isClosed()) throw new ToolError("cancelled", "الدخول اتلغى");
            if (await done().catch(() => false)) return true;
            await new Promise(resolve => setTimeout(resolve, 400));
        }
        return false;
    }

    async loginFailed(page, place) {
        const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 300)).catch(() => "");
        const error = new ToolError("session", place + " رفضت دخول " + String(this.user).toUpperCase() + ". اتأكد من اليوزر والباسورد بتوع Local", [page.url().split("?")[0], text]);
        error.refused = true;
        return error;
    }

    portalApi(route, body) {
        return this.portalPage.evaluate(async ({ route, body }) => {
            const vm = [...document.querySelectorAll("*")].map(e => e.__vue__).find(v => v && v.$axios && v.$createAPIUrl);
            if (!vm) return { status: 0, json: null };
            try { return { status: 200, json: await vm.$axios.$post(vm.$createAPIUrl(route, "ar"), body || {}) }; }
            catch (e) { return { status: (e.response && e.response.status) || 0, json: (e.response && e.response.data) || { errors: [e.message] } }; }
        }, { route, body });
    }

    async tokenWorks() {
        const r = await Promise.race([
            this.portalApi("aci/organizations").catch(() => null),
            new Promise(resolve => setTimeout(resolve, 8000, null)),
        ]);
        return !!(r && r.status === 200 && r.json && r.json.status);
    }

    async portalReady() {
        const page = this.portalPage;
        if (!page.url().startsWith(PORTAL)) await this.go(PORTAL + "/ar/aci", 0, page);
        await this.pageLoaded(page);
        if (!/\/login/.test(page.url()) && await this.tokenWorks()) {
            this.signedInAt = this.signedInAt || Date.now();
            return;
        }
        if (!/\/login/.test(page.url())) await this.go(PORTAL + "/ar/login", 0, page);
        await this.pageLoaded(page);
        const box = page.locator("[name='loginpage.password']");
        if (!await box.waitFor({ timeout: 20000 }).then(() => true, () => false)) throw await this.loginFailed(page, "بوابة Local");
        await page.locator("[name='loginpage.username']").fill(String(this.user));
        await box.fill(String(this.pass));
        await this.clickPastPopups(page, page.locator("form", { has: box }).locator("button[type=submit]").first());
        this.log("بوابة Local: تم إدخال المستخدم");
        if (!await this.waitFor(page, async () => !/\/login/.test(page.url()) && await this.tokenWorks())) throw await this.loginFailed(page, "بوابة Local");
        this.signedInAt = Date.now();
    }

    closePopups(page) {
        return page.evaluate(() => document.querySelectorAll(".modal.show").forEach(m => { const b = m.querySelector(".close, .btn-remind"); if (b) b.click(); })).catch(() => {});
    }

    async clickPastPopups(page, button, options) {
        for (let attempt = 1; ; attempt++) {
            await this.closePopups(page);
            try { return await button.click({ timeout: 2500, ...options }); }
            catch (e) { if (attempt === 5) throw new ToolError("screen", "زرار الدخول في بوابة Local متغطي بنافذة ومش قادر أقفلها", [String(e.message).split("\n")[0]]); }
        }
    }

    pageLoaded(page) {
        return page.waitForFunction(() => [...document.querySelectorAll("*")].some(e => e.__vue__ && e.__vue__.$axios && e.__vue__.$createAPIUrl), null, { timeout: 20000 }).catch(() => {});
    }

    async signIn() {
        await this.portalReady();
    }

    async nationalId() {
        const read = () => this.portalPage.evaluate(() => {
            const vm = [...document.querySelectorAll("*")].map(e => e.__vue__).find(v => v && v.$store);
            const user = vm && vm.$store.state.auth && vm.$store.state.auth.user;
            return (user && user.profile && user.profile.legal_id) || "";
        }).catch(() => "");
        for (let attempt = 0; attempt < 15; attempt++) {
            const id = await read();
            if (id) return String(id);
            await this.portalPage.waitForTimeout(400);
        }
        throw new ToolError("api", "بوابة Local مارجّعتش الرقم القومي للـ user، ومن غيره مش هينفع الدخول على eservices");
    }

    async getUserInfo() {
        const r = await this.portalApi("aci/organizations");
        const items = r.json && r.json.data && r.json.data.items;
        if (!Array.isArray(items)) throw new ToolError("api", "مش قادر أجيب شركات الـ user من بوابة Local (" + r.status + ")", [JSON.stringify(r.json).slice(0, 300)]);
        if (!items.length) throw new ToolError("session", "الـ user ده مش مربوط بأي شركة على Local");
        this.organizations = items.map(o => ({ id: o.organization_id || o.id, name: o.name_ar, tax_number: o.tax_id, address: o.address_ar, phone: o.mobile || "", website: o.website_url || "", city_code: o.city_code }));
        if (!this.org || !this.organizations.some(o => o.id === this.org.id)) this.org = this.organizations[0];
        this.legalId = await this.nationalId();
        this.account = { name: this.org.name, mobile: this.org.phone, legal_id: this.legalId };
        return { account: this.account, organizations: this.organizations };
    }

    async getExporters() {
        return DEFAULT_EXPORTERS;
    }

    async openCommercial(page, shipping = SHIPPING.sea) {
        const address = PORTAL + "/ar/aci/commercial?shipmmentType=" + shipping.type;
        await this.go(address, 0, page);
        if (page === this.portalPage && /\/login/.test(page.url())) {
            await this.portalReady();
            await this.go(address, 0, page);
        }
        const ready = await page.waitForFunction(() => [...document.querySelectorAll("*")].some(e => e.__vue__ && e.__vue__.$refs && e.__vue__.$refs.recaptchaRef && e.__vue__.$axios), null, { timeout: 40000 }).then(() => true, () => false);
        if (!ready) throw new ToolError("api", "صفحة طلب ACI على Local مافتحتش", [page.url()]);
        await this.closePopups(page);
    }

    async findNewExporter(onFound, onReady) {
        await this.portalReady();
        const browser = await chromium.launch({ headless: false, executablePath: browserPath, args: this.netArgs });
        const context = await browser.newContext({ storageState: await this.context.storageState(), locale: "ar-EG", viewport: null, ignoreHTTPSErrors: true });
        const page = await context.newPage();
        const finder = { close: () => browser.close() };
        this.finderBrowser = finder;
        let found = [];
        page.on("response", async response => {
            if (!response.url().includes("/aci/exporter-details/")) return;
            const json = await response.json().catch(() => null);
            const list = ((json && json.data && json.data.matches) || []).filter(m => m.name && m.cargox_id).map(toExporter);
            if (!list.length) { this.log("البحث ماجابش مصدّر، جرّب بيانات تانية"); return; }
            found = list;
            onFound(list);
            page.close().catch(() => {});
        });
        try {
            await this.openCommercial(page);
            await page.bringToFront();
            this.log("اكتب رقم المصدّر ونوعه ودولته ودوس «إبحث»، والأداة هتضيفه لوحدها");
            if (onReady) onReady();
            await new Promise(resolve => { page.on("close", resolve); setTimeout(resolve, 15 * 60 * 1000); });
            return found;
        } finally {
            if (this.finderBrowser === finder) this.finderBrowser = null;
            await browser.close().catch(() => {});
        }
    }

    async exporterGuard() { }

    async lookupExporter(exporter, shipping) {
        const number = exporter.vat_number || exporter.reg_number;
        const request = { number, number_type: exporter.vat_number ? "vat_number" : "reg_number", country_code: exporter.country_code, shipment_type: shipping.type, organization_id: String(this.org.id) };
        const json = await this.portalPage.evaluate(async request => {
            const vm = [...document.querySelectorAll("*")].map(e => e.__vue__).find(v => v && v.$refs && v.$refs.recaptchaRef && v.$axios);
            const verifyCode = await vm.$refs.recaptchaRef.executeRecaptcha("exporterDetails");
            return vm.$axios.$post(vm.$createAPIUrl("aci/exporter-details/commercial", "ar"), { ...request, verifyCode }).catch(e => ({ errors: [e.message] }));
        }, request);
        const matches = (json.data && json.data.matches) || [];
        const match = matches.find(m => m.cargox_id === exporter.network_id) || matches[0];
        if (!match) throw new ToolError("lookup", "بوابة Local مش لاقية المصدّر " + exporter.name, json.errors || []);
        return { request, match };
    }

    async originPort(country, shipping) {
        if (shipping.origins[country]) return shipping.origins[country];
        const code = await this.portalPage.evaluate(async country => {
            const vm = [...document.querySelectorAll("*")].map(e => e.__vue__).find(v => v && v.$axios && v.$createAPIUrl);
            const r = await vm.$axios.$get(vm.$createAPIUrl("shipment-tracking/ports-list?q=" + country + "&page=1", "ar")).catch(() => null);
            const port = ((r && r.data && r.data.items) || []).find(p => p.country_code === country);
            return port && port.id;
        }, country);
        if (!code) throw new ToolError("data", "مش لاقي ميناء شحن لدولة المصدّر (" + country + ")");
        return code;
    }

    createPreliminary(exporter) {
        return this.locked("portal", () => this.createPreliminaryNow(exporter));
    }

    async createPreliminaryNow(exporter) {
        if (!this.org) await this.getUserInfo();
        const plan = normalizePlan(this.plan);
        const shipping = SHIPPING[plan.transport];
        const docsBody = JSON.parse(createBody(exporter, this.org, this.account, plan.transport, plan.shipDate));
        const invoice = docsBody.foreign_organizations[0].invoices[0];
        await this.openCommercial(this.portalPage, shipping);
        const { request, match } = await this.lookupExporter(exporter, shipping);
        const phone = match.phone || "+33139000000";
        const originPort = await this.originPort(request.country_code, shipping);
        invoice.shipment_port_code = originPort;
        invoice.shipment_port = { name: PORT_NAMES[originPort] || originPort };
        const body = {
            shipment_type: shipping.type,
            customs_submission_type_code: "1",
            destination_port: shipping.destination,
            estimated_departure_time: docsBody.estimated_departure_time,
            estimated_arrival_time: docsBody.estimated_arrival_time,
            importer_info: { organization_id: String(this.org.id), company_phone: this.org.phone || "034284475", company_fax: "", company_website_url: this.org.website, city_code: this.org.city_code || null },
            exporter_invoice_list: [{
                exporter_info: { number: request.number, number_type: request.number_type, country_code: request.country_code, exporter_type: "5", company_phone: phone, contact_name: "test", national_id: "AB1234567", contact_email: "test@example.com", contact_phone: phone, reference_id: match.id },
                invoices: [{ purchase_order: "", purchase_order_date: "", incoterm_type_code: "1", invoice_number: invoice.invoice_number, invoice_date: invoice.invoice_date, invoice_type: "2", origin_port_code: originPort, destination_port: shipping.destination, description: "test goods", bank_info: { id: "", name: "", swift_code: "" } }],
            }],
        };
        const r = await this.portalApi("aci/create", body);
        const json = r.json || {};
        if (!json.success || !json.response_number || !json.document_id)
            throw new ToolError("api", "بوابة Local رفضت الطلب المبدئي (" + r.status + ")", [].concat(json.errors || JSON.stringify(json).slice(0, 300)));
        return { number: String(json.response_number), documentId: String(json.document_id), body: docsBody };
    }

    async ensureEPage() {
        if (!this.ePage || this.ePage.isClosed()) this.ePage = await this.context.newPage();
        return this.ePage;
    }

    async resetEservices() {
        if (this.ePage && !this.ePage.isClosed()) await this.ePage.close().catch(() => {});
        this.ePage = null;
    }

    async eservicesReady(page) {
        const inside = () => page.evaluate(() => /خروج/.test(document.body.innerText) && !document.querySelector("input[type=password]")).catch(() => false);
        await this.go(EFORM, 0, page);
        if (await inside()) return;
        await page.context().clearCookies({ domain: "192.168.2.100" });
        await this.go(ESERVICES_LOGIN, 0, page);
        const stamp = () => page.evaluate(() => performance.timeOrigin).catch(() => 0);
        let filled = 0;
        let rejected = false;
        let captcha = false;
        const done = async () => {
            if (!page.url().includes("/idp/")) return inside();
            const box = page.locator(PASSWORD_BOX).first();
            if (!await box.count()) return false;
            if (!filled && await page.locator(CAPTCHA).count()) {
                captcha = true;
                return true;
            }
            if (filled) {
                rejected = await stamp() > filled;
                return rejected;
            }
            await page.locator("#signin-form [name=username]").fill(String(this.user));
            await box.fill(String(this.pass));
            filled = await stamp();
            await page.locator("#signin-form button").last().click();
            this.log("eservices Local: تم إدخال المستخدم " + String(this.user).toUpperCase());
            return false;
        };
        if (!await this.waitFor(page, done) || rejected) throw await this.loginFailed(page, "eservices Local");
        if (captcha) {
            await this.askForCaptcha(page.url());
            await page.context().clearCookies({ domain: "192.168.2.100" });
            await this.go(ESERVICES_LOGIN, 0, page);
            await this.waitFor(page, async () => !page.url().includes("/idp/") && await inside());
        }
        await this.go(EFORM, 0, page);
        if (!await inside()) throw await this.loginFailed(page, "eservices Local");
    }

    // The user ticks the captcha and signs in; only the resulting session is taken back.
    async askForCaptcha(address) {
        const browser = await chromium.launch({ headless: false, executablePath: browserPath, args: this.netArgs });
        try {
            const context = await browser.newContext({ storageState: await this.context.storageState(), locale: "ar-EG", viewport: null, ignoreHTTPSErrors: true });
            const page = await context.newPage();
            let accepted = false;
            await context.route("http://192.168.2.100/**", route => {
                accepted = true;
                return route.abort();
            });
            const prefill = async () => {
                const box = page.locator(PASSWORD_BOX).first();
                if (!await box.count()) return;
                await page.locator("#signin-form [name=username]").fill(String(this.user));
                await box.fill(String(this.pass));
            };
            await page.goto(address, { waitUntil: "domcontentloaded" });
            await prefill();
            await page.bringToFront();
            this.log("eservices Local طالبة «أنا لست برنامج روبوت»: علّم عليها في الشباك اللي اتفتح ودوس Sign in");
            const until = Date.now() + CAPTCHA_WAIT_MS;
            while (!accepted && this.context && !page.isClosed() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 300));
            if (!accepted) {
                const error = new ToolError("session", "دخول eservices Local ماكملش: شباك «أنا لست برنامج روبوت» اتقفل قبل الدخول");
                error.refused = true;
                throw error;
            }
            await this.context.addCookies((await context.cookies()).filter(c => c.domain.endsWith("nafeza.local")));
            this.log("eservices Local: الدخول اتقبل");
        } finally {
            await browser.close().catch(() => {});
        }
    }

    // The link opens the request by its own ID, so the title always belongs to this request.
    async openRequestNow(documentId) {
        const page = await this.ensureEPage();
        const open = async () => {
            await this.go(ESERVICES_LOGIN + "?Service=OpenDocument&RecordType=7003&TypeCode=1000&SubTypeCode=0&RSPAgency=EMOFECA&DocumentID=" + documentId, 0, page);
            await page.waitForFunction(() => /طلب افراج عن شحنة وارد[^\n]*(ACID : \d|\d{4}-\d+-\d+-\d+)/.test(document.body.innerText) || document.querySelector("input[type=password]"), null, { timeout: 20000 }).catch(() => {});
            if (new URL(page.url()).searchParams.get("DocumentID") !== String(documentId)) return "";
            return page.evaluate(() => (document.body.innerText.match(/طلب افراج عن شحنة وارد[^\n]*(ACID : \d|\d{4}-\d+-\d+-\d+)[^\n]*/) || [""])[0]).catch(() => "");
        };
        let found = await open();
        if (!found) {
            await this.eservicesReady(page);
            found = await open();
        }
        const expected = this.lastPreliminary && this.lastPreliminary.documentId === documentId ? this.lastPreliminary.number : "";
        if (/Pre ACID/.test(found) && expected && !found.includes(expected))
            throw new ToolError("screen", "eservices فتحت طلب تاني غير المطلوب", ["المطلوب: " + expected, "اللي اتفتح: " + found]);
        return found;
    }

    async readAcid(documentId) {
        let header = "";
        for (let attempt = 1; attempt <= 6; attempt++) {
            header = await this.openRequestNow(documentId);
            const acid = (header.match(/\[ACID : (\d{19})/) || [])[1];
            if (acid) return { acid, header };
            await this.ePage.waitForTimeout(1500);
        }
        return { acid: null, header };
    }

    makeDocs(preliminary, acid, exporter) {
        const dir = super.makeDocs(preliminary, acid);
        if (!dir) return dir;
        const file = path.join(dir, "data.json");
        try {
            const data = JSON.parse(fs.readFileSync(file, "utf8"));
            data.env = "local";
            if (exporter && exporter.network_id) data.exporter = { ...data.exporter, networkId: exporter.network_id };
            fs.writeFileSync(file, JSON.stringify(data, null, 1));
        }
        catch (e) { this.log("مقدرتش أعلّم على المستندات إنها Local: " + e.message); }
        return dir;
    }

    async verifyTariff() {
        throw new ToolError("setup", "التأكد من البند مش متاح على Local، البند هيتراجع وقت الإصدار");
    }

    // Local eservices allows one session and one tab per user, so the ACIDs are issued one by one.
    // The next preliminary request is created on the portal while the current ACID is being issued.
    async runBatch(exporter, count, onItem) {
        await this.portalReady();
        const results = [];
        const prepare = () => {
            const task = this.createPreliminary(exporter);
            task.catch(() => {});
            return task;
        };
        const failed = (index, preliminary, e) => ({ index, preliminary: preliminary && preliminary.number, documentId: preliminary && preliminary.documentId, body: preliminary && preliminary.body, resumable: !!preliminary && (!this.stepsStarted || !!e.stash), stash: e.stash || null, error: { kind: e.kind || "unknown", message: e.message, details: e.details || [], guide: e.guide || "" } });
        const report = item => {
            results.push(item);
            if (onItem) onItem(item);
        };
        let next = prepare();
        for (let i = 1; i <= count; i++) {
            const current = next;
            let preliminary = null;
            this.stepsStarted = false;
            this.log("—— ACID " + i + " من " + count + " على Local");
            try {
                preliminary = await current;
                next = i < count ? prepare() : null;
                const item = { index: i, ...await this.run(null, preliminary) };
                item.docs = this.makeDocs(preliminary, item.acid, exporter);
                report(item);
            } catch (e) {
                report(failed(i, preliminary, e));
                if (["cancelled", "session"].includes(e.kind)) {
                    this.stepsStarted = false;
                    const ready = preliminary && next ? await next.catch(() => null) : null;
                    if (ready) report(failed(i + 1, ready, new ToolError(e.kind, "الطلب المبدئي اتعمل، والإصدار وقف: " + e.message)));
                    break;
                }
                if (!preliminary && i < count) next = prepare();
            }
        }
        return results;
    }
}

module.exports = { LocalSession };
