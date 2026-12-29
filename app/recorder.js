const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "cases");

const isOn = () => process.env.ACID_RECORD === "1";

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

const safe = text => String(text).replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60);

async function mark(page, selector) {
    if (!selector)
        return false;

    const locator = typeof selector === "string" ? page.locator(selector).first() : selector.first();
    const handle = await locator.elementHandle({ timeout: 2000 }).catch(() => null);
    if (!handle)
        return false;

    await handle.evaluate(e => {
        e.scrollIntoView({ block: "center" });
        e.dataset.recOutline = e.style.outline;
        e.style.outline = "3px solid #e53935";
        e.style.outlineOffset = "2px";
    }).catch(() => {});
    return handle;
}

async function unmark(handle) {
    if (!handle)
        return;

    await handle.evaluate(e => {
        e.style.outline = e.dataset.recOutline || "";
        e.style.outlineOffset = "";
    }).catch(() => {});
}

class CaseRecorder {
    constructor(name, enabled = isOn()) {
        this.enabled = enabled;
        this.name = name;
        this.dir = path.join(ROOT, safe(name) + "-" + stamp());
        this.steps = [];
        if (enabled)
            fs.mkdirSync(this.dir, { recursive: true });
    }

    async step(page, title, options = {}) {
        if (!this.enabled)
            return;

        const n = this.steps.length + 1;
        const shot = String(n).padStart(2, "0") + "-" + safe(title) + ".png";
        const handle = await mark(page, options.target);
        await page.screenshot({ path: path.join(this.dir, shot) }).catch(() => {});
        await unmark(handle);
        this.steps.push({ n, title, action: options.action || "", fields: options.fields || {}, note: options.note || "", shot, at: new Date().toISOString() });
        this.save();
    }

    async error(page, error, title = "Error") {
        if (!this.enabled)
            return errorShot(page, error, this.name);

        const n = this.steps.length + 1;
        const shot = String(n).padStart(2, "0") + "-ERROR.png";
        await page.screenshot({ path: path.join(this.dir, shot) }).catch(() => {});
        this.steps.push({ n, title, action: "error", fields: {}, note: String(error && error.message || error), shot, at: new Date().toISOString(), error: true });
        this.save();
    }

    save() {
        fs.writeFileSync(path.join(this.dir, "steps.json"), JSON.stringify({ name: this.name, steps: this.steps }, null, 1));
        fs.writeFileSync(path.join(this.dir, "index.html"), storyboard(this.name, this.steps));
    }
}

async function errorShot(page, error, context = "run") {
    if (!isOn())
        return "";

    const dir = path.join(ROOT, "errors");
    fs.mkdirSync(dir, { recursive: true });
    const base = stamp() + "-" + safe(context);
    await page.screenshot({ path: path.join(dir, base + ".png") }).catch(() => {});
    fs.writeFileSync(path.join(dir, base + ".txt"), String(error && error.stack || error));
    return path.join(dir, base + ".png");
}

const escape = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function storyboard(name, steps) {
    const cards = steps.map(s => {
        const fields = Object.entries(s.fields).map(([k, v]) => "<tr><td>" + escape(k) + "</td><td>" + escape(v) + "</td></tr>").join("");
        return "<section class='" + (s.error ? "err" : "") + "'><h2>" + s.n + ". " + escape(s.title) + "</h2>"
            + (s.action ? "<p class='act'>" + escape(s.action) + "</p>" : "")
            + (fields ? "<table>" + fields + "</table>" : "")
            + (s.note ? "<p class='note'>" + escape(s.note) + "</p>" : "")
            + "<img src='" + encodeURIComponent(s.shot) + "'></section>";
    }).join("");
    return "<!doctype html><html dir='rtl' lang='ar'><meta charset='utf-8'><title>" + escape(name) + "</title><style>"
        + "body{font-family:Segoe UI,Tahoma,sans-serif;background:#f4f5f7;color:#222;margin:0;padding:24px}"
        + "h1{margin:0 0 20px}section{background:#fff;border-radius:10px;padding:16px;margin:0 auto 20px;max-width:1200px;box-shadow:0 1px 4px #0002}"
        + "section.err{border:2px solid #e53935}h2{margin:0 0 8px;font-size:18px}.act{color:#1565c0;margin:4px 0}.note{color:#666}"
        + "table{border-collapse:collapse;margin:8px 0}td{border:1px solid #ddd;padding:4px 10px}td:first-child{background:#fafafa;font-weight:600}"
        + "img{width:100%;border:1px solid #ddd;border-radius:6px;margin-top:8px}</style><h1>" + escape(name) + "</h1>" + cards + "</html>";
}

module.exports = { CaseRecorder, errorShot, isOn, ROOT };
