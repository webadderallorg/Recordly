import { setFocusModeEnabledRef, setFocusModeInitialized } from "./focusMode";

let initialStatus: Promise<void> | undefined;

// Only announcements wait for the initial preference. Other startup toasts
// remain available while the renderer is loading.
export function waitForFocusModeStatus() {
	return initialStatus;
}

const listeners = new Set<() => void>();

export function subscribeToFocusMode(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function applyFocusMode(enabled: boolean) {
	setFocusModeEnabledRef(enabled);
	setFocusModeInitialized();
	for (const listener of listeners) listener();
}

export function watchFocusMode(onChange?: (enabled: boolean, supported: boolean) => void) {
	let active = true;
	let changed = false;
	const accept = (result: FocusModeResult) => {
		applyFocusMode(result.enabled);
		onChange?.(result.enabled, result.supported);
	};
	const unsubscribe = window.electronAPI?.onFocusModeChanged?.((result) => {
		if (!active || !result.success) return;
		changed = true;
		accept(result);
	});

	initialStatus = (async () => {
		try {
			const status = await window.electronAPI?.getFocusModeStatus?.();
			if (!active || changed || !status) return;
			if (status.success) accept(status);
			else console.error("[focus-mode] Failed to load status:", status.error);
		} catch (error) {
			if (active) console.error("[focus-mode] Failed to load status:", error);
		}
	})();
	return () => {
		active = false;
		unsubscribe?.();
	};
}
