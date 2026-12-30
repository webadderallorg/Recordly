import { isCommand } from "../../../src/shared/recordingShortcuts";
import type { CursorTelemetryPoint } from "../types";

/** Shortcut markers are kept apart from pointer samples and never evicted. */
export function isRecordingMarkerSample(sample: Partial<CursorTelemetryPoint> | null | undefined) {
	return (
		isCommand(sample?.shortcut?.command) ||
		sample?.interactionType === "manual-zoom" ||
		sample?.interactionType === "mistake-marker"
	);
}
