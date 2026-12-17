import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("CLI discovery, read-only calls, stdio serving and revocation", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly cli-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const entry = join(import.meta.dirname, "cli.mjs");
	const token = randomUUID();
	const grant = {
		scope: "read",
		hash: createHash("sha256").update(token).digest("hex"),
		connection: {
			command: process.execPath,
			args: [join(import.meta.dirname, "server.mjs"), dir, dir],
			env: { RECORDLY_AGENT_TOKEN: token, RECORDLY_AGENT_DIR: dir },
		},
	};
	const file = join(dir, "clients.json");
	await writeFile(file, JSON.stringify({ cli: grant }));
	const run = async (...args) =>
		(await promisify(execFile)(process.execPath, [entry, dir, ...args], { timeout: 15000 }))
			.stdout;
	assert.equal(JSON.parse(await run("describe", "doctor")).name, "doctor");
	delete grant.connection.env.RECORDLY_AGENT_TOKEN;
	const credential = join(dir, "cli-" + grant.hash + ".token");
	await writeFile(file, JSON.stringify({ cli: grant }));
	await writeFile(credential, "unrelated");
	await assert.rejects(run("list"), /Invalid CLI credential/);
	await writeFile(credential, token);
	const alias = join(dir, "runtime");
	await symlink(import.meta.dirname, alias, process.platform === "win32" ? "junction" : "dir");
	grant.connection.args[0] = join(alias, "cli.mjs");
	await writeFile(file, JSON.stringify({ cli: grant }));
	await assert.rejects(run("list"), /Reconnect CLI/);
	grant.connection.args[0] = join(alias, "server.mjs");
	await writeFile(file, JSON.stringify({ cli: grant }));
	assert.deepEqual(JSON.parse(await run("call", "list_projects", "{}")), []);
	assert.equal(JSON.parse(await run("doctor")).scope, "read");
	await assert.rejects(run("call", "save_edited_copy", "{}"), /unavailable/);
	const client = new Client({ name: "cli-test", version: "1" });
	try {
		await client.connect(
			new StdioClientTransport({ command: process.execPath, args: [entry, dir, "serve"] }),
		);
		assert.ok((await client.listTools()).tools.some((t) => t.name === "doctor"));
		await writeFile(file, "{}");
		assert.ok((await client.callTool({ name: "list_projects", arguments: {} })).isError);
	} finally {
		await client.close();
	}
	await assert.rejects(run("list"), /Connect CLI/);
});
