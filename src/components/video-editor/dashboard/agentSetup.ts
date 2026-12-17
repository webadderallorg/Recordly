import type { AgentStatus } from "@/shared/editorAgent";

function agentSetupLabel(status: AgentStatus) {
	if (status.needsRepair?.length) return "Repair connection";
	return Object.keys(status.clients).length ? "Manage agents" : "Connect agents";
}

// Both the settings page and the dialog can change the header. Never cache
// the full settings response here because it can contain a manual token.
export type AgentSetup = { label: string; locked: boolean };
type Listener = (setup: AgentSetup) => void;

function summary(status: AgentStatus): AgentSetup {
	return { label: agentSetupLabel(status), locked: status.locked === true };
}

const listeners = new Set<Listener>();

export function notifyAgentSetup(status: AgentStatus) {
	const setup = summary(status);
	for (const listener of listeners) listener(setup);
}

export function subscribeAgentSetup(listener: Listener) {
	let pending = true;
	const update = (setup: AgentSetup) => {
		pending = false;
		listener(setup);
	};
	listeners.add(update);
	void window.electronAPI
		?.agentSettings?.()
		.then((status) => {
			if (pending) update(summary(status));
		})
		.catch(() => {
			// Keep the dialog accessible so it can retry and show any error.
			if (pending) update({ label: "Manage agents", locked: false });
		});
	return () => {
		pending = false;
		listeners.delete(update);
	};
}
