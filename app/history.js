const fs = require("fs");
const path = require("path");
const { docsRoot } = require("./docs-generator");

const STAGES = [
    { key: "aci", title: "إصدار ACID", steps: ["إصدار ACID", "مستندات CargoX"] },
    { key: "cargox", title: "CargoX", steps: ["envelope", "رفع المرفقات", "Seal", "Transfer"] },
    { key: "c46", title: "46", steps: ["بيانات المرفقات", "المحددات وموقع التسليم والقيمة", "تعديل بيانات الأصناف", "التوقيع", "إنهاء التوقيع و المراجعة", "بدء الإجراءات الجمركية"] },
];

const progressFile = (acid, key) => path.join(docsRoot, acid, key === "c46" ? "c46-progress.json" : key + "-progress.json");

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function mark(acid, key, step, values) {
    const file = progressFile(acid, key);
    const data = { steps: {}, signed: [], ...readJson(file, {}) };
    data.steps[step] = { at: new Date().toISOString(), values: values || {} };
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
}

function summary(acid) {
    const dir = path.join(docsRoot, acid);
    const info = readJson(path.join(dir, "data.json"), null);
    const cargox = readJson(path.join(dir, "cargox.json"), null);
    const c46 = readJson(path.join(dir, "c46.json"), null);
    const progress = {
        aci: { steps: info ? { "إصدار ACID": { at: info.invoice && info.invoice.date || "" }, "مستندات CargoX": { at: "" } } : {} },
        cargox: readJson(progressFile(acid, "cargox"), { steps: {} }),
        c46: readJson(progressFile(acid, "c46"), { steps: {}, signed: [] }),
    };
    if (cargox) for (const step of STAGES[1].steps) progress.cargox.steps[step] = progress.cargox.steps[step] || { at: cargox.at };
    if (c46) for (const step of STAGES[2].steps) progress.c46.steps[step] = progress.c46.steps[step] || { at: c46.at };
    const stages = STAGES.map(stage => {
        const steps = stage.steps.map(name => ({ name, done: !!(progress[stage.key].steps || {})[name], at: ((progress[stage.key].steps || {})[name] || {}).at || "" }));
        const doneCount = steps.filter(s => s.done).length;
        const finished = stage.key === "aci" ? !!info : stage.key === "cargox" ? !!cargox : !!c46;
        return { key: stage.key, title: stage.title, finished, done: finished ? steps.length : doneCount, total: steps.length, steps, next: finished ? "" : (steps.find(s => !s.done) || {}).name || "" };
    });
    if (progress.c46.signed && progress.c46.signed.length) stages[2].signed = progress.c46.signed;
    if (info && info.env === "local") {
        stages[0].steps[1].name = "المستندات";
        Object.assign(stages[1], { title: "المستندات", steps: [{ name: "رفع المستندات", done: !!cargox, at: (cargox || {}).at || "" }], done: cargox ? 1 : 0, total: 1, next: cargox ? "" : "رفع المستندات" });
    }
    const current = stages.find(s => !s.finished);
    return { acid, stages, current: current ? current.key : "done", number46: c46 ? c46.number : "" };
}

module.exports = { STAGES, mark, summary };
