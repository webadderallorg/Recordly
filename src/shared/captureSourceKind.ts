export function isWindowCaptureSource(
	source: { id?: string; sourceType?: string } | null | undefined,
): boolean {
	return source?.sourceType === "window" || source?.id?.startsWith("window:") === true;
}
