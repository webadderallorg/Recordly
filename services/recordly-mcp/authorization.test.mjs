import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("managed client filters permissions and checks revocation between calls", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-grants-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const media = join(dir, "media");
	await mkdir(media);
	const token = randomUUID();
	const hash = createHash("sha256").update(token).digest("hex");
	const set = (scope) =>
		writeFile(
			join(dir, "clients.json"),
			JSON.stringify(scope ? { other: { hash, scopeV2: scope } } : {}),
		);
	for (const scope of [
		"read",
		"edit",
		"capture",
		"full",
		"custom:read,export",
		"custom:read,edit",
		"custom:read,edit,demo",
	]) {
		await set(scope);
		const client = new Client({ name: "test", version: "1" });
		try {
			await client.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [join(import.meta.dirname, "server.mjs"), dir, media, "--capture"],
					env: {
						RECORDLY_AGENT_DIR: dir,
						RECORDLY_AGENT_TOKEN: token,
						RECORDLY_EDITOR_SOCKET: join(dir, "socket"),
					},
				}),
			);
			const { tools } = await client.listTools();
			for (const tool of tools)
				assert.ok(!JSON.stringify(tool.inputSchema).includes("p{Cc}"), tool.name);
			const names = tools.map((t) => t.name);
			assert.equal(names.includes("request_share"), scope === "full");
			assert.equal(
				names.includes("export_mp4"),
				["full", "edit", "custom:read,export"].includes(scope),
			);
			assert.equal(names.includes("list_projects"), scope !== "capture");
			const demoAllowed = scope === "full" || scope === "custom:read,edit,demo";
			assert.equal(names.includes("record_demo"), demoAllowed);
			assert.equal(names.includes("doctor"), true);
			assert.equal(names.includes("preview_frames"), scope !== "capture");
			assert.equal(
				names.includes("rewind_conversation"),
				["edit", "full", "custom:read,edit", "custom:read,edit,demo"].includes(scope),
			);
			assert.equal(
				names.includes("start_native_recording"),
				["full", "capture"].includes(scope),
			);
			if (process.platform === "darwin")
				assert.equal(
					names.includes("start_recording"),
					["full", "capture"].includes(scope),
				);
			if (scope === "capture") continue;
			const list = () => client.callTool({ name: "list_projects", arguments: {} });
			assert.ok(!(await list()).isError);
			await set(null);
			assert.match((await list()).content[0].text, /revoked/);
		} finally {
			await client.close();
		}
	}
});
