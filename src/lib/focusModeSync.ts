import { setFocusModeEnabledRef, setFocusModeInitialized } from "./focusMode";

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

export function watchFocusMode(
	onChange?: (enabled: boolean, supported: boolean) => void,
	onReadFailure?: (retry: () => void) => void,
) {
	let active = true;
	let changed = false;
	const delays = [500, 2000, 5000];
	let retries = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const accept = (result: FocusModeResult) => {
		applyFocusMode(result.enabled);
		onChange?.(result.enabled, result.supported);
	};
	const unsubscribe = window.electronAPI?.onFocusModeChanged?.((result) => {
		if (!active || !result.success) return;
		clearTimeout(retry);
		changed = true;
		accept(result);
	});

	// Retry transient failures without treating an unknown preference as permission
	// to display announcements. A valid broadcast supersedes any outstanding read.
	async function readStatus() {
		let status: FocusModeResult | undefined;
		try {
			status = await window.electronAPI?.getFocusModeStatus?.();
		} catch (error) {
			if (!active || changed) return;
			console.error("[focus-mode] Failed to load status:", error);
		}
		if (!active || changed) return;
		if (status?.success) {
			accept(status);
			return;
		}
		if (status) console.error("[focus-mode] Failed to load status:", status.error);
		if (retries < delays.length) retry = setTimeout(readStatus, delays[retries++]);
		else
			onReadFailure?.(() => {
				if (!active || changed) return;
				retries = 0;
				void readStatus();
			});
	}
	if (typeof window.electronAPI?.getFocusModeStatus === "function") void readStatus();
	else onChange?.(false, false);
	return () => {
		active = false;
		clearTimeout(retry);
		unsubscribe?.();
	};
}
