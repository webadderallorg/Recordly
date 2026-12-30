import fs from "node:fs/promises";
import { app, BrowserWindow, ipcMain } from "electron";
import {
	hasAppSetting,
	readAppSettingsStoreWithStatus,
	writeAppSetting,
} from "../../appSettingsStore";
import { createCountdownController } from "../../countdownController";
import { hideCursor } from "../../cursorHider";
import { isTrustedRenderer } from "../../trustedRenderer";
import { applyWindowControl } from "../../windowControls";
import { COUNTDOWN_SETTINGS_FILE, SHORTCUTS_FILE } from "../constants";
import { recordingFocus } from "../recording/focus";
import {
	type RecordingPreferencesPatch,
	recordingPreferencesStore,
} from "../settings/recordingPreferencesStore";
import {
	countdownInProgress,
	countdownRemaining,
	setCountdownInProgress,
	setCountdownRemaining,
} from "../state";
import { parseJsonWithByteOrderMark } from "../utils";

import { hasX11Display } from "./sourceMapping";

const BROWSER_MICROPHONE_PROFILE_ENV = "RECORDLY_BROWSER_MIC_PROFILE";
const DEFAULT_BROWSER_MICROPHONE_PROFILE = "no-agc";
const BROWSER_MICROPHONE_PROFILES = new Set([
	"processed",
	"no-agc",
	"no-echo",
	"no-noise-suppression",
	"raw",
]);

function getBrowserMicrophoneProfileFromEnv() {
	const requested = process.env[BROWSER_MICROPHONE_PROFILE_ENV]?.trim() || null;
	const normalized = requested?.toLowerCase() ?? DEFAULT_BROWSER_MICROPHONE_PROFILE;
	return {
		browserMicrophoneProfile: BROWSER_MICROPHONE_PROFILES.has(normalized)
			? normalized
			: DEFAULT_BROWSER_MICROPHONE_PROFILE,
		requestedBrowserMicrophoneProfile: requested,
	};
}

export function registerSettingsHandlers() {
	ipcMain.handle(
		"get-window-fullscreen",
		(event) => BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false,
	);
	ipcMain.handle("app:getVersion", () => {
		return app.getVersion();
	});

	ipcMain.handle("get-window-chrome", (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		return {
			customControls: process.platform === "win32" || process.platform === "linux",
			maximized: win?.isMaximized() ?? false,
			trafficLightsVisible:
				process.platform === "darwin" &&
				!!win &&
				!win.isFullScreen() &&
				!win.isSimpleFullScreen(),
		};
	});
	ipcMain.handle("window-control", (event, action: unknown) => ({
		success: applyWindowControl(BrowserWindow.fromWebContents(event.sender), action),
	}));

	ipcMain.handle("get-platform", () => {
		return process.platform;
	});

	ipcMain.on("app-settings:get", (event, key: unknown) => {
		try {
			if (typeof key !== "string" || key.length === 0) {
				event.returnValue = { success: false, value: null };
				return;
			}

			const result = readAppSettingsStoreWithStatus();
			if (!result.success) {
				event.returnValue = { success: false, value: null };
				return;
			}
			const store = result.store;
			const found = hasAppSetting(store, key);
			event.returnValue = {
				success: true,
				found,
				value: found ? store[key] : null,
			};
		} catch (error) {
			console.error("Failed to read app setting:", error);
			event.returnValue = { success: false, value: null };
		}
	});

	ipcMain.on("app-settings:set", (event, key: unknown, value: unknown, expected: unknown) => {
		try {
			if (typeof key !== "string" || key.length === 0) {
				event.returnValue = { success: false };
				return;
			}

			if (expected === undefined) {
				event.returnValue = { success: writeAppSetting(key, value) };
				return;
			}
			if (
				!expected ||
				typeof expected !== "object" ||
				!("found" in expected) ||
				typeof expected.found !== "boolean" ||
				!("value" in expected)
			) {
				event.returnValue = { success: false };
				return;
			}
			event.returnValue = {
				success: writeAppSetting(key, value, {
					found: expected.found,
					value: expected.value,
				}),
			};
		} catch (error) {
			console.error("Failed to save app setting:", error);
			event.returnValue = { success: false };
		}
	});

	// ---------------------------------------------------------------------------
	// Cursor hiding for the browser-capture fallback.
	// The IPC promise resolves only after the cursor hide attempt completes.
	// ---------------------------------------------------------------------------
	ipcMain.handle("hide-cursor", () => {
		if (process.platform !== "win32") {
			return { success: true };
		}

		return { success: hideCursor() };
	});

	ipcMain.handle("get-shortcuts", async () => {
		try {
			const data = await fs.readFile(SHORTCUTS_FILE, "utf-8");
			return parseJsonWithByteOrderMark(data);
		} catch {
			return null;
		}
	});

	ipcMain.handle("save-shortcuts", async (_, shortcuts: unknown) => {
		try {
			await fs.writeFile(SHORTCUTS_FILE, JSON.stringify(shortcuts, null, 2), "utf-8");
			return { success: true };
		} catch (error) {
			console.error("Failed to save shortcuts:", error);
			return { success: false, error: String(error) };
		}
	});

	// ---------------------------------------------------------------------------
	// Countdown timer before recording
	// ---------------------------------------------------------------------------
	ipcMain.handle("get-recording-preferences", async () => {
		try {
			const parsed = await recordingPreferencesStore.read();
			return {
				success: true,
				microphoneEnabled: parsed.microphoneEnabled === true,
				microphoneDeviceId:
					typeof parsed.microphoneDeviceId === "string"
						? parsed.microphoneDeviceId
						: undefined,
				systemAudioEnabled: parsed.systemAudioEnabled === true,
				webcamEnabled: parsed.webcamEnabled === true,
				webcamDeviceId:
					typeof parsed.webcamDeviceId === "string" ? parsed.webcamDeviceId : undefined,
				// Shown by default; only an explicit "hide" is remembered as hidden.
				floatingWebcamPreviewVisible: parsed.floatingWebcamPreviewVisible !== false,
				typingActivitySupported:
					process.platform === "win32" ||
					(process.platform === "linux" && hasX11Display(process.env)),
				typingActivityEnabled: parsed.typingActivityEnabled === true,
			};
		} catch {
			return {
				success: true,
				microphoneEnabled: false,
				microphoneDeviceId: undefined,
				systemAudioEnabled: false,
				webcamEnabled: false,
				webcamDeviceId: undefined,
				floatingWebcamPreviewVisible: true,
			};
		}
	});

	ipcMain.handle("get-recording-audio-lab-config", () => {
		return getBrowserMicrophoneProfileFromEnv();
	});

	ipcMain.handle("set-recording-preferences", async (event, prefs: RecordingPreferencesPatch) => {
		if (prefs?.typingActivityEnabled === true && !isTrustedRenderer(event))
			return { success: false, error: "Untrusted recording caller" };
		try {
			await recordingPreferencesStore.update(prefs);
			return { success: true };
		} catch (error) {
			console.error("Failed to save recording preferences:", error);
			return { success: false, error: String(error) };
		}
	});

	ipcMain.handle("get-countdown-delay", async () => {
		try {
			const content = await fs.readFile(COUNTDOWN_SETTINGS_FILE, "utf-8");
			const parsed = parseJsonWithByteOrderMark<{ delay?: number }>(content);
			return { success: true, delay: parsed.delay ?? 3 };
		} catch {
			return { success: true, delay: 3 };
		}
	});

	ipcMain.handle("set-countdown-delay", async (_, delay: number) => {
		try {
			await fs.writeFile(
				COUNTDOWN_SETTINGS_FILE,
				JSON.stringify({ delay }, null, 2),
				"utf-8",
			);
			return { success: true };
		} catch (error) {
			console.error("Failed to save countdown delay:", error);
			return { success: false, error: String(error) };
		}
	});

	const countdown = createCountdownController((remaining) => {
		setCountdownRemaining(remaining);
		setCountdownInProgress(remaining !== null);
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
			try {
				win.webContents.send("countdown-tick", remaining ?? 0);
			} catch (error) {
				console.warn("Could not deliver countdown tick:", error);
			}
		}
	});
	ipcMain.handle("start-countdown", async (event, seconds: number) => {
		if (countdownInProgress) return countdown.start(seconds);
		const owner = event.sender;
		if (owner.isDestroyed()) return { success: false, cancelled: true };
		const cancel = () => countdown.cancel();
		owner.once("destroyed", cancel);
		owner.once("render-process-gone", cancel);
		try {
			const result = await countdown.start(seconds);
			if (!result.success) recordingFocus.stop();
			return result;
		} finally {
			owner.removeListener("destroyed", cancel);
			owner.removeListener("render-process-gone", cancel);
		}
	});
	ipcMain.handle("cancel-countdown", () => {
		recordingFocus.stop();
		return countdown.cancel();
	});

	ipcMain.handle("get-active-countdown", () => {
		return {
			success: true,
			seconds: countdownInProgress ? countdownRemaining : null,
		};
	});
}
