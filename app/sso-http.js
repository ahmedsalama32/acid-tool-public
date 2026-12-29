const PORTAL = "https://sandbox.nafeza.gov.eg";
const SSO_HOST = "sso-sandbox.nafeza.gov.eg";

function attribute(tag, name) {
    const match = tag.match(new RegExp("\\s" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
    if (!match) return "";
    const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
    return String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#x2F;/gi, "/").replace(/&#39;/g, "'");
}

function formsOf(html, pageUrl) {
    const forms = [];
    const pattern = /<form\b[^>]*>[\s\S]*?<\/form>/gi;
    for (const block of String(html || "").match(pattern) || []) {
        const open = block.match(/<form\b[^>]*>/i)[0];
        const inputs = (block.match(/<input\b[^>]*>/gi) || []).map(tag => ({ name: attribute(tag, "name"), type: (attribute(tag, "type") || "text").toLowerCase(), value: attribute(tag, "value") }));
        forms.push({ action: new URL(attribute(open, "action") || pageUrl, pageUrl).href, method: (attribute(open, "method") || "get").toLowerCase(), inputs });
    }
    return forms;
}

function fill(form, user, pass) {
    const fields = {};
    let usedPassword = false;
    for (const input of form.inputs) {
        if (!input.name) continue;
        if (input.type === "password") { fields[input.name] = pass; usedPassword = true; continue; }
        if (input.type === "submit" || input.type === "button" || input.type === "checkbox" || input.type === "radio") continue;
        if (input.type === "hidden") { fields[input.name] = input.value; continue; }
        fields[input.name] = user;
    }
    return { fields, usedPassword };
}

async function ssoByRequests(context, user, pass, log) {
    const api = context.request;
    const csrf = await api.get(PORTAL + "/api/auth/csrf", { timeout: 15000 });
    const token = (await csrf.json()).csrfToken;
    if (!token) throw new Error("no csrf token");
    const started = await api.post(PORTAL + "/api/auth/signin/SSO", { form: { csrfToken: token, callbackUrl: PORTAL + "/ar/aci", json: "true" }, timeout: 15000 });
    const target = String((await started.json()).url || "");
    if (!target.includes(SSO_HOST)) throw new Error("no sso url");

    let response = await api.get(target, { timeout: 30000 });
    let passwordSent = false;
    for (let round = 0; round < 5 && response.url().includes(SSO_HOST); round++) {
        const forms = formsOf(await response.text(), response.url()).filter(f => f.method === "post" && !/abort|cancel/i.test(f.action));
        const form = forms.find(f => f.inputs.some(i => i.type === "password")) || forms[0];
        if (!form) throw new Error("no sso form at " + response.url().slice(0, 80));
        const filled = fill(form, user, pass);
        if (filled.usedPassword && passwordSent) throw new Error("sso asked for the password twice");
        passwordSent = passwordSent || filled.usedPassword;
        log(filled.usedPassword ? "SSO: تم إدخال المستخدم" : "SSO: تأكيد الصلاحيات");
        response = await api.post(form.action, { form: filled.fields, timeout: 30000 });
    }
    if (!response.url().startsWith(PORTAL + "/") || /\/login|\/error\/|\/api\/auth\/(error|signin)/.test(response.url()))
        throw new Error("sso ended at " + response.url().slice(0, 100));
}

async function hasPortalSession(context) {
    const response = await context.request.get(PORTAL + "/api/auth/session", { timeout: 10000 });
    const session = await response.json().catch(() => ({}));
    return !!(session && session.user);
}

module.exports = { ssoByRequests, hasPortalSession, formsOf };
