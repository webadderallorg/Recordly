import fs from "node:fs/promises";
import { BrowserWindow, globalShortcut } from "electron";
import {
	DEFAULT_PAUSE_RECORDING_SHORTCUT,
	formatGlobalShortcut,
	GLOBAL_SHORTCUT_ERROR_MESSAGES,
	type GlobalShortcutBinding,
	type GlobalShortcutErrorCode,
	globalShortcutErrorCode,
	globalShortcutsEqual,
	normalizeGlobalShortcut,
	type RecordingShortcuts,
	toAccelerator,
	ZOOM_MARKER_SHORTCUT,
} from "../../../src/lib/globalShortcut";
import { RECORDING_SHORTCUTS_FILE } from "../constants";

/** Global hotkey that toggles pause/resume while a recording is active. */
export const TOGGLE_PAUSE_RECORDING_CHANNEL = "toggle-pause-recording-from-shortcut";
export const RECORDING_SHORTCUTS_CHANGED_CHANNEL = "recording-shortcuts-changed";
/** Sent with the formatted binding when the pause shortcut can't be claimed for a recording. */
export const RECORDING_PAUSE_SHORTCUT_UNAVAILABLE_CHANNEL = "recording-pause-shortcut-unavailable";

let shortcuts: RecordingShortcuts = { pauseRecording: DEFAULT_PAUSE_RECORDING_SHORTCUT };
let active = false;
let registeredAccelerator: string | null = null;
let lastToggleAt = Number.NEGATIVE_INFINITY;

function broadcast(channel: string, payload?: unknown) {
	// Capture belongs to the HUD, which can outlive the current main/editor window.
	for (const win of BrowserWindow.getAllWindows()) {
		if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
			win.webContents.send(channel, payload);
		}
	}
}

function onShortcut() {
	// Ignore key repeat / double taps while the native pause round-trip is in flight.
	const now = Date.now();
	if (now - lastToggleAt < 400) return;
	lastToggleAt = now;
	broadcast(TOGGLE_PAUSE_RECORDING_CHANNEL);
}

function unregister() {
	if (registeredAccelerator) globalShortcut.unregister(registeredAccelerator);
	registeredAccelerator = null;
}

function register(binding: GlobalShortcutBinding | null) {
	unregister();
	if (!binding) return true;
	const accelerator = toAccelerator(binding);
	try {
		if (!globalShortcut.register(accelerator, onShortcut)) {
			console.warn(`Could not register recording pause shortcut ${accelerator}.`);
			return false;
		}
		registeredAccelerator = accelerator;
		return true;
	} catch (error) {
		console.warn(`Could not register recording pause shortcut ${accelerator}:`, error);
		return false;
	}
}

// Registers the configured shortcut for the active recording. If that fails (another app may
// own it, or the system refuses global shortcuts), the HUD is told, so the user knows to pause
// with its button instead.
function registerForRecording() {
	const binding = shortcuts.pauseRecording;
	if (register(binding) || !binding) return;
	broadcast(
		RECORDING_PAUSE_SHORTCUT_UNAVAILABLE_CHANNEL,
		formatGlobalShortcut(binding, process.platform === "darwin"),
	);
}

export function setRecordingPauseShortcutActive(next: boolean) {
	if (next === active) return;
	active = next;
	lastToggleAt = Number.NEGATIVE_INFINITY;
	if (next) registerForRecording();
	else unregister();
}

export function getRecordingShortcuts(): Promise<RecordingShortcuts> {
	// Wait for the startup load (and any save in flight), so a window that asks early
	// doesn't get the default binding and then never hear about the stored one.
	return enqueue(async () => shortcuts);
}

function parseStored(value: unknown): RecordingShortcuts {
	if (!value || typeof value !== "object" || !("pauseRecording" in value))
		return { pauseRecording: DEFAULT_PAUSE_RECORDING_SHORTCUT };
	const stored = (value as { pauseRecording: unknown }).pauseRecording;
	if (stored === null) return { pauseRecording: null };
	if (globalShortcutErrorCode(stored))
		return { pauseRecording: DEFAULT_PAUSE_RECORDING_SHORTCUT };
	return { pauseRecording: normalizeGlobalShortcut(stored as GlobalShortcutBinding) };
}

export function loadRecordingShortcuts(): Promise<RecordingShortcuts> {
	// Queued with saves, so a slow startup read cannot overwrite a newer saved binding.
	return enqueue(readRecordingShortcuts);
}

async function readRecordingShortcuts() {
	try {
		const raw = await fs.readFile(RECORDING_SHORTCUTS_FILE, "utf-8");
		shortcuts = parseStored(JSON.parse(raw.replace(/^\uFEFF/, "")));
	} catch {
		shortcuts = { pauseRecording: DEFAULT_PAUSE_RECORDING_SHORTCUT };
	}
	if (active) registerForRecording();
	return shortcuts;
}

/**
 * Changes the pause shortcut. `null` turns it off. The new key combination is
 * checked against the OS: if another app already owns it, nothing changes.
 */
type SaveResult =
	| { success: true; shortcuts: RecordingShortcuts }
	| { success: false; error: string; code: GlobalShortcutErrorCode };

function failure(code: GlobalShortcutErrorCode): SaveResult {
	return { success: false, error: GLOBAL_SHORTCUT_ERROR_MESSAGES[code], code };
}
let queue: Promise<unknown> = Promise.resolve();

// One load or save at a time, so each one registers, writes and rolls back against settled state.
function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const result = queue.then(task);
	queue = result.catch(() => undefined);
	return result;
}

export function setRecordingPauseShortcut(binding: unknown): Promise<SaveResult> {
	return enqueue(() => saveRecordingPauseShortcut(binding));
}

async function saveRecordingPauseShortcut(binding: unknown): Promise<SaveResult> {
	let next: GlobalShortcutBinding | null = null;
	if (binding !== null) {
		const invalid = globalShortcutErrorCode(binding);
		if (invalid) return failure(invalid);
		next = normalizeGlobalShortcut(binding as GlobalShortcutBinding);
		if (globalShortcutsEqual(next, ZOOM_MARKER_SHORTCUT)) return failure("zoomMarkerConflict");
	}

	const previous = shortcuts.pauseRecording;
	const unchanged =
		previous === next || (previous && next && globalShortcutsEqual(previous, next));
	if (!unchanged && next) {
		// Probe the combination so a shortcut owned by another app is rejected now,
		// instead of silently failing at the start of the next recording.
		const accelerator = toAccelerator(next);
		if (active) {
			if (!register(next)) {
				// Restore the current shortcut; if that fails too, the HUD says so.
				registerForRecording();
				return failure("inUse");
			}
		} else {
			let available = false;
			try {
				available = globalShortcut.register(accelerator, () => undefined);
			} finally {
				if (available) globalShortcut.unregister(accelerator);
			}
			if (!available) return failure("inUse");
		}
	} else if (!next && active) {
		unregister();
	}

	shortcuts = { pauseRecording: next };
	try {
		await fs.writeFile(RECORDING_SHORTCUTS_FILE, JSON.stringify(shortcuts, null, 2), "utf-8");
	} catch (error) {
		console.error("Failed to save recording shortcuts:", error);
		// Keep the shortcut the settings still show working.
		shortcuts = { pauseRecording: previous };
		if (active && !unchanged) registerForRecording();
		return failure("saveFailed");
	}
	broadcast(RECORDING_SHORTCUTS_CHANGED_CHANNEL, shortcuts);
	return { success: true, shortcuts };
}
