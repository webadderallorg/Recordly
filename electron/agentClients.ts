import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentClient, Connection } from "../src/shared/editorAgent";

export function clientFiles(
	home: string,
	data: string,
	codex: string,
): Record<AgentClient, string> {
	const config = process.env.XDG_CONFIG_HOME || join(home, ".config");
	const code = join(data, "Code", "User");
	const json = (base: string, preferComments = false) => {
		const plain = base + ".json";
		return existsSync(plain + "c") && (preferComments || !existsSync(plain))
			? plain + "c"
			: plain;
	};
	return {
		codex: join(codex, "config.toml"),
		claude: join(data, "Claude", "claude_desktop_config.json"),
		antigravity: join(home, ".gemini", "config", "mcp_config.json"),
		amp: json(join(config, "amp", "settings")),
		claudeCode: join(process.env.CLAUDE_CONFIG_DIR || home, ".claude.json"),
		cline: join(
			code,
			"globalStorage",
			"saoudrizwan.claude-dev",
			"settings",
			"cline_mcp_settings.json",
		),
		clineCli: join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
		cursor: join(home, ".cursor", "mcp.json"),
		devin: join(process.platform === "win32" ? data : config, "devin", "mcp_config.json"),
		droid: join(home, ".factory", "mcp.json"),
		gemini: join(home, ".gemini", "settings.json"),
		copilot: join(process.env.COPILOT_HOME || join(home, ".copilot"), "mcp-config.json"),
		junie: join(process.env.JUNIE_HOME || join(home, ".junie"), "mcp", "mcp.json"),
		kilo: json(join(config, "kilo", "kilo")),
		kimi: join(process.env.KIMI_CODE_HOME || join(home, ".kimi-code"), "mcp.json"),
		kiro: join(home, ".kiro", "settings", "mcp.json"),
		mastra: join(home, ".mastracode", "mcp.json"),
		mcporter: json(join(home, ".mcporter", "mcporter")),
		openclaw:
			process.env.OPENCLAW_CONFIG_PATH ||
			join(process.env.OPENCLAW_STATE_DIR || join(home, ".openclaw"), "openclaw.json"),
		opencode: json(join(config, "opencode", "opencode"), true),
		pi: join(process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "mcp.json"),
		vscode: join(code, "mcp.json"),
		insiders: join(data, "Code - Insiders", "User", "mcp.json"),
		windsurf: join(home, ".codeium", "windsurf", "mcp_config.json"),
		zed:
			process.platform === "win32"
				? join(data, "Zed", "settings.json")
				: join(config, "zed", "settings.json"),
		other: "",
		cli: "",
	};
}

export function serverPath(
	client: AgentClient,
	document: { mcp?: { servers?: { type?: unknown }; recordly?: unknown } },
) {
	switch (client) {
		case "vscode":
		case "insiders":
			return ["servers"];
		case "amp":
			return ["amp.mcpServers"];
		case "zed":
			return ["context_servers"];
		case "openclaw":
			return ["mcp", "servers"];
		case "opencode":
			if (document.mcp?.servers && !document.mcp.servers.type && !document.mcp.recordly)
				return ["mcp", "servers"];
			return ["mcp"];
		case "kilo":
			return ["mcp"];
		default:
			return ["mcpServers"];
	}
}

export function launchEntry(client: AgentClient, connection: Connection, nested: boolean) {
	switch (client) {
		case "opencode":
		case "kilo":
			return {
				type: "local",
				command: [connection.command, ...connection.args],
				environment: connection.env,
				...(!nested && { enabled: true }),
			};
		case "insiders":
		case "vscode":
		case "droid":
			return { type: "stdio", ...connection };
		case "copilot":
			return { type: "stdio", tools: ["*"], ...connection };
		case "cline":
		case "clineCli":
			return { disabled: false, ...connection };
		case "kimi":
		case "devin":
			return { transport: "stdio", ...connection };
		case "zed":
			return { source: "custom", ...connection };
		default:
			return connection;
	}
}
