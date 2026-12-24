import { DEFAULT_CURSOR_ZOOM_SCALING } from "../types";

export const CURSOR_REFERENCE_VIEWPORT_WIDTH = 1920;

const MIN_CAMERA_SCALE = 0.01;

export function getCursorViewportScale(viewportWidth: number, minimumScale = 0): number {
	return Math.max(minimumScale, Math.max(0, viewportWidth) / CURSOR_REFERENCE_VIEWPORT_WIDTH);
}

/**
 * Clamps the "grow with zoom" amount to [0, 1]. 0 keeps the cursor at a
 * constant on-screen size; 1 lets the camera zoom magnify it fully.
 */
export function normalizeCursorZoomScaling(zoomScaling: number): number {
	if (!Number.isFinite(zoomScaling)) {
		return DEFAULT_CURSOR_ZOOM_SCALING;
	}

	return Math.min(1, Math.max(0, zoomScaling));
}

/**
 * The cursor is drawn inside the camera container, so zooming the camera also
 * magnifies the cursor. Multiplying the cursor's local size by this factor
 * counteracts the camera scale. With zoomScaling = 0 the camera scale is
 * cancelled completely and the cursor keeps the same on-screen size at every
 * zoom level; with zoomScaling = 1 nothing is cancelled and the cursor grows
 * with the zoom. Values in between give an on-screen size of
 * cameraScale^zoomScaling, so a 2x zoom at 50% grows the cursor by about 1.41x.
 */
export function getCursorZoomCompensation(
	cameraScale: number,
	zoomScaling = DEFAULT_CURSOR_ZOOM_SCALING,
): number {
	if (!Number.isFinite(cameraScale) || cameraScale <= 0) {
		return 1;
	}

	const followAmount = normalizeCursorZoomScaling(zoomScaling);
	if (followAmount >= 1) {
		return 1;
	}

	return Math.max(MIN_CAMERA_SCALE, cameraScale) ** (followAmount - 1);
}
