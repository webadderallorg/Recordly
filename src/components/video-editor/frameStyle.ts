import { FillGradient, type Graphics } from "pixi.js";
import { drawSquircleOnGraphics } from "@/lib/geometry/squircle";
import type { FrameStyle } from "./types";

export const FRAME_STYLES: readonly FrameStyle[] = [
	"default",
	"glass-light",
	"glass-dark",
	"outline",
	"border",
	"border-dark",
];

/** Scene width the ring sizes below are authored at, shared with the video shadow. */
export const FRAME_STYLE_REFERENCE_WIDTH = 640;

export interface FrameStyleRing {
	/** Gap between the video edge and the ring's inner edge. */
	offset: number;
	width: number;
	color: number;
	alpha: number;
	/** Alpha at the bottom edge; glass fades top to bottom as if lit from above. */
	alphaEnd?: number;
}

const FRAME_STYLE_RINGS: Record<FrameStyle, readonly FrameStyleRing[]> = {
	default: [],
	"glass-light": [
		{ offset: 0, width: 8, color: 0xffffff, alpha: 0.36, alphaEnd: 0.16 },
		{ offset: 0, width: 0.75, color: 0xffffff, alpha: 0.5, alphaEnd: 0.24 },
		{ offset: 7.25, width: 0.75, color: 0xffffff, alpha: 0.46, alphaEnd: 0.1 },
	],
	"glass-dark": [
		{ offset: 0, width: 8, color: 0x000000, alpha: 0.26, alphaEnd: 0.44 },
		{ offset: 0, width: 0.75, color: 0xffffff, alpha: 0.26, alphaEnd: 0.08 },
		{ offset: 7.25, width: 0.75, color: 0xffffff, alpha: 0.22, alphaEnd: 0.04 },
	],
	outline: [{ offset: 3.5, width: 1.25, color: 0xffffff, alpha: 0.72 }],
	border: [
		{ offset: 0, width: 5, color: 0xffffff, alpha: 1 },
		{ offset: 5, width: 3.5, color: 0xffffff, alpha: 0.32 },
	],
	"border-dark": [
		{ offset: 0, width: 5, color: 0x18181b, alpha: 1 },
		{ offset: 5, width: 3.5, color: 0x000000, alpha: 0.32 },
	],
};

export function getFrameStyleRings(style: FrameStyle): readonly FrameStyleRing[] {
	return FRAME_STYLE_RINGS[style] ?? [];
}

export function getFrameStyleScale(sceneWidth: number): number {
	return Number.isFinite(sceneWidth) ? Math.max(0, sceneWidth) / FRAME_STYLE_REFERENCE_WIDTH : 0;
}

/** How far the opaque part of a style reaches past the video edge, in scene pixels. */
export function getFrameStyleShadowOutset(style: FrameStyle, sceneWidth: number): number {
	const scale = getFrameStyleScale(sceneWidth);
	return getFrameStyleRings(style).reduce(
		(outset, ring) =>
			ring.alpha >= 1 ? Math.max(outset, (ring.offset + ring.width) * scale) : outset,
		0,
	);
}

interface FrameStyleContour {
	x: number;
	y: number;
	width: number;
	height: number;
	radius: number;
}

function inflateContour(contour: FrameStyleContour, distance: number): FrameStyleContour {
	return {
		x: contour.x - distance,
		y: contour.y - distance,
		width: contour.width + distance * 2,
		height: contour.height + distance * 2,
		// A square video keeps square rings instead of growing rounded corners.
		radius: contour.radius > 0 ? contour.radius + distance : 0,
	};
}

const ringGradients = new Map<string, FillGradient>();

function getRingFill(ring: FrameStyleRing) {
	if (ring.alphaEnd === undefined) return { color: ring.color, alpha: ring.alpha };
	const key = `${ring.color}:${ring.alpha}:${ring.alphaEnd}`;
	let gradient = ringGradients.get(key);
	if (!gradient) {
		const rgb = [ring.color >> 16, (ring.color >> 8) & 0xff, ring.color & 0xff].join(", ");
		// Local space spans the ring's own bounds, so one gradient serves every size.
		gradient = new FillGradient({
			type: "linear",
			start: { x: 0, y: 0 },
			end: { x: 0, y: 1 },
			textureSpace: "local",
			colorStops: [
				{ offset: 0, color: `rgba(${rgb}, ${ring.alpha})` },
				{ offset: 1, color: `rgba(${rgb}, ${ring.alphaEnd})` },
			],
		});
		ringGradients.set(key, gradient);
	}
	return gradient;
}

export function drawFrameStyleOnGraphics(
	graphics: Graphics,
	style: FrameStyle,
	contour: FrameStyleContour,
	sceneWidth: number,
) {
	graphics.clear();
	const scale = getFrameStyleScale(sceneWidth);
	if (scale <= 0 || contour.width <= 0 || contour.height <= 0) return;

	for (const ring of getFrameStyleRings(style)) {
		const inner = ring.offset * scale;
		const outer = inner + ring.width * scale;
		drawSquircleOnGraphics(graphics, inflateContour(contour, outer));
		graphics.fill(getRingFill(ring));
		drawSquircleOnGraphics(graphics, inflateContour(contour, inner));
		graphics.cut();
	}
}
