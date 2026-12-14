import { BrowserWindow } from "electron";
import { showCursor } from "../../../cursorHider";
import { hideAreaRecordingBorder, showAreaRecordingBorder } from "../../../windows";
import { startWindowBoundsCapture, stopWindowBoundsCapture } from "../../cursor/bounds";
import {
	getHyprlandRequestSocketPath,
	resolveHyprlandCursorCaptureEpochMs,
	startHyprlandCursorProvider,
	stopHyprlandCursorProvider,
} from "../../cursor/hyprland";
import { startInteractionCapture, stopInteractionCapture } from "../../cursor/interaction";
import { startNativeCursorMonitor, stopNativeCursorMonitor } from "../../cursor/monitor";
import {
	clearActiveCursorTelemetry,
	resetCursorCaptureClock,
	sampleCursorPoint,
	snapshotCursorTelemetryForPersistence,
	startCursorSampling,
	stopCursorCapture,
} from "../../cursor/telemetry";
import { getSourceArea } from "../../sourceArea";
import {
	isCursorCaptureActive,
	selectedSource,
	setCursorCaptureStartTimeMs,
	setIsCursorCaptureActive,
	setLastLeftClick,
	setLinuxCursorScreenPoint,
	setPendingCursorSamples,
	windowsNativeCaptureActive,
} from "../../state";
import { recordingFocus } from "../focus";
import { isLinuxPortalCaptureActive } from "../linuxPortal";
import { setRecordingZoomShortcutActive } from "../zoomShortcut";

import type { RecordingHandlerContext } from "./handlerContext";

let cursorCaptureGeneration = 0;

function beginRecordingCursorSampling() {
	sampleCursorPoint();
	startCursorSampling();
	void startInteractionCapture();
}

/**
 * Resolves whether a compositor cursor provider is feeding telemetry, so the
 * renderer can show the editor cursor overlay for a stream recorded without one.
 */
function startRecordingCursorCapture(recordingStartedAtMs?: number): boolean | Promise<boolean> {
	const captureGeneration = ++cursorCaptureGeneration;
	const now = Date.now();
	const startedAtMs =
		recordingStartedAtMs !== undefined &&
		Number.isSafeInteger(recordingStartedAtMs) &&
		recordingStartedAtMs > 0 &&
		recordingStartedAtMs <= now
			? recordingStartedAtMs
			: now;
	stopCursorCapture();
	stopInteractionCapture();
	startWindowBoundsCapture();
	void startNativeCursorMonitor();
	setIsCursorCaptureActive(true);
	clearActiveCursorTelemetry();
	setPendingCursorSamples([]);
	setCursorCaptureStartTimeMs(startedAtMs);
	resetCursorCaptureClock();
	setLinuxCursorScreenPoint(null);
	setLastLeftClick(null);
	if (!getHyprlandRequestSocketPath(process.env)) {
		beginRecordingCursorSampling();
		return false;
	}

	// Electron cannot see the cursor outside its own windows on native Wayland,
	// so Hyprland's IPC socket provides positions before the first sample.
	return startHyprlandCursorProvider().then(
		(hyprlandCursorProviderStarted) => {
			if (captureGeneration !== cursorCaptureGeneration || !isCursorCaptureActive) {
				return false;
			}
			if (hyprlandCursorProviderStarted) {
				setCursorCaptureStartTimeMs(resolveHyprlandCursorCaptureEpochMs(startedAtMs));
			}
			beginRecordingCursorSampling();
			return hyprlandCursorProviderStarted;
		},
		() => {
			if (captureGeneration !== cursorCaptureGeneration || !isCursorCaptureActive) {
				return false;
			}
			beginRecordingCursorSampling();
			return false;
		},
	);
}

export function beginWindowsRecordingCursorCapture() {
	if (windowsNativeCaptureActive && !isCursorCaptureActive) void startRecordingCursorCapture();
}

export function applyRecordingState(
	context: Pick<RecordingHandlerContext, "sessionLock" | "ownerRecovery">,
	recording: boolean,
	ownerId?: number,
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
	recordingStartedAtMs?: number,
): Promise<{ cursorOverlayAvailable: boolean }> {
	const { sessionLock, ownerRecovery } = context;
	let cursorOverlayAvailable: boolean | Promise<boolean> = false;

	sessionLock.setRecording(ownerId, recording);
	ownerRecovery.setUserRecording(recording, ownerId);
	if (recording) {
		void recordingFocus.start(selectedSource);
		if (
			!isLinuxPortalCaptureActive() &&
			(!windowsNativeCaptureActive || !isCursorCaptureActive)
		) {
			cursorOverlayAvailable = startRecordingCursorCapture(recordingStartedAtMs);
		}
	} else {
		cursorCaptureGeneration += 1;
		setIsCursorCaptureActive(false);
		stopCursorCapture();
		stopInteractionCapture();
		stopHyprlandCursorProvider();
		stopWindowBoundsCapture();
		stopNativeCursorMonitor();
		showCursor();
		setLinuxCursorScreenPoint(null);
		resetCursorCaptureClock();
		snapshotCursorTelemetryForPersistence();
		clearActiveCursorTelemetry();
	}

	setRecordingZoomShortcutActive(recording);
	if (!recording) recordingFocus.stop();
	const source = selectedSource || { name: "Screen" };
	const recordingArea = recording ? getSourceArea(selectedSource) : null;
	if (recordingArea) {
		showAreaRecordingBorder(recordingArea);
	} else {
		hideAreaRecordingBorder();
	}
	BrowserWindow.getAllWindows().forEach((window) => {
		if (!window.isDestroyed()) {
			window.webContents.send("recording-state-changed", {
				recording,
				sourceName: source.name,
			});
		}
	});

	if (onRecordingStateChange) {
		onRecordingStateChange(recording, source.name);
	}

	return Promise.resolve(cursorOverlayAvailable).then((available) => ({
		cursorOverlayAvailable: available,
	}));
}
