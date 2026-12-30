import { BrowserWindow } from "electron";
import {
	RECORD_SHORTCUTS_SETTING,
	shouldRecordShortcuts,
} from "../../../../src/shared/recordingShortcuts";
import { hasAppSetting, readAppSettingsStoreWithStatus } from "../../../appSettingsStore";
import { showCursor } from "../../../cursorHider";
import { hideAreaRecordingBorder, showAreaRecordingBorder } from "../../../windows";
import { startWindowBoundsCapture, stopWindowBoundsCapture } from "../../cursor/bounds";
import { startInteractionCapture, stopInteractionCapture } from "../../cursor/interaction";
import { startNativeCursorMonitor, stopNativeCursorMonitor } from "../../cursor/monitor";
import {
	clearActiveCursorTelemetry,
	clearPendingRecordingDrawings,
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
import {
	closeDrawingOverlay,
	retryPendingDrawings,
	setRecordingDrawingShortcutActive,
} from "../drawingOverlay";
import { recordingFocus } from "../focus";
import { isLinuxPortalCaptureActive } from "../linuxPortal";
import { setRecordingZoomShortcutActive } from "../zoomShortcut";

import type { RecordingHandlerContext } from "./handlerContext";

function startRecordingCursorCapture(recordingStartedAtMs?: number, browser = false) {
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
	startWindowBoundsCapture(retryPendingDrawings);
	const settings = readAppSettingsStoreWithStatus();
	const shortcuts = shouldRecordShortcuts(
		settings.success
			? {
					found: hasAppSetting(settings.store, RECORD_SHORTCUTS_SETTING),
					value: settings.store[RECORD_SHORTCUTS_SETTING],
				}
			: undefined,
	);
	void startNativeCursorMonitor(shortcuts);
	setIsCursorCaptureActive(true);
	clearActiveCursorTelemetry();
	if (!browser) {
		clearPendingRecordingDrawings();
		setPendingCursorSamples([]);
	}
	setCursorCaptureStartTimeMs(startedAtMs);
	resetCursorCaptureClock();
	setLinuxCursorScreenPoint(null);
	setLastLeftClick(null);
	sampleCursorPoint();
	startCursorSampling();
	void startInteractionCapture(shortcuts);
}

export function beginWindowsRecordingCursorCapture() {
	if (windowsNativeCaptureActive && !isCursorCaptureActive) startRecordingCursorCapture();
}

export function applyRecordingState(
	context: Pick<RecordingHandlerContext, "sessionLock" | "ownerRecovery">,
	recording: boolean,
	ownerId?: number,
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
	recordingStartedAtMs?: number,
	browser = false,
) {
	const { sessionLock, ownerRecovery } = context;

	sessionLock.setRecording(ownerId, recording);
	ownerRecovery.setUserRecording(recording, ownerId);
	if (recording) {
		void recordingFocus.start(selectedSource);
		if (
			!isLinuxPortalCaptureActive() &&
			(!windowsNativeCaptureActive || !isCursorCaptureActive)
		) {
			startRecordingCursorCapture(recordingStartedAtMs, browser);
		}
	} else {
		// Save the board before cursor capture stops and its clock is reset.
		closeDrawingOverlay();
		setIsCursorCaptureActive(false);
		stopCursorCapture();
		stopInteractionCapture();
		stopWindowBoundsCapture();
		stopNativeCursorMonitor();
		showCursor();
		setLinuxCursorScreenPoint(null);
		resetCursorCaptureClock();
		if (!browser) snapshotCursorTelemetryForPersistence();
		clearActiveCursorTelemetry();
	}

	setRecordingZoomShortcutActive(recording);
	// Electron cannot exclude the overlay on Linux. Portal capture also lacks a cursor clock.
	const supportsContentProtection = process.platform === "darwin" || process.platform === "win32";
	setRecordingDrawingShortcutActive(
		recording,
		supportsContentProtection && !isLinuxPortalCaptureActive(),
	);
	if (!recording) recordingFocus.stop();
	const source = selectedSource || { name: "Screen" };
	const recordingArea = recording ? getSourceArea(selectedSource) : null;
	if (recordingArea) {
		showAreaRecordingBorder(recordingArea);
	} else {
		hideAreaRecordingBorder();
	}
	BrowserWindow.getAllWindows().forEach((window) => {
		if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
			window.webContents.send("recording-state-changed", {
				recording,
				sourceName: source.name,
			});
		}
	});

	if (onRecordingStateChange) {
		onRecordingStateChange(recording, source.name);
	}
}
