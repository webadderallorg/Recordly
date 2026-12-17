import type { AgentStatus } from "@/shared/editorAgent";

function agentSetupLabel(status: AgentStatus) {
	if (status.needsRepair?.length) return "Repair connection";
	return Object.keys(status.clients).length ? "Manage agents" : "Connect agents";
}

// Both the settings page and the dialog can change the header. Never cache
// the full settings response here because it can contain a manual token.
type Listener = (label: string) => void;

const listeners = new Set<Listener>();

const forms = new Set<(status: AgentStatus) => void>();
export function subscribeAgentForm(listener: (status: AgentStatus) => void) {
	forms.add(listener);
	return () => {
		forms.delete(listener);
	};
}
export function publishAgentChange(status: AgentStatus) {
	for (const form of forms) form(status);
	notifyAgentSetup(status);
}

export function notifyAgentSetup(status: AgentStatus) {
	const setup = agentSetupLabel(status);
	for (const listener of listeners) listener(setup);
}

export function subscribeAgentSetup(listener: Listener) {
	let pending = true;
	const update = (setup: string) => {
		pending = false;
		listener(setup);
	};
	listeners.add(update);
	void window.electronAPI
		?.agentSettings?.()
		.then((status) => {
			if (pending) update(agentSetupLabel(status));
		})
		.catch(() => {
			// Keep the dialog accessible so it can retry and show any error.
			if (pending) update("Manage agents");
		});
	return () => {
		pending = false;
		listeners.delete(update);
	};
}
