import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { agentConnections, matchesLaunch, updateConfig } from "./agentConnections";

const paths = vi.hoisted(() => ({ home: "" }));
vi.mock("electron", () => ({ app: { getPath: () => paths.home, getAppPath: () => paths.home } }));
vi.mock("./ipc/ffmpeg/binary", () => ({}));
vi.mock("./ipc/project/manager", () => ({}));
const old = {
	command: "node",
	args: ["a folder/server.mjs"],
	env: { RECORDLY_AGENT_TOKEN: "old-grant" },
};
const updated = { ...old, env: { RECORDLY_AGENT_TOKEN: "replacement-grant" } };
describe("managed MCP clients", () => {
	for (const client of ["claude", "cursor", "vscode"] as const) {
		it("preserves unrelated settings for " + client, () => {
			const key = client === "vscode" ? "servers" : "mcpServers";
			const initial = { appearance: "light", [key]: { other: { command: "other" } } };
			const added = updateConfig(client, JSON.stringify(initial), undefined, old);
			expect(() => updateConfig(client, added, undefined, updated)).toThrow();
			const changed = updateConfig(client, added, old, updated);
			expect(JSON.parse(changed)[key].recordly).toEqual(
				client === "vscode" ? { type: "stdio", ...updated } : updated,
			);
			expect(JSON.parse(updateConfig(client, changed, updated))).toEqual(initial);
		});
	}
	it("rotates and removes only the workspace Codex block", () => {
		const original = '[mcp_servers.other]\ncommand = "elsewhere"\n';
		const added = updateConfig("codex", original, undefined, old);
		const changed = updateConfig("codex", added, old, updated);
		expect(changed).not.toContain("old-grant");
		expect(changed).toContain("replacement-grant");
		expect(updateConfig("codex", changed, updated)).toEqual(original);
	});
	it("rejects unmanaged and malformed client settings", () => {
		expect(() => updateConfig("codex", "[mcp_servers.recordly]", undefined, old)).toThrow();
		expect(() => updateConfig("vscode", "{ // custom }", undefined, old)).toThrow();
		expect(() => updateConfig("claude", "[]", undefined, old)).toThrow();
	});
});
it("rejects a second definition of an inline Codex server", () => {
	expect(() =>
		updateConfig(
			"codex",
			'mcp_servers = { recordly = { command = "elsewhere" } }',
			undefined,
			old,
		),
	).toThrow();
});
it("preserves VS Code comments, trailing commas and unrelated servers", () => {
	const text = '{ // Local servers\n "servers": {"example": {"command":"abc"},},}';
	const added = updateConfig("vscode", text, undefined, old);
	expect(matchesLaunch("vscode", added, old)).toBe(true);
	const removed = updateConfig("vscode", added, old);
	expect(removed).toContain("// Local servers");
	expect(removed).toContain("example");
	expect(removed).not.toContain("old-grant");
});
it.each([
	"codex",
	"vscode",
	"claude",
	"cursor",
] as const)("checks the complete %s launch configuration", (client) => {
	const text = updateConfig(client, "", undefined, old);
	expect(matchesLaunch(client, text, old)).toBe(true);
	expect(matchesLaunch(client, text.replace("node", "broken"), old)).toBe(false);
	expect(matchesLaunch(client, text.replace("server.mjs", "other.mjs"), old)).toBe(false);
});

it("revokes immediately and retries cleanup after restart", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-clients-"));
	try {
		paths.home = dir;
		vi.stubGlobal(
			"process",
			Object.assign(Object.create(process), { getSystemVersion: () => "15" }),
		);
		const token = old.env.RECORDLY_AGENT_TOKEN;
		const registry = join(dir, "clients.json");
		const config = join(dir, ".codex", "config.toml");
		await mkdir(join(dir, ".codex"));
		await writeFile(
			registry,
			JSON.stringify({
				codex: {
					hash: createHash("sha256").update(token).digest("hex"),
					scope: "full",
					connection: old,
				},
			}),
		);
		const good = updateConfig("codex", "", undefined, old);
		await writeFile(config, good.replace("old-grant", "manual-entry"));
		const clients = agentConnections(dir, async () => {});
		await clients.init();
		expect(clients.scopeFor(token)).toBe("full");
		const action = { client: "codex", scope: "full", op: "disconnect" } as const;
		const testing = clients.settings({ ...action, op: "test" });
		expect((await clients.settings(action)).error).toMatch(/Wait/);
		await testing;
		expect(clients.scopeFor(token)).toBe("full");
		expect((await clients.settings(action)).error).toMatch(/revoked/);
		expect(clients.scopeFor(token)).toBeUndefined();
		const restarted = agentConnections(dir, async () => {});
		await restarted.init();
		expect(restarted.scopeFor(token)).toBeUndefined();
		await writeFile(config, good);
		expect((await restarted.settings(action)).error).toBeUndefined();
		expect(await readFile(config, "utf8")).toBe("");
		expect(JSON.parse(await readFile(registry, "utf8"))).toEqual({});
		// A replacement can be interrupted on either side of the client rename.
		for (const launch of [old, updated]) {
			await writeFile(registry, JSON.stringify({ cleanup: { codex: [old, updated] } }));
			await writeFile(config, updateConfig("codex", "", undefined, launch));
			const listen = vi.fn(async () => {});
			const recovering = agentConnections(dir, listen);
			await recovering.init();
			expect(listen).not.toHaveBeenCalled();
			expect(recovering.scopeFor(token)).toBeUndefined();
			expect(recovering.scopeFor(updated.env.RECORDLY_AGENT_TOKEN)).toBeUndefined();
			expect((await recovering.settings()).error).toMatch(/Incomplete/);
			expect((await recovering.settings(action)).error).toBeUndefined();
			expect(await readFile(config, "utf8")).toBe("");
		}
	} finally {
		vi.unstubAllGlobals();
		await rm(dir, { recursive: true, force: true });
	}
});
