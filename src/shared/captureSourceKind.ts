type CaptureSource = { id?: string; sourceType?: string } | null | undefined;

export function isWindowCaptureSource(source: CaptureSource): boolean {
	return source?.sourceType === "window" || source?.id?.startsWith("window:") === true;
}

export function isAreaCaptureSource(source: CaptureSource): boolean {
	return source?.sourceType === "area" || source?.id?.startsWith("area:") === true;
}

// Browser capture cannot preserve the bounds of a fixed Windows recording.
export function isFixedRegionSource(source: CaptureSource): boolean {
	return isWindowCaptureSource(source) || isAreaCaptureSource(source);
}
