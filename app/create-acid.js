const fs = require("fs");
const path = require("path");
const { AcidSession } = require("./acid-core");

const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
const user = process.env.SB_USER || "ARABWORLD";
const pass = process.env.SB_PASS || config.sandboxPassword;
const count = Math.min(5, Math.max(1, Number(process.env.COUNT) || 1));

(async () => {
    const session = new AcidSession(line => console.log(line));
    const started = Date.now();
    try {
        await session.start(user, pass, process.env.SHOW === "1");
        if (process.env.DOC_ID) {
            const result = await session.run(null, { number: process.env.PRE_NO, documentId: process.env.DOC_ID });
            console.log("ACID: " + result.acid);
        } else {
            const results = await session.runBatch(null, count, item => console.log(item.acid ? "ACID " + item.index + ": " + item.acid : "FAILED " + item.index + " [" + item.error.kind + "] " + item.error.message));
            console.log("ACIDs: " + results.filter(r => r.acid).map(r => r.acid).join(","));
        }
    } catch (e) {
        console.log("ERROR [" + (e.kind || "unknown") + "] " + e.message);
        for (const d of e.details || []) console.log("   " + d);
        process.exitCode = 1;
    } finally {
        console.log("TOTAL " + Math.round((Date.now() - started) / 1000) + "s");
        await session.close();
    }
})();
