import { TerminalWindow } from "@phosphor-icons/react";
import amp from "@/assets/mcp/amp.svg";
import antigravity from "@/assets/mcp/antigravity.png";
import claude from "@/assets/mcp/claude.png";
import claudeCode from "@/assets/mcp/claudeCode.svg";
import cline from "@/assets/mcp/cline.svg";
import codex from "@/assets/mcp/codex.png";
import copilot from "@/assets/mcp/copilot.svg";
import cursor from "@/assets/mcp/cursor.svg";
import devin from "@/assets/mcp/devin.svg";
import droid from "@/assets/mcp/droid.svg";
import gemini from "@/assets/mcp/gemini.svg";
import insiders from "@/assets/mcp/insiders.png";
import junie from "@/assets/mcp/junie.svg";
import kilo from "@/assets/mcp/kilo.svg";
import kimi from "@/assets/mcp/kimi.svg";
import kiro from "@/assets/mcp/kiro.svg";
import mastra from "@/assets/mcp/mastra.svg";
import mcporter from "@/assets/mcp/mcporter.svg";
import openclaw from "@/assets/mcp/openclaw.svg";
import opencode from "@/assets/mcp/opencode.svg";
import other from "@/assets/mcp/other.svg";
import pi from "@/assets/mcp/pi.svg";
import vscode from "@/assets/mcp/vscode.svg";
import windsurf from "@/assets/mcp/windsurf.svg";
import zed from "@/assets/mcp/zed.svg";
import type { AgentClient } from "@/shared/editorAgent";

const logos: Record<Exclude<AgentClient, "cli">, string> = {
	amp,
	antigravity,
	claude,
	claudeCode,
	cline,
	codex,
	copilot,
	cursor,
	devin,
	droid,
	gemini,
	insiders,
	junie,
	kilo,
	kimi,
	kiro,
	mastra,
	mcporter,
	openclaw,
	opencode,
	other,
	pi,
	vscode,
	windsurf,
	zed,
	clineCli: cline,
};

const darkInk = new Set<AgentClient>([
	"cline",
	"clineCli",
	"cursor",
	"copilot",
	"kilo",
	"kimi",
	"mastra",
	"opencode",
	"pi",
	"windsurf",
	"zed",
	"other",
]);

export function AgentLogo({ id }: { id: AgentClient }) {
	if (id === "cli") return <TerminalWindow aria-hidden className="size-5 shrink-0" />;
	return (
		<img
			src={logos[id]}
			className={`size-5 shrink-0 rounded-sm object-contain ${darkInk.has(id) ? "dark:invert dark:hue-rotate-180" : ""}`}
			draggable={false}
			alt=""
		/>
	);
}
