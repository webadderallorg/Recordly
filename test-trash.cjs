const { app } = require("electron");
const { createHash } = require("node:crypto");
const { mkdtemp, writeFile, lstat } = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const assert = require("node:assert/strict");
const { trashAgentProject } = require("./electron/agentTrash");

app.whenReady().then(async () => {
    const dir = await mkdtemp(join(tmpdir(), "recordly-disposable-"));
    const name = "closed.recordly";
    const file = join(dir, name);
    await writeFile(file, "{}", { flag: "wx" });
    const revision = createHash("sha256").update("{}").digest("hex");
    const result = await trashAgentProject(dir, { name, revision, confirm: true });
    assert.equal(result.trashed, name);
    await assert.rejects(lstat(file), { code: "ENOENT" });
    console.log("Electron successfully recycled the isolated project");
    app.exit(0);
}).catch(error => {
    console.error(error);
    app.exit(1);
});
