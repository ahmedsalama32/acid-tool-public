const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const TEMPLATE = path.join(__dirname, "templates", "invoice-template.xlsx");
const TAR = fs.existsSync("C:/Windows/System32/tar.exe") ? "C:/Windows/System32/tar.exe" : "tar";
const docsRoot = path.join(__dirname, "..", "docs");

function docFolders() {
    fs.mkdirSync(docsRoot, { recursive: true });
    return fs.readdirSync(docsRoot);
}
docFolders();

const pad = n => String(n).padStart(2, "0");
const destName = code => ({ EGALY: "Alexandria", EGCAI: "Cairo", EGSOK: "Sokhna", EGPSD: "Port Said", EGDAM: "Damietta" })[code] || code;
const ascii = s => /^[\x20-\x7E]*$/.test(s || "");
const money = n => Number(n).toFixed(2);
const countryName = (name, code) => ascii(name) && name ? String(name).toUpperCase() : (code ? new Intl.DisplayNames(["en"], { type: "region" }).of(String(code).toUpperCase()).toUpperCase() : "");
const shortDate = d => String(d).slice(0, 10);
const ITEM_DESCRIPTION = "Industrial Test Goods";

function docInfo(body, plan, acid) {
    const importer = body.importer;
    const exporter = body.foreign_organizations[0];
    const invoice = exporter.invoices[0];
    const items = plan.items.map((it, k) => ({ line: k + 1, tariff: it.tariff, qty: Number(it.value), unitPrice: 1, total: Number(it.value) }));
    return {
        acid,
        importer: {
            name: importer.name,
            nameLatin: ascii(importer.name) ? importer.name : "EGYPTIAN IMPORTER - TAX ID " + importer.tax_number,
            tax: importer.tax_number,
            address: ascii(importer.address) ? importer.address : "EGYPT",
            addressLocal: importer.address,
            phone: importer.phone,
            cityCode: importer.city_code || "EGALY",
        },
        exporter: {
            name: exporter.name,
            reg: exporter.identifier_number || exporter.reg_number || exporter.vat_number,
            regType: exporter.identifier_type === 1 ? "VAT Number" : "Registration Number",
            address: [exporter.address, exporter.city].filter(Boolean).join(", "),
            city: exporter.city || "",
            countryCode: exporter.country_code,
            country: countryName(exporter.country, exporter.country_code),
            phone: exporter.phone || "",
            email: (exporter.contact && exporter.contact.email) || "",
            contact: (exporter.contact && exporter.contact.name) || "",
        },
        invoice: {
            number: invoice.invoice_number,
            date: invoice.invoice_date,
            po: invoice.purchase_order,
            poDate: invoice.purchase_order_date,
            currency: "USD",
            incoterm: "FOB",
            originPort: invoice.shipment_port_code,
            originPortName: (invoice.shipment_port && invoice.shipment_port.name) || invoice.shipment_port_code,
            destPort: body.destination_port,
            departure: body.estimated_departure_time,
        },
        items,
        transport: body.mode_of_transport === 4 ? "air" : "sea",
        total: items.reduce((s, i) => s + i.total, 0),
        origin: "CN",
    };
}

// ---------------- Excel ----------------
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function colNum(c) { return c.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0); }

function shiftRows(xml, from, by) {
    if (!by) return xml;
    const fix = (col, row) => col + (Number(row) >= from ? Number(row) + by : row);
    xml = xml.replace(/<row r="(\d+)"/g, (a, r) => '<row r="' + (Number(r) >= from ? Number(r) + by : r) + '"');
    xml = xml.replace(/ r="([A-Z]+)(\d+)"/g, (a, c, r) => ' r="' + fix(c, r) + '"');
    xml = xml.replace(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g, (a, c1, r1, c2, r2) => '<mergeCell ref="' + fix(c1, r1) + ":" + fix(c2, r2) + '"');
    xml = xml.replace(/sqref="([^"]+)"/g, (a, refs) => 'sqref="' + refs.replace(/([A-Z]+)(\d+)/g, (m, c, r) => fix(c, r)) + '"');
    return xml;
}

function buildExcel(info, file) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "acid-xlsx-"));
    try {
        execFileSync(TAR, ["-xf", TEMPLATE, "-C", work]);
        const sheetPath = path.join(work, "xl/worksheets/sheet1.xml");
        let sheet = fs.readFileSync(sheetPath, "utf8");
        const extra = info.items.length - 1;
        const itemRow = sheet.match(/<row r="16"[\s\S]*?<\/row>/)[0];
        sheet = shiftRows(sheet, 17, extra);
        if (extra > 0) {
            const copies = [];
            for (let k = 1; k <= extra; k++) copies.push(itemRow.replace(/<row r="16"/, '<row r="' + (16 + k) + '"').replace(/ r="([A-Z]+)16"/g, ' r="$1' + (16 + k) + '"'));
            sheet = sheet.replace(itemRow, itemRow + copies.join(""));
        }
        const last = 16 + extra;
        const dateStyle = addDateStyle(work);

        const setCell = (ref, value) => {
            const re = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>([\\s\\S]*?)</c>)');
            const m = sheet.match(re);
            const isDate = value instanceof ExcelDate;
            const style = isDate ? ' s="' + dateStyle + '"' : m ? ((m[1].match(/ s="\d+"/) || [""])[0]) : "";
            if (isDate) value = value.serial;
            const xml = typeof value === "number"
                ? '<c r="' + ref + '"' + style + "><v>" + value + "</v></c>"
                : '<c r="' + ref + '"' + style + ' t="inlineStr"><is><t xml:space="preserve">' + esc(value) + "</t></is></c>";
            if (m) { sheet = sheet.replace(re, xml); return; }
            const row = ref.match(/\d+/)[0];
            const rowRe = new RegExp('(<row r="' + row + '"[^>]*>)([\\s\\S]*?)(</row>)');
            sheet = sheet.replace(rowRe, (all, open, inner, close) => {
                const cells = [...inner.matchAll(/<c r="([A-Z]+)\d+"[\s\S]*?(?:\/>|<\/c>)/g)];
                const after = cells.find(c => colNum(c[1]) > colNum(ref.replace(/\d+/, "")));
                return after ? open + inner.replace(after[0], xml + after[0]) + close : open + inner + xml + close;
            });
        };

        const inv = info.invoice, ex = info.exporter, im = info.importer;
        const cells = {
            B1: ex.name, D1: ex.address, F1: ex.reg, F2: info.exporterCityCode || "CNSHA", D3: (ex.city || "") + "/" + ex.country + ".",
            I2: ex.phone, I3: ex.phone, F3: "",
            C5: im.name, E5: ex.contact, F5: ex.email,
            E6: "", F6: "", I6: im.phone, I7: im.phone,
            C7: im.addressLocal, C8: im.tax, E8: info.acid,
            G8: inv.originPort, H8: inv.originPortName, G9: inv.destPort, H9: destName(inv.destPort) + "/EGYPT.",
            C9: inv.po, E9: new ExcelDate(inv.poDate), C10: inv.number, E10: new ExcelDate(inv.date),
            C11: inv.currency, E11: inv.incoterm, C12: "OPEN ACCOUNT",
            J14: info.items.length,
        };
        for (const it of info.items) {
            const r = 15 + it.line;
            Object.assign(cells, {
                ["A" + r]: it.line, ["B" + r]: inv.po, ["C" + r]: new ExcelDate(inv.poDate), ["D" + r]: "MODEL-" + it.line, ["E" + r]: "P-" + pad(it.line) + it.tariff.slice(0, 4),
                ["F" + r]: info.origin + "[" + ex.reg + " ]" + ex.name, ["G" + r]: "TEST BRAND", ["H" + r]: it.tariff, ["I" + r]: info.origin,
                ["J" + r]: ITEM_DESCRIPTION, ["K" + r]: it.qty, ["L" + r]: "KGM", ["M" + r]: "", ["N" + r]: it.unitPrice,
                ["O" + r]: it.qty + 5, ["P" + r]: it.qty, ["Q" + r]: "KGM", ["R" + r]: it.total,
            });
        }
        cells["E" + (17 + extra)] = String(info.items.length);
        cells["R" + (17 + extra)] = info.total;
        cells["R" + (18 + extra)] = 0;
        cells["R" + (19 + extra)] = 0;
        cells["R" + (20 + extra)] = 0;
        cells["R" + (21 + extra)] = info.total;
        for (const [ref, v] of Object.entries(cells)) setCell(ref, v);
        sheet = sheet.replace(/<dimension ref="A1:R\d+"/, '<dimension ref="A1:R' + (21 + extra) + '"');
        fs.writeFileSync(sheetPath, sheet);

        const tablePath = path.join(work, "xl/tables/table1.xml");
        fs.writeFileSync(tablePath, fs.readFileSync(tablePath, "utf8").replace(/ref="A15:R16"/g, 'ref="A15:R' + last + '"'));
        const wbPath = path.join(work, "xl/workbook.xml");
        let workbook = fs.readFileSync(wbPath, "utf8");
        for (const [name, cell] of [["FreightCost", "R18"], ["InsuranceCost", "R19"], ["OtherCosts", "R20"], ["TotalAmount", "R21"]]) {
            workbook = workbook.replace(new RegExp('(<definedName name="' + name + '"[^>]*>)[^<]*'), "$1Invoice!$$" + cell[0] + "$$" + cell.slice(1));
        }
        fs.writeFileSync(wbPath, workbook.replace(/(Invoice!\$[A-Z]+\$)(\d+)/g, (a, p, r) => p + (Number(r) >= 17 ? Number(r) + extra : r)));
        const commentsPath = path.join(work, "xl/comments1.xml");
        if (fs.existsSync(commentsPath)) fs.writeFileSync(commentsPath, fs.readFileSync(commentsPath, "utf8").replace(/ref="([A-Z]+)(\d+)"/g, (a, c, r) => 'ref="' + c + (Number(r) >= 17 ? Number(r) + extra : r) + '"'));

        trimLookups(work, new Set([info.exporterCityCode || "CNSHA", inv.originPort, inv.destPort]));
        fs.rmSync(path.join(work, "xl/calcChain.xml"), { force: true });
        for (const [rel, re] of [["[Content_Types].xml", /<Override[^>]*calcChain[^>]*\/>/], ["xl/_rels/workbook.xml.rels", /<Relationship[^>]*calcChain[^>]*\/>/]]) {
            const p = path.join(work, rel);
            fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(re, ""));
        }
        fs.rmSync(file, { force: true });
        execFileSync(TAR, ["--format", "zip", "-c", "-f", file, "-C", work, ...fs.readdirSync(work)]);
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

class ExcelDate {
    constructor(isoDate) {
        const [y, m, d] = String(isoDate).slice(0, 10).split("-").map(Number);
        this.serial = (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
    }
}

function addDateStyle(work) {
    const stylesPath = path.join(work, "xl/styles.xml");
    let styles = fs.readFileSync(stylesPath, "utf8");
    const count = Number(styles.match(/<cellXfs count="(\d+)"/)[1]);
    styles = styles
        .replace(/<cellXfs count="\d+"/, '<cellXfs count="' + (count + 1) + '"')
        .replace("</cellXfs>", '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>');
    fs.writeFileSync(stylesPath, styles);
    return count;
}

function trimLookups(work, keep) {
    const ssPath = path.join(work, "xl/sharedStrings.xml");
    const ssXml = fs.readFileSync(ssPath, "utf8");
    const items = [...ssXml.matchAll(/<si>[\s\S]*?<\/si>/g)].map(m => m[0]);
    const text = i => [...items[i].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join("");

    const cityPath = path.join(work, "xl/worksheets/sheet4.xml");
    let city = fs.readFileSync(cityPath, "utf8");
    const rows = [...city.matchAll(/<row r="(\d+)"[\s\S]*?<\/row>/g)];
    const kept = rows.filter(r => {
        if (r[1] === "1") return true;
        const a = r[0].match(/<c r="A\d+"[^>]*t="s"[^>]*><v>(\d+)<\/v>/);
        return a && keep.has(text(Number(a[1])));
    }).map((r, i) => r[0].replace(new RegExp('r="([A-Z]+)' + r[1] + '"', "g"), 'r="$1' + (i + 1) + '"').replace(/<row r="\d+"/, '<row r="' + (i + 1) + '"'));
    city = city.replace(/<sheetData>[\s\S]*<\/sheetData>/, "<sheetData>" + kept.join("") + "</sheetData>").replace(/<dimension ref="[^"]+"/, '<dimension ref="A1:C' + kept.length + '"');
    fs.writeFileSync(cityPath, city);
    const t4 = path.join(work, "xl/tables/table4.xml");
    fs.writeFileSync(t4, fs.readFileSync(t4, "utf8").replace(/ref="A1:C\d+"/g, 'ref="A1:C' + kept.length + '"'));

    const sheets = fs.readdirSync(path.join(work, "xl/worksheets")).filter(f => f.endsWith(".xml")).map(f => path.join(work, "xl/worksheets", f));
    const map = new Map();
    const re = /(<c r="[A-Z]+\d+"[^>]*t="s"[^>]*><v>)(\d+)(<\/v>)/g;
    for (const f of sheets) for (const m of fs.readFileSync(f, "utf8").matchAll(re)) if (!map.has(m[2])) map.set(m[2], map.size);
    for (const f of sheets) fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(re, (a, b, i, c) => b + map.get(i) + c));
    const list = [...map.keys()].map(i => items[Number(i)]);
    fs.writeFileSync(ssPath, ssXml.replace(/<sst[^>]*>[\s\S]*<\/sst>/, all => all.match(/<sst[^>]*>/)[0].replace(/count="\d+"/, 'count="' + list.length + '"').replace(/uniqueCount="\d+"/, 'uniqueCount="' + list.length + '"') + list.join("") + "</sst>"));
}

// ---------------- PDF ----------------
class Pdf {
    constructor() { this.pages = []; this.page(); }
    page() { this.ops = []; this.pages.push(this.ops); }
    text(x, y, s, size = 9, bold = false) {
        s = String(s).replace(/[^\x20-\x7E]/g, "?").replace(/[\\()]/g, "\\$&");
        this.ops.push("BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + x + " " + (792 - y) + " Td (" + s + ") Tj ET");
    }
    lines(x, y, list, size = 9, gap = 3) { list.forEach((l, i) => this.text(x, y + i * (size + gap), l, size)); return y + list.length * (size + gap); }
    rect(x, y, w, h, fill) { this.ops.push((fill ? fill + " rg " : "") + x + " " + (792 - y - h) + " " + w + " " + h + " re " + (fill ? "f" : "S")); }
    line(x1, y1, x2, y2) { this.ops.push(x1 + " " + (792 - y1) + " m " + x2 + " " + (792 - y2) + " l S"); }
    save(file) {
        const objs = ["<< /Type /Catalog /Pages 2 0 R >>", null, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"];
        const kids = [];
        for (const ops of this.pages) {
            const stream = "0.5 w 0 g 0 G\n" + ops.join("\n");
            objs.push("<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream");
            objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents " + objs.length + " 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>");
            kids.push(objs.length);
        }
        objs[1] = "<< /Type /Pages /Kids [" + kids.map(k => k + " 0 R").join(" ") + "] /Count " + kids.length + " >>";
        let s = "%PDF-1.4\n";
        const off = [];
        objs.forEach((o, i) => { off.push(Buffer.byteLength(s)); s += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
        const x = Buffer.byteLength(s);
        s += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + off.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("") + "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + x + "\n%%EOF\n";
        fs.writeFileSync(file, s, "latin1");
    }
}

function buildInvoicePdf(info, file) {
    const p = new Pdf();
    const inv = info.invoice, ex = info.exporter, im = info.importer;
    p.text(220, 50, "Commercial Invoice", 22, true);
    p.text(510, 50, "Page 1 of 1", 9);
    p.text(40, 85, "Vendor/Exporter:", 10, true);
    p.lines(40, 98, [ex.name, ex.address, ex.country, ex.phone ? "Tel: " + ex.phone : ""], 9);
    p.lines(340, 85, ["Invoice Number : " + inv.number, "Invoice Date : " + shortDate(inv.date), "Order Number : " + inv.po, "Customer PO : " + inv.po, "PO Date : " + shortDate(inv.poDate)], 10, 4);

    p.rect(40, 160, 532, 190);
    p.line(306, 160, 306, 350);
    p.line(40, 176, 572, 176);
    p.line(40, 255, 572, 255);
    p.line(40, 271, 572, 271);
    p.text(45, 172, "Consignee:", 9, true);
    p.text(311, 172, "Shipping Information", 9, true);
    p.lines(45, 190, [im.nameLatin, im.address, "TAX NO : " + im.tax], 8);
    p.lines(311, 190, ["Incoterms: " + inv.incoterm + ", " + inv.originPortName, "Shipping Type: " + (info.transport === "air" ? "Air" : "Ocean"), "Loading Point: " + inv.originPortName + " (" + inv.originPort + ")", "Unloading Point: " + destName(inv.destPort).toUpperCase() + ", EG (" + inv.destPort + ")", "Net Weight: " + info.total + " KG", "Gross Weight: " + info.items.reduce((s, it) => s + it.qty + 5, 0) + " KG"], 8);
    p.text(45, 267, "Bill-To:", 9, true);
    p.text(311, 267, "Payment Information", 9, true);
    p.lines(45, 285, [im.nameLatin, im.address, "TAX NO : " + im.tax], 8);
    p.lines(311, 285, ["Payment Terms: Open Account", "Currency: " + inv.currency], 8);

    p.rect(40, 360, 532, 95);
    p.lines(45, 378, [
        "ACID: " + info.acid,
        "Egyptian Importer Tax ID: " + im.tax,
        "Foreign Exporter Registration Type: " + ex.regType,
        "Foreign Exporter ID: " + ex.reg,
        "Foreign Exporter Country: " + ex.country,
        "Foreign Exporter Country Code: " + ex.countryCode,
    ], 10, 3);

    let y = 470;
    const cols = [[45, "No."], [75, "Material/Description"], [235, "HS Code"], [300, "Origin"], [340, "Quantity"], [400, "Gross Wt"], [460, "Unit Price"], [525, "Amount"]];
    p.rect(40, y, 532, 18);
    cols.forEach(([x, t]) => p.text(x, y + 12, t, 9, true));
    y += 32;
    for (const it of info.items) {
        p.text(45, y, String(it.line), 9);
        p.text(75, y, ITEM_DESCRIPTION, 9);
        p.text(235, y, it.tariff, 9);
        p.text(300, y, info.origin, 9);
        p.text(340, y, it.qty + " KG", 9);
        p.text(400, y, (it.qty + 5) + " KG", 9);
        p.text(460, y, money(it.unitPrice), 9);
        p.text(525, y, money(it.total), 9);
        y += 16;
        if (y > 690) { p.page(); y = 60; }
    }
    y += 10;
    p.line(380, y, 572, y);
    y += 16;
    for (const [label, value, bold] of [["Subtotal", info.total], ["Freight", 0], ["Insurance Charges", 0], ["Total Amount (" + inv.currency + ")", info.total, true]]) {
        p.text(380, y, label, 9, !!bold);
        p.text(525, y, money(value), 9, !!bold);
        y += 15;
    }
    y += 20;
    p.text(40, y, "We certify this invoice is true and correct and that the merchandise described is of " + ex.country + " Origin.", 9);
    p.text(40, y + 30, "Authorized Signature: " + ex.name, 9);
    p.save(file);
}

function buildBlPdf(info, file) {
    const p = new Pdf();
    const inv = info.invoice, ex = info.exporter, im = info.importer;
    const air = info.transport === "air";
    const bl = (air ? "AWB" : "BL") + info.acid;
    const dest = destName(inv.destPort).toUpperCase();
    p.text(40, 45, air ? "TEST AIR CARGO" : "OCEAN CONTAINER LINE", 16, true);
    p.text(470, 45, air ? "AIR WAYBILL" : "SEA WAYBILL", 13, true);
    p.text(300, 60, "COPY NON NEGOTIABLE", 9);
    p.rect(40, 70, 532, 330);
    p.line(306, 70, 306, 330);
    for (const yy of [150, 230, 290, 310, 330]) p.line(40, yy, 572, yy);
    p.text(45, 80, "SHIPPER/EXPORTER (COMPLETE NAME AND ADDRESS)", 7, true);
    p.lines(45, 94, [ex.name, ex.address, ex.country], 9);
    p.text(311, 80, air ? "AIR WAYBILL NO." : "BOOKING NO. / SEA WAYBILL NO.", 7, true);
    p.lines(311, 94, [(air ? "" : "BK" + info.acid.slice(-8) + "   /   ") + bl, "EXPORT REFERENCES", "EG EXP REG# " + ex.countryCode + "-" + ex.reg], 9);
    p.text(45, 160, "CONSIGNEE (COMPLETE NAME AND ADDRESS)", 7, true);
    p.lines(45, 174, [im.nameLatin, im.address, "EGYPT TAX REGISTRATION NO.: " + im.tax], 9);
    p.text(311, 160, "ALSO NOTIFY PARTY-ROUTING & INSTRUCTIONS", 7, true);
    p.lines(311, 174, ["ACID# " + info.acid, "EGYPTIAN IMPORTER TAX ID: " + im.tax, "FOREIGN EXPORTER ID: " + ex.reg], 9);
    p.text(45, 240, "NOTIFY PARTY", 7, true);
    p.lines(45, 254, [im.nameLatin, "TAX ID: " + im.tax], 9);
    p.text(311, 240, air ? "AIRPORT OF DEPARTURE" : "PLACE OF RECEIPT / PORT OF LOADING", 7, true);
    p.text(311, 256, inv.originPortName.toUpperCase() + " (" + inv.originPort + ")", 9);
    p.text(45, 300, air ? "FLIGHT: TS 001 / " + shortDate(inv.departure.slice(0, 10)) : "VESSEL/VOYAGE: TEST VESSEL 001E", 9);
    p.text(311, 300, (air ? "AIRPORT OF DESTINATION: " : "PORT OF DISCHARGE: ") + dest + " (" + inv.destPort + ")", 9);
    p.text(45, 322, "PLACE OF DELIVERY: " + dest, 9);
    p.text(311, 322, air ? "HANDLING: GENERAL CARGO" : "TYPE OF MOVEMENT: FCL / FCL", 9);
    p.text(160, 342, "PARTICULARS DECLARED BY SHIPPER BUT NOT ACKNOWLEDGED BY THE CARRIER", 8, true);
    let y = 360;
    p.text(45, y, info.items.length + " PALLETS", 9);
    p.text(150, y, "DESCRIPTION OF GOODS: " + ITEM_DESCRIPTION.toUpperCase(), 9);
    y += 13;
    for (const it of info.items) { p.text(150, y, "HS " + it.tariff + "   N.W. " + it.qty + " KGS", 9); y += 13; }
    p.lines(150, y + 4, ["ACID: " + info.acid, "IMPORTER TAXATION NUMBER: " + im.tax], 9);
    p.text(450, 360, "G.W. " + (info.total + 5 * info.items.length) + " KGS", 9);
    y = Math.max(y + 40, 420);
    p.lines(40, y, air
        ? ["AIR FREIGHT PREPAID", "EXECUTED ON: " + shortDate(inv.departure.slice(0, 10)), "AWB NO.: " + bl, "SIGNED AS CARRIER"]
        : ["OCEAN FREIGHT PREPAID", "DATE LADEN ON BOARD: " + shortDate(inv.departure.slice(0, 10)), "B/L NO.: " + bl, "SIGNED AS CARRIER"], 9, 5);
    p.save(file);
}

function generateDocs(info, outDir) {
    outDir = outDir || path.join(docsRoot, info.acid);
    fs.mkdirSync(outDir, { recursive: true });
    info.exporter.country = countryName(info.exporter.country, info.exporter.countryCode);
    const files = {
        invoicePdf: path.join(outDir, "INV_" + info.acid + ".pdf"),
        invoiceExcel: path.join(outDir, "INV_" + info.acid + ".xlsx"),
        billOfLading: path.join(outDir, (info.transport === "air" ? "AWB_" : "BLC_") + info.acid + ".pdf"),
    };
    buildExcel(info, files.invoiceExcel);
    buildInvoicePdf(info, files.invoicePdf);
    buildBlPdf(info, files.billOfLading);
    fs.writeFileSync(path.join(outDir, "data.json"), JSON.stringify(info, null, 1));
    return { dir: outDir, files };
}

module.exports = { generateDocs, docInfo, docsRoot, docFolders };

if (require.main === module) {
    const input = process.argv[2];
    if (!input) { console.log("usage: node docs-generator.js <data.json>"); process.exit(1); }
    const info = JSON.parse(fs.readFileSync(input, "utf8"));
    console.log(JSON.stringify(generateDocs(info, process.argv[3]), null, 1));
}
