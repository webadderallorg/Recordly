import type { CursorTelemetryPoint } from "../types";

/** Shortcut markers are kept apart from pointer samples and never evicted. */
export function isRecordingMarkerSample(sample: Partial<CursorTelemetryPoint> | null | undefined) {
	return (
		sample?.interactionType === "manual-zoom" || sample?.interactionType === "mistake-marker"
	);
}
