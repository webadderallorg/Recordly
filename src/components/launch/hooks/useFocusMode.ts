import { useCallback, useEffect, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useScopedT } from "../../../contexts/I18nContext";
import { applyFocusMode, watchFocusMode } from "../../../lib/focusModeSync";

/**
 * Manages focus-mode state for the HUD.
 *
 * - Queries `getFocusModeStatus()` on mount to restore persisted state.
 * - Subscribes to `onFocusModeChanged` for multi-window synchronisation.
 * - `toggleFocusMode` sends `setFocusMode` and updates state only after a
 *   confirmed success; on failure it reverts the icon and surfaces a toast.
 */
export function useFocusMode() {
	const t = useScopedT("launch");
	const [focusModeEnabled, setFocusModeEnabled] = useState<boolean>();
	const [retryRead, setRetryRead] = useState<() => void>();
	const [focusModeSupported, setFocusModeSupported] = useState(true);
	const [saving, setSaving] = useState(false);
	const focusModeLoading = saving || (focusModeEnabled === undefined && !retryRead);

	const applyState = useCallback((enabled: boolean, supported: boolean) => {
		setRetryRead(undefined);
		setFocusModeEnabled(enabled);
		setFocusModeSupported(supported);
	}, []);

	useEffect(() => watchFocusMode(applyState, (retry) => setRetryRead(() => retry)), [applyState]);

	// ── Toggle ────────────────────────────────────────────────────────────────
	const toggleFocusMode = useCallback(async () => {
		if (focusModeLoading || !focusModeSupported) return;
		if (focusModeEnabled === undefined) {
			setRetryRead(undefined);
			retryRead?.();
			return;
		}

		const next = !focusModeEnabled;
		setSaving(true);

		try {
			const result = await window.electronAPI?.setFocusMode?.(next);

			if (result?.success) {
				applyFocusMode(result.enabled);
				applyState(result.enabled, result.supported);
			} else {
				// A storage error can contain private paths visible in the recording.
				if (result?.error)
					console.error("[useFocusMode] Failed to toggle focus mode:", result.error);
				toast.error(t("recording.focusModeError"));
			}
		} catch (error) {
			console.error("[useFocusMode] Failed to toggle focus mode:", error);
			toast.error(t("recording.focusModeError"));
		} finally {
			setSaving(false);
		}
	}, [focusModeEnabled, focusModeLoading, focusModeSupported, retryRead, applyState, t]);

	return {
		focusModeEnabled,
		readFailed: Boolean(retryRead),
		focusModeSupported,
		focusModeLoading,
		toggleFocusMode,
	};
}
