import { Application, Graphics, Sprite } from "pixi.js";
import { drawSquircleOnGraphics, getClampedCornerRadius } from "@/lib/geometry/squircle";
import { PADDING_SCALE_FACTOR } from "@/lib/paddingScale";
import { drawFrameStyleOnGraphics, getFrameStyleRings, getFrameStyleScale } from "../frameStyle";
import {
	ADVANCED_VERTICAL_PADDING_MAX,
	type CropRegion,
	DEFAULT_FRAME_STYLE,
	type FrameStyle,
	type Padding,
} from "../types";

export { PADDING_SCALE_FACTOR } from "@/lib/paddingScale";
export const BASE_PREVIEW_WIDTH = 1920;
export const BASE_PREVIEW_HEIGHT = 1080;

export function scalePreviewBorderRadius(
	width: number,
	height: number,
	borderRadiusPercent = 0,
	frameSize?: { width: number; height: number },
): number {
	if (width <= 0 || height <= 0) {
		return 0;
	}

	// A video filling the output is the frame itself. Rounding its mask exposes
	// wallpaper in the output corners, so only inset/letterboxed video is rounded.
	// One rounded pixel on the shorter viewport side can shift the longer side
	// by its aspect ratio. Treat that fitting error as full bleed too.
	if (frameSize) {
		const tolerance = Math.max(
			1,
			frameSize.width / frameSize.height,
			frameSize.height / frameSize.width,
		);
		if (width >= frameSize.width - tolerance && height >= frameSize.height - tolerance)
			return 0;
	}
	return getClampedCornerRadius(
		width,
		height,
		(Math.min(width, height) * borderRadiusPercent) / 100,
	);
}

export function isZeroPadding(padding: Padding | number): boolean {
	if (typeof padding === "number") {
		return padding === 0;
	}
	return padding.top === 0 && padding.bottom === 0 && padding.left === 0 && padding.right === 0;
}

export interface PaddedLayoutResult {
	frameStyleScale: number;
	scale: number;
	centerOffsetX: number;
	centerOffsetY: number;
	spriteX: number;
	spriteY: number;
	fullFrameDisplayW: number;
	fullFrameDisplayH: number;
	fullVideoDisplayWidth: number;
	fullVideoDisplayHeight: number;
	croppedDisplayWidth: number;
	croppedDisplayHeight: number;
	cropStartX: number;
	cropStartY: number;
}

export function computePaddedLayout(params: {
	width: number;
	height: number;
	padding: Padding | number;
	frameStyle?: FrameStyle;
	frameInsets?: { top: number; right: number; bottom: number; left: number } | null;
	cropRegion: CropRegion;
	videoWidth: number;
	videoHeight: number;
}): PaddedLayoutResult {
	const { width, height, padding, frameInsets, cropRegion, videoWidth, videoHeight } = params;

	// Apply asymmetrical padding
	const p =
		typeof padding === "number"
			? { top: padding, bottom: padding, left: padding, right: padding }
			: padding;

	// Padding is a percentage. Linked padding keeps the original 0-100 scaling
	// behavior; advanced vertical padding gets extra range for positioning.
	const isAdvancedPadding = typeof padding !== "number" && padding.linked === false;
	const clampPercent = (v: number, max = 100) => Math.min(max, Math.max(0, v));
	const leftPercent = clampPercent(p.left);
	const rightPercent = clampPercent(p.right);
	const topPercent = clampPercent(p.top, isAdvancedPadding ? ADVANCED_VERTICAL_PADDING_MAX : 100);
	const bottomPercent = clampPercent(
		p.bottom,
		isAdvancedPadding ? ADVANCED_VERTICAL_PADDING_MAX : 100,
	);
	const leftPadFrac = (leftPercent / 100) * PADDING_SCALE_FACTOR;
	const rightPadFrac = (rightPercent / 100) * PADDING_SCALE_FACTOR;
	const topPadFrac = (Math.min(topPercent, 100) / 100) * PADDING_SCALE_FACTOR;
	const bottomPadFrac = (Math.min(bottomPercent, 100) / 100) * PADDING_SCALE_FACTOR;

	const availableFracW = Math.max(0, 1.0 - leftPadFrac - rightPadFrac);
	const availableFracH = Math.max(0, 1.0 - topPadFrac - bottomPadFrac);

	// Rings extend beyond the mask. Use existing padding first and only shrink the
	// recording when the outermost edge would otherwise exceed the canvas.
	const ringExtent = getFrameStyleRings(params.frameStyle ?? DEFAULT_FRAME_STYLE).reduce(
		(max, ring) => Math.max(max, ring.offset + ring.width),
		0,
	);
	// Leave at least one pixel of height for the video on very wide canvases.
	// Use this same scale for layout, ring drawing and the opaque shadow edge.
	const widthScale = getFrameStyleScale(width);
	const frameStyleScale =
		ringExtent > 0
			? Math.min(widthScale, Math.max(0, height - 1) / (2 * ringExtent))
			: widthScale;
	const outset = ringExtent * frameStyleScale;
	const maxDisplayWidth = Math.min(width * availableFracW, width - 2 * outset);
	const maxDisplayHeight = Math.min(height * availableFracH, height - 2 * outset);

	const crop = cropRegion;
	const croppedVideoWidth = videoWidth * crop.width;
	const croppedVideoHeight = videoHeight * crop.height;

	const insets = frameInsets;
	const screenFracW = insets ? 1 - insets.left - insets.right : 1;
	const screenFracH = insets ? 1 - insets.top - insets.bottom : 1;

	const fullFrameVideoW = croppedVideoWidth / screenFracW;
	const fullFrameVideoH = croppedVideoHeight / screenFracH;

	const scale = Math.min(
		fullFrameVideoW > 0 ? maxDisplayWidth / fullFrameVideoW : 0,
		fullFrameVideoH > 0 ? maxDisplayHeight / fullFrameVideoH : 0,
	);

	const fullVideoDisplayWidth = videoWidth * scale;
	const fullVideoDisplayHeight = videoHeight * scale;
	const croppedDisplayWidth = croppedVideoWidth * scale;
	const croppedDisplayHeight = croppedVideoHeight * scale;

	const fullFrameDisplayW = fullFrameVideoW * scale;
	const fullFrameDisplayH = fullFrameVideoH * scale;

	const availableCenterX = leftPadFrac * width + (width * availableFracW) / 2;
	const availableCenterY = isAdvancedPadding
		? (() => {
				const verticalTravel = Math.max(0, height - fullFrameDisplayH);
				const centeredOffsetY = verticalTravel / 2;
				const directionalOffsetY =
					centeredOffsetY +
					((topPercent - bottomPercent) / ADVANCED_VERTICAL_PADDING_MAX) *
						centeredOffsetY;
				const frameOffsetY = Math.min(verticalTravel, Math.max(0, directionalOffsetY));
				return frameOffsetY + fullFrameDisplayH / 2;
			})()
		: topPadFrac * height + (height * availableFracH) / 2;

	// Asymmetric padding can pin the video to an edge. Pin the frame there instead.
	const fit = (offset: number, travel: number) =>
		outset > 0 ? Math.max(outset, Math.min(offset, travel - outset)) : offset;
	const frameCenterX = fit(availableCenterX - fullFrameDisplayW / 2, width - fullFrameDisplayW);
	const frameCenterY = fit(availableCenterY - fullFrameDisplayH / 2, height - fullFrameDisplayH);

	const centerOffsetX = insets ? frameCenterX + insets.left * fullFrameDisplayW : frameCenterX;
	const centerOffsetY = insets ? frameCenterY + insets.top * fullFrameDisplayH : frameCenterY;

	const spriteX = centerOffsetX - crop.x * fullVideoDisplayWidth;
	const spriteY = centerOffsetY - crop.y * fullVideoDisplayHeight;

	return {
		frameStyleScale,
		scale,
		centerOffsetX,
		centerOffsetY,
		spriteX,
		spriteY,
		fullFrameDisplayW,
		fullFrameDisplayH,
		fullVideoDisplayWidth,
		fullVideoDisplayHeight,
		croppedDisplayWidth,
		croppedDisplayHeight,
		cropStartX: crop.x * videoWidth,
		cropStartY: crop.y * videoHeight,
	};
}

interface LayoutParams {
	container: HTMLDivElement;
	app: Application;
	resolution?: number;
	videoSprite: Sprite;
	maskGraphics: Graphics;
	frameStyleGraphics?: Graphics;
	videoElement: HTMLVideoElement;
	cropRegion?: CropRegion;
	lockedVideoDimensions?: { width: number; height: number } | null;
	borderRadius?: number;
	frameStyle?: FrameStyle;
	padding?: Padding | number;
	/** Screen insets from the active device frame, used to scale/center the full frame */
	frameInsets?: { top: number; right: number; bottom: number; left: number } | null;
}

interface LayoutResult {
	stageSize: { width: number; height: number };
	videoSize: { width: number; height: number };
	baseScale: number;
	baseOffset: { x: number; y: number };
	maskRect: {
		x: number;
		y: number;
		width: number;
		height: number;
		sourceCrop?: CropRegion;
	};
	cropBounds: { startX: number; endX: number; startY: number; endY: number };
}

export function layoutVideoContent(params: LayoutParams): LayoutResult | null {
	const {
		container,
		app,
		resolution,
		videoSprite,
		maskGraphics,
		frameStyleGraphics,
		videoElement,
		cropRegion,
		lockedVideoDimensions,
		borderRadius = 0,
		frameStyle = DEFAULT_FRAME_STYLE,
		padding = 0,
		frameInsets,
	} = params;

	const videoWidth = lockedVideoDimensions?.width || videoElement.videoWidth;
	const videoHeight = lockedVideoDimensions?.height || videoElement.videoHeight;

	if (!videoWidth || !videoHeight) {
		return null;
	}

	const width = container.clientWidth;
	const height = container.clientHeight;

	if (!width || !height) {
		return null;
	}

	app.renderer.resize(width, height, resolution);
	app.canvas.style.width = "100%";
	app.canvas.style.height = "100%";

	const crop = cropRegion || { x: 0, y: 0, width: 1, height: 1 };
	const layout = computePaddedLayout({
		width,
		height,
		padding,
		frameStyle,
		frameInsets,
		cropRegion: crop,
		videoWidth,
		videoHeight,
	});

	videoSprite.scale.set(layout.scale);
	videoSprite.position.set(layout.spriteX, layout.spriteY);

	const radius = scalePreviewBorderRadius(
		layout.croppedDisplayWidth,
		layout.croppedDisplayHeight,
		borderRadius,
		{ width, height },
	);
	maskGraphics.clear();
	drawSquircleOnGraphics(maskGraphics, {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
		radius,
	});
	maskGraphics.fill({ color: 0xffffff });
	if (frameStyleGraphics) {
		drawFrameStyleOnGraphics(
			frameStyleGraphics,
			frameStyle,
			{
				x: layout.centerOffsetX,
				y: layout.centerOffsetY,
				width: layout.croppedDisplayWidth,
				height: layout.croppedDisplayHeight,
				radius,
			},
			layout.frameStyleScale,
		);
	}

	return {
		stageSize: { width, height },
		videoSize: { width: videoWidth * crop.width, height: videoHeight * crop.height },
		baseScale: layout.scale,
		baseOffset: { x: layout.spriteX, y: layout.spriteY },
		maskRect: {
			x: layout.centerOffsetX,
			y: layout.centerOffsetY,
			width: layout.croppedDisplayWidth,
			height: layout.croppedDisplayHeight,
			sourceCrop: crop,
		},
		cropBounds: {
			startX: layout.cropStartX,
			endX: layout.cropStartX + videoWidth * crop.width,
			startY: layout.cropStartY,
			endY: layout.cropStartY + videoHeight * crop.height,
		},
	};
}
