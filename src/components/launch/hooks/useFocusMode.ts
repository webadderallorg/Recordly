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
	const [focusModeEnabled, setFocusModeEnabled] = useState(false);
	const [focusModeSupported, setFocusModeSupported] = useState(true);
	const [focusModeLoading, setFocusModeLoading] = useState(false);

	const applyState = useCallback((enabled: boolean, supported: boolean) => {
		setFocusModeEnabled(enabled);
		setFocusModeSupported(supported);
	}, []);

	useEffect(() => watchFocusMode(applyState), [applyState]);

	// ── Toggle ────────────────────────────────────────────────────────────────
	const toggleFocusMode = useCallback(async () => {
		if (focusModeLoading) return;

		const next = !focusModeEnabled;
		setFocusModeLoading(true);

		try {
			const result = await window.electronAPI?.setFocusMode?.(next);

			if (result?.success) {
				applyFocusMode(result.enabled);
				applyState(result.enabled, result.supported);
			} else {
				// Revert to the last known-good state; the ref is already correct.
				// Use errorAlways so this control error is visible even when focus
				// mode is currently active.
				const errorMsg = result?.error ?? t("recording.focusModeError");
				toast.errorAlways(errorMsg);
			}
		} catch (error) {
			console.error("[useFocusMode] Failed to toggle focus mode:", error);
			toast.errorAlways(t("recording.focusModeError"));
		} finally {
			setFocusModeLoading(false);
		}
	}, [focusModeEnabled, focusModeLoading, applyState, t]);

	return {
		focusModeEnabled,
		focusModeSupported,
		focusModeLoading,
		toggleFocusMode,
	};
}
