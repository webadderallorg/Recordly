import { agentClients } from "@/shared/agentClients";
import type { AgentClient, AgentStatus } from "@/shared/editorAgent";

const defaults: AgentClient[] = ["claude", "codex", "opencode", "claudeCode"];
const alphabetical = (Object.keys(agentClients) as AgentClient[]).sort((a, b) =>
	agentClients[a].localeCompare(agentClients[b]),
);

export function rankedAgents(
	state: Pick<AgentStatus, "clients" | "needsRepair">,
	detected: AgentClient[],
) {
	const local = new Set(detected);
	const configured = new Set<AgentClient>(state.needsRepair);
	for (const id of alphabetical) if (state.clients[id]) configured.add(id);
	const ordered = [...new Set([...configured, ...defaults, ...alphabetical])];
	const groups = [
		{ key: "configured", ids: ordered.filter((id) => configured.has(id) && !local.has(id)) },
		{ key: "detected", ids: ordered.filter((id) => local.has(id)) },
		{ key: "suggested", ids: local.size ? [] : defaults.filter((id) => !configured.has(id)) },
		{
			key: "other",
			ids: alphabetical.filter(
				(id) =>
					!local.has(id) && !configured.has(id) && (local.size || !defaults.includes(id)),
			),
		},
	] as const;
	return groups.filter((group) => group.ids.length);
}
