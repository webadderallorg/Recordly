import { ipcMain, webContents } from "electron";
import { readAppSettingsStoreWithStatus, writeAppSetting } from "../../appSettingsStore";

const FOCUS_MODE_SETTING_KEY = "focusModeEnabled";

/** The result shape returned by all focus-mode IPC handlers. */
interface FocusModeResult {
	success: boolean;
	enabled: boolean;
	/** Always true: in-app suppression is supported on every platform. */
	supported: boolean;
	error?: string;
}

function readFocusModeStatus(): FocusModeResult {
	const settings = readAppSettingsStoreWithStatus();
	if (!settings.success) {
		return {
			success: false,
			enabled: false,
			supported: true,
			error: "Could not read app settings",
		};
	}
	return {
		success: true,
		enabled: settings.store[FOCUS_MODE_SETTING_KEY] === true,
		supported: true,
	};
}

function broadcastFocusModeChanged(result: FocusModeResult) {
	for (const wc of webContents.getAllWebContents()) {
		try {
			if (!wc.isDestroyed()) wc.send("focus-mode-changed", result);
		} catch (error) {
			// A renderer may close after enumeration. Still notify the remaining windows.
			console.warn("[focus-mode] Failed to notify renderer:", error);
		}
	}
}

export function registerFocusModeHandlers() {
	// ── get-focus-mode-status ─────────────────────────────────────────────────
	ipcMain.handle("get-focus-mode-status", readFocusModeStatus);

	// ── set-focus-mode ────────────────────────────────────────────────────────
	ipcMain.handle("set-focus-mode", (_event, enabled: unknown): FocusModeResult => {
		// Validate: reject non-boolean payloads rather than coercing.
		if (typeof enabled !== "boolean") {
			const error = `set-focus-mode: expected boolean, received ${typeof enabled}`;
			console.warn(`[focus-mode] ${error}`);
			return {
				success: false,
				enabled: readFocusModeStatus().enabled,
				supported: true,
				error,
			};
		}

		try {
			writeAppSetting(FOCUS_MODE_SETTING_KEY, enabled);
		} catch (error) {
			console.error("[focus-mode] Failed to set focus mode:", error);
			// Return last-known state so the renderer can revert correctly.
			return {
				success: false,
				enabled: readFocusModeStatus().enabled,
				supported: true,
				error: String(error),
			};
		}

		const result = { success: true, enabled, supported: true };
		broadcastFocusModeChanged(result);
		return result;
	});
}
