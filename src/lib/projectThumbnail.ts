import { PADDING_SCALE_FACTOR } from "./paddingScale";
/** Shared by thumbnail generation and the persisted-preview freshness check. */
export const PROJECT_THUMBNAIL_WIDTH = 640;
export const PROJECT_THUMBNAIL_HEIGHT = 480;
export const PROJECT_THUMBNAIL_RENDER_VERSION = "first-frame-p70-v4";

// This is the editor's linked padding slider value, not a percentage of pixels per side.
export const THUMBNAIL_PADDING = 70;
export const PROJECT_THUMBNAIL_FRAME = {
	width: PROJECT_THUMBNAIL_WIDTH,
	height: PROJECT_THUMBNAIL_HEIGHT,
	padding: THUMBNAIL_PADDING,
} as const;

export function thumbnailContentSize(width: number, height: number) {
	const scale = 1 - (2 * PADDING_SCALE_FACTOR * THUMBNAIL_PADDING) / 100;
	return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
