const { mark: markHistory } = require("./history");
const fs = require("fs");
const path = require("path");
const { docsRoot } = require("./docs-generator");

const GATEWAY = "http://192.168.2.100/SupplyChainGW/api/";
const CARGOX_PARTY = 383;
const PEUGEOT = "89a712ea-740f-4678-a369-2bcd2fec4e1f";
const PDF = 3;

// The Excel invoice is what fills the items of the request: without it the 46 has no "تعديل بيانات الأصناف".
// It is read, not kept as an attachment, so only the PDFs can be looked up after they are sent.
// "stored" is the type code a PDF is kept under.
const ITEMS_FILE = { match: /^INV_.*\.xlsx$/i, type: "INV", mime: "MicrosoftExcel", label: "فاتورة الـ Excel (الأصناف)" };
const DOCUMENTS = [
    { match: /^INV_.*\.pdf$/i, type: "INV", stored: 64, label: "الفاتورة" },
    { match: /^(BLC|AWB)_.*\.pdf$/i, type: "BLC", airType: "AWBC", stored: 63, label: "البوليصة" },
];

class LocalDocumentsError extends Error {
    constructor(message, details) {
        super(message);
        this.details = details || [];
    }
}

class LocalDocuments {
    constructor(log) {
        this.log = log;
        this.running = false;
        this.cancelled = false;
        this.current = "";
    }

    cancel() {
        this.cancelled = true;
    }

    async call(route, options) {
        let response;
        try { response = await fetch(GATEWAY + route, { method: "POST", signal: AbortSignal.timeout(150000), ...options }); }
        catch (e) { throw new LocalDocumentsError("سيرفر Local مش بيرد (192.168.2.100). اتأكد إنك على شبكة الشغل", [e.message]); }
        const text = await response.text();
        if (!response.ok) throw new LocalDocumentsError("سيرفر Local رفض الطلب (HTTP " + response.status + ")", [text.slice(0, 300)]);
        try { return JSON.parse(text); }
        catch { throw new LocalDocumentsError("رد غير مفهوم من سيرفر Local", [text.slice(0, 300)]); }
    }

    async storedDocuments(acid) {
        const list = await this.call("documentattachments/GetAciDocumentAttachments", {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ACIDNumber: acid, ViaPartyId: CARGOX_PARTY }),
        });
        const mine = (list || []).filter(a => a.Active === 1 && a.MimeTypeCode === PDF && a.AciDeclaration && a.AciDeclaration.Code === acid);
        return new Set(mine.map(a => a.AciAttachmentType && a.AciAttachmentType.Code));
    }

    senderId(data) {
        const exporter = data.exporter || {};
        if (exporter.networkId) return exporter.networkId;
        if (exporter.name === "AUTOMOBILES PEUGEOT") return PEUGEOT;
        throw new LocalDocumentsError("مش لاقي رقم المصدّر " + (exporter.name || "") + " في CargoX");
    }

    async upload(acid, sender, document, file) {
        const form = new FormData();
        form.append("AttachmentContent", new Blob([fs.readFileSync(file)], { type: document.mime ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf" }), path.basename(file));
        const fields = { AttachmentTypeCode: document.type, AttachmentMIMETypeCode: document.mime || "pdf", ACID: acid, AciDocumentProviderCode: "CargoX", AciDocumentSenderSupplyChainId: sender };
        for (const [name, value] of Object.entries(fields)) form.append(name, JSON.stringify(value));
        const answer = await this.call("documents/PostACIDocument", { body: form });
        const refused = (answer.Result || []).map(r => r && r.Value).find(v => v && v.IsSuccess === false);
        if (!answer.IsSuccess || refused) {
            const reason = refused && refused.ErrorMessage || answer.Error && answer.Error.Message || "من غير سبب";
            throw new LocalDocumentsError("نافذة رفضت " + document.label, [reason]);
        }
    }

    async sendOne(acid) {
        const dir = path.join(docsRoot, acid);
        const data = JSON.parse(fs.readFileSync(path.join(dir, "data.json"), "utf8"));
        const names = fs.readdirSync(dir);
        const files = [ITEMS_FILE, ...DOCUMENTS].map(d => ({ ...d, name: names.find(n => d.match.test(n)), type: data.transport === "air" && d.airType || d.type }));
        const missing = files.filter(d => !d.name);
        if (missing.length) throw new LocalDocumentsError("ناقص في فولدر المستندات: " + missing.map(d => d.label).join(" و"));
        const sender = this.senderId(data);

        const statusFile = path.join(dir, "cargox.json");
        const itemsSent = fs.existsSync(statusFile) && JSON.parse(fs.readFileSync(statusFile, "utf8")).items === true;
        const before = await this.storedDocuments(acid);
        for (const document of files) {
            if (document === files[0] ? itemsSent : before.has(document.stored)) { this.log(document.label + " موجودة على نافذة من قبل كده"); continue; }
            if (this.cancelled) throw new LocalDocumentsError("اتلغى");
            this.log("برفع " + document.label);
            await this.upload(acid, sender, document, path.join(dir, document.name));
        }
        const after = await this.storedDocuments(acid);
        const lost = files.filter(d => d.stored && !after.has(d.stored));
        if (lost.length) throw new LocalDocumentsError("نافذة ردت بنجاح بس مسجّلتش: " + lost.map(d => d.label).join(" و"));

        const status = { status: "transferred", at: new Date().toISOString(), env: "local", account: "", items: true, files: files.length };
        fs.writeFileSync(statusFile, JSON.stringify(status, null, 1));
        markHistory(acid, "cargox", "Transfer", { files: files.length });
        this.log("اتسجّلوا على نافذة ✓ " + files.length + " مستندات");
        return { ok: true, ...status };
    }

    async sendMany(acids, onResult) {
        if (this.running) throw new LocalDocumentsError("فيه رفع مستندات شغال دلوقتي، استنى لما يخلص");
        this.running = true;
        this.cancelled = false;
        try {
            for (const acid of acids) {
                this.current = acid;
                try {
                    if (this.cancelled) throw new LocalDocumentsError("اتلغى");
                    onResult({ acid, ok: true, result: await this.sendOne(acid) });
                }
                catch (error) { onResult({ acid, ok: false, error }); }
            }
        }
        finally {
            this.running = false;
            this.current = "";
        }
    }
}

module.exports = { LocalDocuments };
