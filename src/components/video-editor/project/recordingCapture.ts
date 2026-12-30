import type { MutableRefObject } from "react";
import type { CaptureMetadata } from "@/shared/iosCapture";
import { fromFileUrl, normalizeProjectCaptureMetadata } from "../projectPersistence";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useProjectState } from "../state/useProjectState";
import type { useTimelineState } from "../state/useTimelineState";
import { DEFAULT_CROP_REGION, DEFAULT_WEBCAM_TIME_OFFSET_MS } from "../types";
import { shouldLoopWebcamSource } from "../videoPlayback/webcamSync";

// A blocked recording handoff can leave another video's session active.
export async function matchingRecordingSession(sourcePath: string) {
	const result = await window.electronAPI.getCurrentRecordingSession?.();
	const session = result?.success ? result.session : undefined;
	return session?.videoPath && fromFileUrl(session.videoPath) === sourcePath ? session : null;
}

export type FreshDeviceState = {
	project: ReturnType<typeof useProjectState>;
	appearance: ReturnType<typeof useAppearanceState>;
	timeline: ReturnType<typeof useTimelineState>;
	restoringPreferencesRef: MutableRefObject<boolean>;
};

export function applyFreshDeviceDefaults(
	metadata: CaptureMetadata | undefined,
	{ project, appearance, timeline, restoringPreferencesRef }: FreshDeviceState,
) {
	const captureMetadata = normalizeProjectCaptureMetadata(metadata);
	if (!captureMetadata && !appearance.deviceDefaultsActive) return;
	// Imports can outlive the appearance snapshot captured before IPC. Suppress
	// the whole transition. Each import also replaces the webcam settings object,
	// so the preference effect consumes this flag even on consecutive phone takes.
	restoringPreferencesRef.current = true;
	appearance.setDeviceDefaults(Boolean(captureMetadata));
	if (!captureMetadata) return;
	project.setCaptureMetadata(captureMetadata);
	appearance.setCropRegion({ ...DEFAULT_CROP_REGION });
	timeline.setCursorTelemetry([]);
	timeline.setCursorTelemetrySourcePath(null);
}

export function restoreRecordingWebcam(
	appearance: FreshDeviceState["appearance"],
	sourcePath: string,
	session: RendererRecordingSessionData | null,
) {
	const webcamPath = session?.webcamPath ? fromFileUrl(session.webcamPath) : null;
	const timeOffsetMs = session?.timeOffsetMs ?? DEFAULT_WEBCAM_TIME_OFFSET_MS;
	appearance.setWebcam((previous) => ({
		...previous,
		hideAfterMs: undefined,
		visibleRanges: undefined,
		enabled: Boolean(webcamPath),
		sourcePath: webcamPath,
		loop: shouldLoopWebcamSource(sourcePath, webcamPath, timeOffsetMs),
		timeOffsetMs,
	}));
}
