import type { PreviewBackend, previewProxyFailureDetails } from "./proxyMedia";

export type PreviewProxyDiagnostic =
	| { status: "preparing" | "canceled" }
	| ({ status: "ready" } & PreviewBackend)
	| ({ status: "fallback" } & ReturnType<typeof previewProxyFailureDetails>);

let current: PreviewProxyDiagnostic | null = null;
const listeners = new Set<() => void>();

export function reportPreviewProxyDiagnostic(diagnostic: PreviewProxyDiagnostic) {
	current = diagnostic;
	for (const listener of listeners) listener();
}

export function getPreviewProxyDiagnostic() {
	return current;
}

export function subscribeToPreviewProxyDiagnostics(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
