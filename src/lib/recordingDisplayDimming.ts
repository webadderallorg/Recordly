export const RECORDING_DISPLAY_DIMMING_KEY = "recordingDisplayDimming";
export const DEFAULT_DIMMING_INTENSITY = 38;

export function parseRecordingDisplayDimming(value: unknown) {
	const enabled = value && typeof value === "object" && "enabled" in value ? value.enabled : null;
	const intensity =
		value && typeof value === "object" && "intensity" in value ? value.intensity : null;
	return {
		enabled: enabled !== false,
		intensity:
			typeof intensity === "number" &&
			Number.isInteger(intensity) &&
			intensity >= 1 &&
			intensity <= 100
				? intensity
				: DEFAULT_DIMMING_INTENSITY,
	};
}
