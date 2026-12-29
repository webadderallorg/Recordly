import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentClient } from "../src/shared/editorAgent";

const commands: Partial<Record<AgentClient, string>> = {
	amp: "amp",
	antigravity: "antigravity",
	claudeCode: "claude",
	clineCli: "cline",
	codex: "codex",
	copilot: "copilot",
	cursor: "cursor",
	devin: "devin",
	droid: "droid",
	gemini: "gemini",
	insiders: "code-insiders",
	junie: "junie",
	kilo: "kilo",
	kimi: "kimi",
	kiro: "kiro-cli",
	mastra: "mastracode",
	mcporter: "mcporter",
	openclaw: "openclaw",
	opencode: "opencode",
	pi: "pi",
	vscode: "code",
	windsurf: "windsurf",
	zed: "zed",
};

const desktopApps: Partial<Record<AgentClient, string>> = {
	antigravity: "Antigravity",
	claude: "Claude",
	codex: "Codex",
	cursor: "Cursor",
	insiders: "Visual Studio Code - Insiders",
	kiro: "Kiro",
	opencode: "OpenCode",
	vscode: "Visual Studio Code",
	windsurf: "Windsurf",
	zed: "Zed",
};

async function isFile(file: string, executable = false) {
	try {
		if (executable) await access(file, constants.X_OK);
		return (await stat(file)).isFile();
	} catch {
		return false;
	}
}

// These are ranking hints only. Never execute a discovered command or return paths.
export async function detectAgents(home: string) {
	const windows = process.platform === "win32";
	const mac = process.platform === "darwin";
	const bins = new Set((process.env.PATH ?? "").split(delimiter).filter(isAbsolute));
	if (!windows) {
		bins.add(join(home, ".local/bin"));
		bins.add(join(home, ".opencode/bin"));
		bins.add("/usr/local/bin");
		if (mac) bins.add("/opt/homebrew/bin");
	}
	const extensions = windows ? [".exe", ".cmd", ".bat"] : [""];
	const ids = new Set([...Object.keys(commands), ...Object.keys(desktopApps)] as AgentClient[]);
	async function installed(id: AgentClient) {
		const app = desktopApps[id];
		if (app && mac) {
			for (const root of ["/Applications", join(home, "Applications")]) {
				if (await isFile(join(root, app + ".app", "Contents/Info.plist"))) return true;
			}
		}
		const command = commands[id];
		if (!command) return false;
		for (const dir of bins) {
			for (const extension of extensions) {
				if (await isFile(join(dir, command + extension), true)) return true;
			}
		}
		return false;
	}
	const found = await Promise.all(
		Array.from(ids, async (id) => ((await installed(id)) ? id : undefined)),
	);
	return found.filter((id): id is AgentClient => id !== undefined);
}
