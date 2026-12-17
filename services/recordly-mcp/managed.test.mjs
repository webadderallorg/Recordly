import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("managed stdio routes capture controls over the platform transport", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly bridge-"));
	const media = join(dir, "media");
	await mkdir(media);
	const token = randomUUID(),
		hash = createHash("sha256").update(token).digest("hex");
	const socket =
		process.platform === "win32"
			? "\\\\.\\pipe\\recordly-test-" + randomUUID()
			: join(dir, "s");
	const received = [];
	const server = createServer((conn) => {
		let buf = "";
		conn.setEncoding("utf8");
		conn.on("data", (part) => {
			buf += part;
			if (!buf.includes("\n")) return;
			const req = JSON.parse(buf);
			assert.equal(req.token, token);
			assert.equal(req.kind, "capture");
			received.push(req.op);
			conn.end(
				JSON.stringify({
					status: req.op === "pause" ? "paused" : "recording",
					recordingId: "test",
				}),
			);
		});
	});
	const client = new Client({ name: "bridge-test", version: "1.0" });
	t.after(async () => {
		await client.close();
		server.close();
		await rm(dir, { recursive: true, force: true });
	});
	await new Promise((ok, fail) => {
		server.once("error", fail);
		server.listen(socket, ok);
	});
	await writeFile(join(dir, "clients.json"), JSON.stringify({ cli: { hash, scope: "capture" } }));
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [join(import.meta.dirname, "server.mjs"), dir, media],
			env: {
				RECORDLY_AGENT_TOKEN: token,
				RECORDLY_AGENT_DIR: dir,
				RECORDLY_EDITOR_SOCKET: socket,
			},
		}),
	);
	const call = async (name, args = {}) => {
		const r = await client.callTool({ name, arguments: args });
		assert.ok(!r.isError, r.content[0].text);
		return JSON.parse(r.content[0].text);
	};
	const state = await call("native_recording_status");
	assert.equal(
		(await call("pause_recording", { recordingId: state.recordingId })).status,
		"paused",
	);
	assert.equal(
		(await call("resume_recording", { recordingId: state.recordingId })).status,
		"recording",
	);
	assert.deepEqual(received, ["status", "pause", "resume"]);
});
