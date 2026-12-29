const { mark: markHistory } = require("./history");
const fs = require("fs");
const path = require("path");
const { chromium, browserPath, profileDir } = require("./acid-core");
const { docsRoot } = require("./docs-generator");
const { TeachGuide, isTeach, hookLocators } = require("./teach");

const BASE = "https://sandbox.cargox.info";
const CARGOX_PROFILE = path.join(path.dirname(profileDir), "cargox-profile");
const DOC_TYPES = [
    { match: /^BLC_.*\.pdf$/i, label: "Bill of Lading Copy" },
    { match: /^AWB_.*\.pdf$/i, label: "Air WayBill Copy" },
    { match: /^INV_.*\.(pdf|xlsx)$/i, label: "Invoice" },
];

const within = (promise, ms) => Promise.race([Promise.resolve(promise).catch(() => null), new Promise(resolve => setTimeout(() => resolve(null), ms))]);

class CargoXError extends Error {
    constructor(message, details) {
        super(message);
        this.details = details || [];
    }
}

class CargoXSender {
    constructor(log, ask) {
        this.log = line => {
            const now = Date.now();
            const gap = this.lastLog ? "  (+" + ((now - this.lastLog) / 1000).toFixed(1) + "ث)" : "";
            this.lastLog = now;
            if (this.guide && this.context) this.context.__teachTitle = String(line).replace(/^CargoX:\s*/, "");
            log(line + gap);
        };
        this.ask = ask;
        this.running = false;
    }

    files(acid) {
        const dir = path.join(docsRoot, acid);
        if (!fs.existsSync(dir)) throw new CargoXError("مفيش مستندات للـ ACID ده");
        const names = fs.readdirSync(dir).filter(n => DOC_TYPES.some(t => t.match.test(n)));
        if (!names.length) throw new CargoXError("مفيش مستندات للـ ACID ده");
        return { dir, names };
    }

    profileFor(account) {
        if (!account) return CARGOX_PROFILE;
        const dir = path.join(path.dirname(profileDir), "cargox-profile-" + account.id);
        if (!fs.existsSync(dir) && fs.existsSync(CARGOX_PROFILE) && account.adoptSession) fs.renameSync(CARGOX_PROFILE, dir);
        return dir;
    }

    async send(acid, account) {
        const results = await this.sendMany([acid], account, () => {});
        if (!results[0].ok) throw results[0].error;
        return results[0].result;
    }

    async sendMany(acids, account, onResult) {
        if (this.running) throw new CargoXError("فيه إرسال لـ CargoX شغال دلوقتي، استنى لما يخلص");
        this.running = true;
        this.account = account || null;
        this.current = acids[0];
        this.lastLog = 0;
        const started = Date.now();
        const results = [];
        let context;
        try {
            if (this.account) this.log("CargoX: الحساب " + this.account.email);
            this.cancelled = false;
            context = await chromium.launchPersistentContext(this.profileFor(this.account), { headless: true, executablePath: browserPath, viewport: { width: 1366, height: 900 }, locale: "en-US" });
            let spare = context.pages()[0] || await context.newPage();
            this.context = context;
            this.guide = null;
            if (isTeach()) {
                this.guide = new TeachGuide("CargoX - " + acids[0] + (acids.length > 1 ? " و" + (acids.length - 1) + " كمان" : ""), "cargox");
                context.__teachGuide = this.guide;
                hookLocators(spare);
            }
            await this.signIn(spare);
            for (const acid of acids) {
                if (this.cancelled) throw new CargoXError("اتلغى");
                this.current = acid;
                let page = null;
                let outcome;
                try {
                    page = spare || await context.newPage();
                    spare = null;
                    const result = await this.sendOne(page, context, acid);
                    if (this.guide) {
                        await this.guide.step(page, { title: "اتبعت ✓ " + acid }).catch(() => {});
                        result.guide = this.guide.url;
                    }
                    outcome = { acid, ok: true, result };
                }
                catch (error) {
                    const dir = path.join(docsRoot, acid);
                    const shot = path.join(dir, "cargox-last-error.png");
                    if (page && fs.existsSync(dir)) await within(page.screenshot({ path: shot, timeout: 15000 }), 16000);
                    if (error && fs.existsSync(shot)) error.shot = shot;
                    if (this.guide && error) {
                        if (page && !page.isClosed()) await this.guide.step(page, { title: "وقف عند " + acid, note: error.message, error: true }).catch(() => {});
                        error.guide = this.guide.url;
                    }
                    outcome = { acid, ok: false, error };
                }
                for (const p of context.pages()) await p.close().catch(() => {});
                results.push(outcome);
                onResult(outcome);
            }
            this.log("CargoX: خلص في " + Math.round((Date.now() - started) / 1000) + " ثانية");
            if (this.guide) {
                const good = results.filter(r => r.ok).length;
                this.guide.result = { ok: good === results.length, text: "اتبعت " + good + " من " + results.length };
                this.guide.save();
            }
            return results;
        }
        catch (error) {
            if (this.guide) {
                await this.guide.fail(context && context.pages()[0], error.message).catch(() => {});
                error.guide = this.guide.url;
            }
            for (const acid of acids.slice(results.length)) {
                const outcome = { acid, ok: false, error };
                results.push(outcome);
                onResult(outcome);
            }
            return results;
        }
        finally {
            this.running = false;
            this.guide = null;
            this.account = null;
            this.current = "";
            if (context) await context.close().catch(() => {});
        }
    }

    cancel() {
        if (!this.running) return;
        this.cancelled = true;
        if (this.context) this.context.close().catch(() => {});
    }

    async sendOne(page, context, acid) {
        const { dir, names } = this.files(acid);
        this.log("CargoX: —— ACID " + acid);
        const done = path.join(dir, "cargox.json");
        if (fs.existsSync(done)) {
            const previous = JSON.parse(fs.readFileSync(done, "utf8"));
            throw new CargoXError("الـ ACID ده اتبعت على CargoX قبل كدا (" + String(previous.at || "").slice(0, 16).replace("T", " ") + ")، مش هبعته تاني");
        }
        const onDrafts = page.url().includes("/envelopes/drafts") && await this.loggedIn(page);
        if (!onDrafts) {
            await page.goto(BASE + "/envelopes/drafts", { waitUntil: "domcontentloaded", timeout: 60000 });
            if (await this.state(page, 60000) !== "in") throw new CargoXError("الدخول على CargoX اتقفل في النص");
        }
        const sealed = await this.sendButton(page, acid, false, 5000);
        if (sealed) {
            this.log("CargoX: لقيت envelope للـ ACID ده معمول له Seal قبل كدا، هكمّل Transfer عليه");
            return await this.transfer(page, sealed, acid);
        }
        await this.compose(page, acid);
        markHistory(acid, "cargox", "envelope");
        await this.upload(page, dir, names);
        markHistory(acid, "cargox", "رفع المرفقات", { files: names.join(" / ") });
        return await this.seal(page, acid, context);
    }

    async signIn(page) {
        this.log("CargoX: فتح الموقع");
        await page.goto(BASE + "/envelopes/drafts", { waitUntil: "domcontentloaded", timeout: 60000 });
        if (await this.state(page, 60000) === "in") {
            this.log("CargoX: الدخول محفوظ من المرة اللي فاتت");
            return;
        }
        let message = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
            if (this.account && attempt > 1) throw new CargoXError("الإيميل أو الباسورد المحفوظين للحساب " + this.account.email + " غلط. عدّل الحساب وجرّب تاني");
            const creds = this.account ? { email: this.account.email, password: this.account.password } : await this.ask("login", message);
            if (this.account) this.log("CargoX: دخول بالحساب المحفوظ");
            await page.locator("input[type=email]").fill(creds.email);
            await page.getByRole("button", { name: "Next", exact: true }).click();
            const password = page.locator("input[type=password]");
            await password.waitFor({ timeout: 30000 });
            await password.fill(creds.password);
            await password.press("Enter");
            const result = await this.afterPassword(page);
            if (result === "in") return;
            if (result === "otp") return await this.otp(page);
            message = "الإيميل أو الباسورد غلط، جرّب تاني";
            await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
        }
        throw new CargoXError("الدخول على CargoX فشل 3 مرات");
    }

    async state(page, ms) {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            if (await page.getByText("Compose", { exact: true }).first().isVisible().catch(() => false)) return "in";
            if (await page.locator("input[type=email]").first().isVisible().catch(() => false)) return "login";
            if (await page.getByText(/failed to load properly/i).first().isVisible().catch(() => false)) {
                this.log("CargoX: الموقع ماحمّلش، بعمل Reload");
                await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
            }
            await page.waitForTimeout(500);
        }
        await this.snapshot(page, "state-unknown");
        throw new CargoXError("صفحة CargoX ماحمّلتش");
    }

    async loggedIn(page) {
        return await page.getByText("Compose", { exact: true }).first().isVisible().catch(() => false);
    }

    async afterPassword(page) {
        const end = Date.now() + 45000;
        while (Date.now() < end) {
            if (await this.loggedIn(page)) return "in";
            if (await this.otpInput(page)) return "otp";
            const text = (await within(page.locator("body").innerText({ timeout: 8000 }), 10000)) || "";
            if (/invalid|incorrect|wrong|not match/i.test(text)) return "wrong";
            await page.waitForTimeout(700);
        }
        throw new CargoXError("CargoX ماردّش بعد الباسورد");
    }

    async otpInput(page) {
        const text = (await within(page.locator("body").innerText({ timeout: 8000 }), 10000)) || "";
        if (!/code|verification|authenticat|one-time|otp|2fa/i.test(text)) return null;
        const input = page.locator("input:visible:not([type=email]):not([type=password]):not([type=checkbox])").first();
        return await input.count() ? input : null;
    }

    async snapshot(page, name) {
        const dir = path.join(path.dirname(profileDir), "cargox-debug");
        fs.mkdirSync(dir, { recursive: true });
        await within(page.screenshot({ path: path.join(dir, name + ".png"), fullPage: true, timeout: 15000 }), 16000);
        const info = (await within(page.evaluate(() => ({
            url: location.href,
            inputs: [...document.querySelectorAll("input")].map(i => ({ type: i.type, id: i.id, name: i.name, ph: i.placeholder, auto: i.autocomplete, max: i.maxLength, visible: !!i.offsetParent })),
            buttons: [...document.querySelectorAll("button")].filter(b => b.offsetParent).map(b => b.innerText.trim()).filter(Boolean),
            text: document.body.innerText.slice(0, 1500),
        })), 10000)) || { error: "page did not answer" };
        fs.writeFileSync(path.join(dir, name + ".json"), JSON.stringify(info, null, 1));
    }

    async otp(page) {
        let message = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
            await this.snapshot(page, "otp-before-" + attempt);
            const answer = await this.ask("otp", message);
            const code = String(answer.otp).replace(/\D/g, "");
            const boxes = page.locator("input:visible[maxlength='1']");
            if (await boxes.count() > 1) {
                await boxes.first().click();
                await page.keyboard.type(code, { delay: 80 });
            } else {
                const input = await this.otpInput(page);
                if (!input) throw new CargoXError("خانة الـ OTP اختفت من CargoX");
                await input.fill(code);
            }
            await page.waitForTimeout(500);
            const submit = page.locator("button:visible").filter({ hasText: /^(Verify|Confirm|Submit|Sign in|Log in|Login|Next|Continue)$/i }).first();
            if (await submit.count()) await submit.click().catch(() => {});
            else await page.keyboard.press("Enter");
            const end = Date.now() + 30000;
            while (Date.now() < end) {
                if (await this.loggedIn(page)) {
                    this.log("CargoX: الدخول تمام");
                    return;
                }
                await page.waitForTimeout(700);
            }
            await this.snapshot(page, "otp-after-" + attempt);
            message = "الكود غلط أو انتهى، دخّل الكود الجديد";
        }
        throw new CargoXError("الـ OTP اترفض 3 مرات");
    }

    async compose(page, acid) {
        this.log("CargoX: envelope جديد (Egypt ACI) للـ ACID " + acid);
        await page.getByText("Compose", { exact: true }).first().click();
        await page.getByRole("button", { name: "Choose ACI filing" }).click();
        const field = page.locator("label:has-text('ACID number')").locator("xpath=ancestor::*[.//input][1]").locator("input").first();
        await field.waitFor({ timeout: 30000 });
        await field.fill(acid);
        await field.press("Tab");
        const verdict = await this.acidVerdict(page, 30000);
        if (verdict.rejected) throw this.acidRejection(verdict.rejected);
        if (verdict.ok) this.log("CargoX: اتأكد من رقم الـ ACID مع نافذة");
        else this.log("CargoX: لسه مفيش رد من نافذة على رقم الـ ACID، مستني");
    }

    async acidRejected(page) {
        const message = page.locator(".form__error-message").filter({ hasText: /ACID/i }).first();
        if (!(await message.isVisible().catch(() => false))) return "";
        const text = await message.innerText().catch(() => "");
        return text.replace(/\s+/g, " ").trim();
    }

    async acidVerdict(page, ms) {
        const confirmed = page.getByText(/ACID number \((sea|air) freight\)/i).first();
        const end = Date.now() + ms;
        while (Date.now() < end) {
            const rejected = await this.acidRejected(page);
            if (rejected) return { rejected };
            if (await confirmed.isVisible().catch(() => false)) return { ok: true };
            await page.waitForTimeout(400);
        }
        return {};
    }

    acidRejection(text) {
        const details = [text];
        if (/Invalid sender|not registered as a Exporter/i.test(text)) {
            const account = this.account ? " (" + this.account.email + ")" : "";
            details.push("المعنى: المُصدّر المكتوب على الـ ACID غير صاحب حساب CargoX ده" + account + ". ابعت من حساب المُصدّر نفسه، أو طلّع ACID بالمُصدّر بتاع الحساب ده.");
        }
        const reason = text.replace(/^.*following error:\s*/i, "");
        return new CargoXError("نافذة رفضت رقم الـ ACID على CargoX: " + reason, details);
    }

    async upload(page, dir, names) {
        const verdict = await this.acidVerdict(page, 60000);
        if (verdict.rejected) throw this.acidRejection(verdict.rejected);
        if (!verdict.ok) throw new CargoXError("نافذة ماردّتش على CargoX بتأكيد رقم الـ ACID في دقيقة ونص، جرّب الإرسال تاني بعد شوية");
        const buttons = page.getByText("Properties", { exact: true });
        for (let attempt = 1; ; attempt++) {
            this.log("CargoX: رفع " + names.join(" و ") + (attempt > 1 ? " (محاولة " + attempt + ")" : ""));
            const before = await buttons.count();
            await page.locator("input[type=file]").last().setInputFiles(names.map(n => path.join(dir, n)));
            const end = Date.now() + 90000;
            let failed = false;
            while (await buttons.count() < before + names.length) {
                if (await page.getByText(/Unknown error|Upload failed/i).first().isVisible().catch(() => false)) { failed = true; break; }
                if (Date.now() > end) { failed = true; break; }
                await page.waitForTimeout(300);
            }
            if (!failed) break;
            if (attempt >= 3) throw new CargoXError("الملفات مااترفعتش على CargoX بعد 3 محاولات");
            this.log("CargoX: CargoX رفض الرفع، هجرّب تاني");
            await page.locator("[aria-label='Close'], .toast button, .notification button").first().click({ timeout: 3000 }).catch(() => {});
            for (const remove of await page.getByText("Remove", { exact: true }).all()) await remove.click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(3000);
        }
        const count = await buttons.count();
        for (let i = 0; i < count; i++) {
            const card = buttons.nth(i).locator("xpath=ancestor::*[contains(., '.pdf') or contains(., '.xlsx')][1]");
            const text = await card.innerText();
            const name = (text.match(/[\w.-]+\.(pdf|xlsx)/i) || [""])[0];
            if (!/Open properties to add required data/i.test(text)) continue;
            await this.setType(page, buttons.nth(i), name);
        }
    }

    async setType(page, button, name) {
        const plain = name.replace(/_/g, "");
        const type = DOC_TYPES.find(t => t.match.test(plain.replace(/^(BLC|AWB|INV)/i, "$1_")));
        if (!type) throw new CargoXError("ملف مش معروف نوعه على CargoX: " + name);
        await button.scrollIntoViewIfNeeded();
        await button.click();
        const props = page.locator("text=Document properties").locator("xpath=ancestor::*[.//button[normalize-space()='Save']][1]");
        await props.waitFor({ timeout: 30000 });
        const chosen = await props.innerText();
        if (!new RegExp("Document type\\s*\\n\\s*" + type.label).test(chosen)) {
            const option = props.getByText(type.label, { exact: true }).first();
            const combo = props.locator(".multiselect, [role=combobox], .vs__dropdown-toggle").first();
            const listed = () => option.isVisible().catch(() => false);
            for (let i = 0; i < 16 && !(await listed()) && !(await combo.count()); i++) await page.waitForTimeout(50);
            for (let attempt = 1; attempt <= 3 && !(await listed()); attempt++) {
                if (await combo.count()) await combo.click();
                else await props.getByText("Document type", { exact: true }).last().click({ force: true });
                await within(option.waitFor({ timeout: 2500 }), 2600);
            }
            await option.waitFor({ timeout: 15000 });
            await option.click();
        }
        const understand = props.getByText(/I understand that the invoice/i).first();
        if (await understand.isVisible().catch(() => false)) {
            const near = understand.locator("xpath=ancestor::*[.//input[@type='checkbox']][1]").locator("input[type=checkbox]").first();
            if (!(await near.isChecked().catch(() => false))) await understand.click();
            if (!(await near.isChecked().catch(() => true))) await near.check({ force: true });
            this.log("CargoX: وافقت على شرط شكل الإكسل بتاع نافذة");
        }
        await props.getByRole("button", { name: "Save", exact: true }).click();
        await props.waitFor({ state: "detached", timeout: 30000 });
        this.log("CargoX: " + name + " ← " + type.label);
    }

    async seal(page, acid, context) {
        this.log("CargoX: Seal والتحقق من المستندات");
        await page.getByText("Seal", { exact: true }).last().click();
        const end = Date.now() + 360000;
        let watcher = null;
        const sealStarted = Date.now();
        let nextWatch = Date.now() + 5000;
        let round = 0;
        let sealedSeen = false;
        let sealRetries = 0;
        let watching = null;
        let watched = null;
        let lastPress = Date.now();
        let idleSince = 0;
        while (Date.now() < end) {
            round++;
            const text = (await within(page.locator("body").innerText({ timeout: 8000 }), 10000)) || "";
            if (/already sealed in other envelopes/i.test(text)) {
                this.log("CargoX: الـ ACID ده معمول له Seal في envelope تاني، فكّيت الـ Seal بتاعه");
                await within(page.locator("button:visible").filter({ hasText: /^\s*Confirm\s*$/ }).last().click({ timeout: 10000 }), 12000);
                await within(page.getByText(/already sealed in other envelopes/i).waitFor({ state: "detached", timeout: 15000 }), 16000);
                continue;
            }
            if (/Verification could not be completed/i.test(text)) {
                sealRetries++;
                if (sealRetries > 4) throw new CargoXError("CargoX ماقدرش يتحقق من المستندات بعد 4 محاولات Seal، جرّب تاني بعد شوية");
                this.log("CargoX: التحقق ماكملش من ناحية CargoX، بدوس Seal تاني (" + sealRetries + ")");
                await within(page.locator("button:visible").filter({ hasText: /^\s*Seal\s*$/ }).last().click({ timeout: 10000 }), 12000);
                await within(page.getByText(/Verification could not be completed/i).first().waitFor({ state: "detached", timeout: 10000 }), 11000);
                nextWatch = Date.now() + 5000;
                lastPress = Date.now();
                continue;
            }
            if (!sealedSeen) {
                const again = page.locator("button:visible").filter({ hasText: /^\s*Seal\s*$/ }).last();
                const ready = !!(await within(again.isEnabled(), 2000));
                if (!ready) idleSince = 0;
                else if (!idleSince) idleSince = Date.now();
                if (ready && Date.now() - idleSince > 4000 && Date.now() - lastPress > 4000) {
                    sealRetries++;
                    if (sealRetries > 4) throw new CargoXError("CargoX ماقدرش يتحقق من المستندات بعد 4 محاولات Seal، جرّب تاني بعد شوية");
                    this.log("CargoX: الـ Seal ماتسجّلش (الزرار لسه متاح ومفيش تحقق شغّال)، بدوسه تاني (" + sealRetries + ")");
                    await within(again.click({ timeout: 10000 }), 12000);
                    lastPress = Date.now();
                    idleSince = 0;
                }
            }
            const heading = (text.match(/Corrections required|Verification completed[^\n]*/i) || [""])[0];
            const doneButton = page.getByText("Done", { exact: true }).last();
            const resultOpen = !!heading && !!(await within(doneButton.isVisible(), 5000));
            if (heading && (resultOpen || /Corrections required/i.test(heading))) {
                const details = (await within(this.corrections(page, heading), 15000)) || [];
                const errors = details.filter(d => /\bError\b/i.test(d.severity));
                if (errors.length || /Corrections required/i.test(heading)) throw new CargoXError("CargoX رفض المستندات في الـ Seal", details.map(d => d.file + " [" + d.severity + "]: " + d.description));
                if (!sealedSeen) this.log("CargoX: الـ Seal نجح" + (details.length ? "، مع تحذيرات: " + [...new Set(details.map(d => d.description))].join(" | ") : ""));
                sealedSeen = true;
                await within(doneButton.click({ timeout: 5000 }), 6000);
                await within(doneButton.waitFor({ state: "hidden", timeout: 5000 }), 6000);
            }
            const transfer = page.getByText(/^\s*Transfer\s*$/).last();
            if (await within(transfer.isVisible(), 5000)) {
                return await this.transfer(page, transfer, acid);
            }
            if (!watching && Date.now() >= nextWatch) {
                if (!watcher) watcher = await context.newPage();
                watching = within(this.sendButton(watcher, acid, true, 4000), 60000).then(send => { watched = { send }; });
            }
            if (watched) {
                const send = watched.send;
                watched = null;
                watching = null;
                nextWatch = Date.now() + 1500;
                if (send) {
                    this.log("CargoX: الـ Seal خلص في " + Math.round((Date.now() - sealStarted) / 1000) + " ثانية (اتأكدت من قايمة Drafts)");
                    await page.close().catch(() => {});
                    return await this.transfer(watcher, send, acid);
                }
            }
            await page.waitForTimeout(300).catch(() => {});
        }
        if (watcher) await within(this.snapshot(watcher, "seal-timeout-list"), 20000);
        throw new CargoXError("الـ Seal ماخلصش في 6 دقايق. لو اتعمل بعدين، دوس إرسال تاني وهكمّل الـ Transfer");
    }

    async verifySent(page, acid) {
        const expected = this.files(acid).names.length;
        for (let attempt = 1; attempt <= 4; attempt++) {
            await page.goto(BASE + "/envelopes/sent", { waitUntil: "domcontentloaded", timeout: 60000 });
            await within(page.waitForFunction(acid => document.body.innerText.includes(acid), acid, { timeout: 30000 }), 32000);
            const row = await within(page.evaluate(acid => {
                const hits = [...document.querySelectorAll("*")].filter(e => e.children.length && e.innerText && e.innerText.includes(acid) && /Egypt ACI envelope/i.test(e.innerText));
                const smallest = hits.filter(e => !hits.some(o => o !== e && e.contains(o)))[0];
                return smallest ? smallest.innerText : "";
            }, acid), 15000);
            if (row) {
                const more = Number((row.match(/\+(\d+)/) || [, 0])[1]);
                const files = (/\.(pdf|xlsx)/i.test(row) ? 1 : 0) + more;
                const state = ((row.match(/\b(SENDING|SENT|DELIVERED|FAILED|ERROR|REJECTED)\b/i) || [""])[0]).toUpperCase();
                if (/FAILED|ERROR|REJECTED/.test(state)) throw new CargoXError("الـ envelope في Sent حالته " + state);
                if (files >= expected) return { files, state };
                await this.snapshot(page, "sent-" + attempt);
                throw new CargoXError("الـ envelope في Sent فيه " + files + " مرفقات بس، والمفروض " + expected);
            }
            await page.waitForTimeout(5000);
        }
        await this.snapshot(page, "sent-missing");
        throw new CargoXError("مش لاقي الـ envelope بتاع الـ ACID ده في Sent");
    }

    async sendButton(page, acid, reload, patience) {
        if (reload) await page.goto(BASE + "/envelopes/drafts", { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForFunction(() => document.querySelectorAll("button[aria-label='Send envelope'], button[aria-label='Seal envelope']").length > 0, null, { timeout: patience || 30000 }).catch(() => {});
        await page.waitForTimeout(300);
        const index = await page.evaluate(acid => {
            const buttons = [...document.querySelectorAll("button[aria-label='Send envelope']")];
            return buttons.findIndex(button => {
                let row = button.parentElement;
                for (let depth = 0; row && depth < 12; depth++, row = row.parentElement) {
                    const numbers = row.innerText.match(/\b\d{19}\b/g);
                    if (numbers) return numbers.length === 1 && numbers[0] === acid;
                }
                return false;
            });
        }, acid).catch(() => -1);
        return index >= 0 ? page.locator("button[aria-label='Send envelope']").nth(index) : null;
    }

    async prepareKey(page) {
        let message = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
            if (this.account && this.account.key && attempt > 1) throw new CargoXError("مفتاح البلوكتشين المحفوظ للحساب " + this.account.email + " اترفض. عدّل الحساب وجرّب تاني");
            const key = this.account && this.account.key ? this.account.key : await this.ask("key", message);
            const file = path.join(path.dirname(profileDir), "cargox-key-" + Date.now() + path.extname(key.name || ".json"));
            fs.writeFileSync(file, Buffer.from(key.data, "base64"));
            try {
                await page.locator("input[type=file]").last().setInputFiles(file);
                const password = page.locator("input[type=password]:visible").last();
                const field = await password.count() ? password : page.getByLabel(/Password for your blockchain key/i);
                await field.fill(key.password);
                await page.locator("button:visible").filter({ hasText: /^\s*Prepare your blockchain key\s*$/ }).last().click();
            } finally {
                fs.rmSync(file, { force: true });
            }
            const end = Date.now() + 30000;
            while (Date.now() < end) {
                await page.waitForTimeout(250);
                const text = await page.locator("body").innerText({ timeout: 10000 }).catch(() => "");
                if (!/Choose blockchain key file/i.test(text)) {
                    this.log("CargoX: مفتاح البلوكتشين اتجهّز");
                    return;
                }
                if (/wrong|invalid|incorrect/i.test(text)) break;
            }
            await this.snapshot(page, "key-" + attempt);
            message = "الملف أو باسورد المفتاح غلط، جرّب تاني";
        }
        throw new CargoXError("مفتاح البلوكتشين اترفض 3 مرات");
    }

    async corrections(page, heading) {
        const rows = await page.getByText(heading, { exact: true }).first().locator("xpath=ancestor::*[.//table][1]").locator("tbody tr").all();
        const out = [];
        for (const row of rows) {
            const cells = (await row.locator("td").allInnerTexts()).map(t => t.replace(/\s+/g, " ").trim());
            out.push({ file: cells[0] || "", severity: cells[1] || "", description: cells[2] || "", action: cells[3] || "" });
        }
        return out;
    }

    async transfer(page, button, acid) {
        markHistory(acid, "cargox", "Seal");
        this.log("CargoX: Transfer");
        const drafts = text => { const m = String(text || "").match(/Drafts\s+([0-9]+)/); return m ? Number(m[1]) : null; };
        const draftsBefore = drafts(await within(page.locator("body").innerText({ timeout: 8000 }), 10000));
        for (let attempt = 1; ; attempt++) {
            const done = page.locator("button:visible").filter({ hasText: /^\s*Done\s*$/ });
            if (await done.count()) {
                await done.last().click().catch(() => {});
                await page.waitForTimeout(150);
            }
            try {
                await button.click({ timeout: 2500 });
                break;
            } catch (e) {
                if (attempt >= 20) throw e;
            }
        }
        let end = Date.now() + 180000;
        let acted = Date.now();
        while (Date.now() < end) {
            await page.waitForTimeout(300);
            const text = (await within(page.locator("body").innerText({ timeout: 8000 }), 10000)) || "";
            if (/Prepare your blockchain key/i.test(text) && await page.locator("input[type=file]").count()) {
                await this.prepareKey(page);
                end = Date.now() + 180000;
                acted = Date.now();
                continue;
            }
            const dialogOpen = /are you sure|confirm|verification code|New Egypt ACI Envelope|Send documents/i.test(text);
            const now = drafts(text);
            const left = draftsBefore !== null && now !== null && now < draftsBefore && !dialogOpen;
            if (left || (Date.now() - acted > 8000 && !dialogOpen && !(await this.sendButton(page, acid, true, 8000)))) {
                this.log("CargoX: الـ envelope خرج من Drafts، بتأكد من Sent");
                const sent = await this.verifySent(page, acid);
                const status = { status: "transferred", at: new Date().toISOString(), account: this.account ? this.account.email : "", files: sent.files, cargoxState: sent.state };
                fs.writeFileSync(path.join(docsRoot, acid, "cargox.json"), JSON.stringify(status, null, 1));
                markHistory(acid, "cargox", "Transfer", { files: sent.files });
                this.log("CargoX: اتبعت ✓ " + sent.files + " مرفقات في Sent" + (sent.state ? " (" + sent.state + ")" : ""));
                return { ok: true, ...status };
            }
            if (/verification code/i.test(text)) {
                const input = page.locator("input:visible[type=number], input:visible[autocomplete=one-time-code], input:visible[type=text]").last();
                const answer = await this.ask("otp", "");
                await input.fill(String(answer.otp).replace(/\D/g, ""));
                const verify = page.locator("button:visible").filter({ hasText: /^(Verify|Confirm|Submit|Transfer)$/i }).last();
                if (await verify.count()) await verify.click(); else await input.press("Enter");
                acted = Date.now();
                continue;
            }
            if (/are you sure|confirm|Send documents/i.test(text)) {
                const next = page.locator("button:visible").filter({ hasText: /^\s*Next\s*$/i }).last();
                const confirm = (await next.count()) ? next : page.locator("button:visible").filter({ hasText: /^\s*(Confirm|Transfer|Yes|Send|Sign|Sign and send|Send documents)\s*$/i }).last();
                if (await confirm.count()) {
                    this.log("CargoX: تأكيد الإرسال (" + (await confirm.innerText()).trim() + ")");
                    await confirm.click({ timeout: 5000 }).catch(() => {});
                    acted = Date.now();
                }
            }
        }
        throw new CargoXError("الـ Transfer ماخلصش في 3 دقايق");
    }
}

module.exports = { CargoXSender, CargoXError };
