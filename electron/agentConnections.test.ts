import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { agentConnections, matchesLaunch, updateConfig } from "./agentConnections";

const paths = vi.hoisted(() => ({ home: "" }));
vi.mock("electron", () => ({
	safeStorage: {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => "test",
		encryptString: (s: string) => Buffer.from(s),
		decryptString: (b: Buffer) => b.toString(),
	},
	app: { getPath: () => paths.home, getAppPath: () => paths.home },
}));
vi.mock("./ipc/ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => "ffmpeg" }));
vi.mock("./ipc/project/manager", () => ({ getProjectsDir: async () => paths.home }));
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
		expect(await readFile(registry, "utf8")).not.toContain("old-grant");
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
			expect(await readFile(registry, "utf8")).not.toMatch(/old-grant|replacement-grant/);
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

it("migrates CLI and manual credentials without exposing them in the authorization registry", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-legacy-"));
	try {
		paths.home = dir;
		vi.stubGlobal(
			"process",
			Object.assign(Object.create(process), { getSystemVersion: () => "15" }),
		);
		const registry = join(dir, "clients.json");
		const grant = (connection: typeof old) => ({
			connection,
			hash: createHash("sha256").update(connection.env.RECORDLY_AGENT_TOKEN).digest("hex"),
			scope: "read",
		});
		const cli = grant(old);
		await writeFile(registry, JSON.stringify({ cli, other: grant(updated) }));
		const listen = async () => {
			expect(await readFile(registry, "utf8")).not.toContain("RECORDLY_AGENT_TOKEN");
		};
		await agentConnections(dir, listen).init();
		const tokenFile = join(dir, "cli-" + cli.hash + ".token");
		expect(await readFile(tokenFile, "utf8")).toBe(old.env.RECORDLY_AGENT_TOKEN);
		if (process.platform !== "win32") expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
		const restarted = agentConnections(dir, listen);
		await restarted.init();
		expect((await restarted.settings()).manual).toEqual(updated);
		expect(restarted.scopeFor(old.env.RECORDLY_AGENT_TOKEN)).toBe("read");
		await restarted.settings({ client: "cli", scope: "read", op: "disconnect" });
		expect(restarted.scopeFor(old.env.RECORDLY_AGENT_TOKEN)).toBeUndefined();
		await expect(readFile(tokenFile)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		vi.unstubAllGlobals();
		await rm(dir, { recursive: true, force: true });
	}
});

it("installs Antigravity in an empty profile, rotates its grant and disconnects independently", async () => {
	const home = await mkdtemp(join(tmpdir(), "recordly-antigravity-"));
	const dir = join(home, "registry");
	const config = join(home, ".gemini", "config", "mcp_config.json");
	try {
		paths.home = home;
		const { app } = await import("electron");
		vi.stubGlobal(
			"process",
			Object.assign(Object.create(process), {
				resourcesPath: home,
				getSystemVersion: () => "15",
			}),
		);
		Object.assign(app, { isPackaged: true });
		await mkdir(join(home, ".gemini", "config"), { recursive: true });
		await writeFile(config, "");
		const changed = vi.fn();
		const connections = agentConnections(dir, async () => {}, changed);
		await connections.init();
		const action = { client: "antigravity", scope: "read", op: "connect" } as const;
		const installed = await connections.settings(action);
		expect(installed.error).toBeUndefined();
		expect(installed.clients.antigravity).toBe("read");
		expect(installed.needsRepair).toBeUndefined();
		const entry = JSON.parse(await readFile(config, "utf8")).mcpServers.recordly;
		expect(entry.env.ELECTRON_RUN_AS_NODE).toBe("1");
		const token = entry.env.RECORDLY_AGENT_TOKEN;
		expect(connections.scopeFor(token)).toBe("read");
		expect((await connections.settings({ ...action, client: "gemini" })).error).toBeUndefined();
		await writeFile(config, "{}");
		expect((await connections.settings()).needsRepair).toEqual(["antigravity"]);
		const duringRotation: (string | undefined)[] = [];
		changed.mockImplementation(() => duringRotation.push(connections.scopeFor(token)));
		const repaired = await connections.settings({ ...action, scope: "edit" });
		expect(repaired.error).toBeUndefined();
		expect(duringRotation.length).toBeGreaterThan(0);
		expect(duringRotation.every((scope) => scope === undefined)).toBe(true);
		expect(repaired.needsRepair).toBeUndefined();
		expect(connections.scopeFor(token)).toBeUndefined();
		const custom = await connections.settings({ ...action, scope: "custom:read,export" });
		expect(custom.error).toBeUndefined();
		const stored = JSON.parse(await readFile(join(dir, "clients.json"), "utf8"));
		expect(stored.antigravity.scope).toBeUndefined();
		expect(stored.gemini.scope).toBeUndefined();
		const invalid = await connections.settings({ ...action, scope: "custom:trash" });
		expect(invalid.error).toBeTruthy();
		const restarted = agentConnections(dir, async () => {});
		await restarted.init();
		expect((await restarted.settings()).clients.antigravity).toBe("custom:read,export");
		expect((await restarted.settings({ ...action, op: "disconnect" })).clients).toEqual({
			gemini: "read",
		});
		expect(JSON.parse(await readFile(config, "utf8")).mcpServers.recordly).toBeUndefined();
	} finally {
		const { app } = await import("electron");
		Object.assign(app, { isPackaged: false });
		vi.unstubAllGlobals();
		await rm(home, { recursive: true, force: true });
	}
});

it("retires legacy scopes before a credential migration failure and resumes after repair", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-cutover-"));
	try {
		paths.home = dir;
		vi.stubGlobal(
			"process",
			Object.assign(Object.create(process), { getSystemVersion: () => "15" }),
		);
		const registry = join(dir, "clients.json");
		const hash = createHash("sha256").update(old.env.RECORDLY_AGENT_TOKEN).digest("hex");
		const tokenFile = join(dir, "cli-" + hash + ".token");
		await mkdir(tokenFile);
		await writeFile(
			registry,
			JSON.stringify({ cli: { scope: "full", hash, connection: old } }),
		);
		await expect(agentConnections(dir, async () => {}).init()).rejects.toThrow();
		const interrupted = JSON.parse(await readFile(registry, "utf8"));
		expect(interrupted.cli.scope).toBeUndefined();
		expect(interrupted.cli.scopeV2).toBe("full");
		await rm(tokenFile, { recursive: true });
		const recovered = agentConnections(dir, async () => {});
		await recovered.init();
		expect(recovered.scopeFor(old.env.RECORDLY_AGENT_TOKEN)).toBe("full");
		expect(await readFile(registry, "utf8")).not.toContain("old-grant");
	} finally {
		vi.unstubAllGlobals();
		await rm(dir, { recursive: true, force: true });
	}
});
