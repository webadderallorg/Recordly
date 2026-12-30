import { join } from "node:path";
import JSON5 from "json5";
import { expect, it, vi } from "vitest";
import { agentClients } from "../src/shared/agentClients";
import type { AgentClient } from "../src/shared/editorAgent";
import { clientFiles } from "./agentClients";
import { matchesLaunch, updateConfig } from "./agentConnections";

vi.mock("electron", () => ({}));
vi.mock("./ipc/ffmpeg/binary", () => ({}));
vi.mock("./ipc/project/manager", () => ({}));

const launch = {
	command: "Recordly",
	args: ["a folder", "project"],
	env: { RECORDLY_AGENT_TOKEN: "test" },
};
const next = { ...launch, env: { RECORDLY_AGENT_TOKEN: "new" } };
const files = clientFiles("/home/test", "/data", "/codex");
it("uses Zed's configuration root outside Windows", () => {
	expect(files.zed).toBe(
		process.platform === "win32"
			? join("/data", "Zed", "settings.json")
			: join(process.env.XDG_CONFIG_HOME || "/home/test/.config", "zed", "settings.json"),
	);
});
it("targets current Antigravity and keeps managed client files separate", () => {
	expect(files.antigravity).toBe(join("/home/test", ".gemini", "config", "mcp_config.json"));
	const paths = Object.values(files).filter(Boolean);
	expect(new Set(paths).size).toBe(paths.length);
	expect(JSON.parse(updateConfig("antigravity", "", undefined, launch))).toEqual({
		mcpServers: { recordly: launch },
	});
});
it.each(
	(Object.keys(agentClients) as AgentClient[]).filter((k) => files[k] && k !== "codex"),
)("manages %s without taking over another entry", (client) => {
	const base = '{ "custom": 42 }';
	const added = updateConfig(client, base, undefined, launch);
	expect(matchesLaunch(client, added, launch)).toBe(true);
	expect(() => updateConfig(client, added, undefined, next)).toThrow();
	const rotated = updateConfig(client, added, launch, next);
	expect(matchesLaunch(client, rotated, next)).toBe(true);
	expect(matchesLaunch(client, rotated, launch)).toBe(false);
	const removed = updateConfig(client, rotated, next);
	expect(JSON.parse(removed).custom).toBe(42);
	expect(removed).not.toContain("RECORDLY_AGENT_TOKEN");
});
it("edits OpenClaw JSON5 without dropping unrelated values or claiming another entry", () => {
	const base = "{ limit: Infinity, mcp: { servers: { other: { command: 'test' }, }, }, }";
	const added = updateConfig("openclaw", base, undefined, launch);
	expect(matchesLaunch("openclaw", added, launch)).toBe(true);
	expect(() => updateConfig("openclaw", added, undefined, next)).toThrow();
	const removed = updateConfig("openclaw", added, launch);
	expect(JSON5.parse(removed)).toEqual(JSON5.parse(base));
	expect(() => updateConfig("cursor", base, undefined, launch)).toThrow();
});
it("retains native OpenCode server layout and comments", () => {
	const added = updateConfig("opencode", '{// keep\n"mcp":{"servers":{}}}', undefined, launch);
	expect(added).toContain("// keep");
	expect(JSON.parse(added.replace("// keep", "")).mcp.servers.recordly).toEqual({
		type: "local",
		command: [launch.command, ...launch.args],
		environment: launch.env,
	});
});
