import { globalShortcut } from "electron";
import { captureRecordingMistakeMarker } from "../cursor/telemetry";
import { isLinuxPortalCaptureActive } from "./linuxPortal";

export const RECORDING_MISTAKE_ACCELERATOR = "CommandOrControl+Alt+X";
const accelerator = RECORDING_MISTAKE_ACCELERATOR;
let registered = false;
let lastMarkerAt = Number.NEGATIVE_INFINITY;

export function setRecordingMistakeShortcutActive(active: boolean) {
	if (active === registered) return;
	if (!active) {
		globalShortcut.unregister(accelerator);
		registered = false;
		lastMarkerAt = Number.NEGATIVE_INFINITY;
		return;
	}

	try {
		registered = globalShortcut.register(accelerator, () => {
			// The portal recorder keeps its own clock in a helper process.
			if (isLinuxPortalCaptureActive()) return;
			const now = Date.now();
			if (now - lastMarkerAt >= 500 && captureRecordingMistakeMarker(now)) {
				lastMarkerAt = now;
			}
		});
		if (!registered)
			console.warn(`Could not register recording mistake shortcut ${accelerator}.`);
	} catch (error) {
		console.warn(`Could not register recording mistake shortcut ${accelerator}:`, error);
	}
}
