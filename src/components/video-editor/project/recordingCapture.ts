import type { MutableRefObject } from "react";
import type { CaptureMetadata } from "@/shared/iosCapture";
import { fromFileUrl, normalizeProjectCaptureMetadata } from "../projectPersistence";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useProjectState } from "../state/useProjectState";
import type { useTimelineState } from "../state/useTimelineState";
import { DEFAULT_CROP_REGION } from "../types";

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
	// Keep mobile defaults local to this take when the editor saves preferences.
	// Reapplying identical defaults won't trigger the preference effect. Don't
	// leave a stale flag that would swallow the user's next explicit edit.
	if (!captureMetadata || appearance.showCursor || appearance.borderRadius !== 0)
		restoringPreferencesRef.current = true;
	appearance.setDeviceDefaults(Boolean(captureMetadata));
	if (!captureMetadata) return;
	project.setCaptureMetadata(captureMetadata);
	appearance.setCropRegion({ ...DEFAULT_CROP_REGION });
	timeline.setCursorTelemetry([]);
	timeline.setCursorTelemetrySourcePath(null);
}
