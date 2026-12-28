import { computeCameraTransform } from "@/components/video-editor/videoPlayback/cameraTransform";
import {
	computePaddedLayout,
	scalePreviewBorderRadius,
} from "@/components/video-editor/videoPlayback/layoutUtils";
import { createCameraSampler } from "@/components/video-editor/videoPlayback/mediaMotion";
import { resolveSceneZoomTarget } from "@/components/video-editor/videoPlayback/sceneMotion";
import { drawSquircleOnGraphics } from "@/lib/geometry/squircle";
import type { LegacyFrameRendererContext } from "./legacyFrameRendererContext";

export function updateLayout(
	context: Pick<
		LegacyFrameRendererContext,
		"app" | "videoSprite" | "maskGraphics" | "videoContainer" | "config" | "layoutCache"
	>,
): void {
	if (!context.app || !context.videoSprite || !context.maskGraphics || !context.videoContainer)
		return;

	const {
		width,
		height,
		cropRegion,
		borderRadius = 0,
		padding = 0,
		videoWidth,
		videoHeight,
	} = context.config;

	const layout = computePaddedLayout({
		width,
		height,
		padding,
		frameInsets: null,
		cropRegion,
		videoWidth,
		videoHeight,
	});

	context.videoSprite.scale.set(layout.scale);
	context.videoSprite.position.set(layout.spriteX, layout.spriteY);

	context.videoContainer.position.set(0, 0);

	const scaledBorderRadius = scalePreviewBorderRadius(
		layout.croppedDisplayWidth,
		layout.croppedDisplayHeight,
		borderRadius,
		{ width, height },
	);

	context.maskGraphics.clear();
	drawSquircleOnGraphics(context.maskGraphics, {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
		radius: scaledBorderRadius,
	});
	context.maskGraphics.fill({ color: 0xffffff });

	// Cache layout info
	context.layoutCache = {
		stageSize: { width, height },
		videoSize: {
			width: videoWidth * cropRegion.width,
			height: videoHeight * cropRegion.height,
		},
		baseScale: layout.scale,
		baseOffset: { x: layout.spriteX, y: layout.spriteY },
		maskRect: {
			x: layout.centerOffsetX,
			y: layout.centerOffsetY,
			width: layout.croppedDisplayWidth,
			height: layout.croppedDisplayHeight,
			sourceCrop: cropRegion,
		},
	};
}

type AnimationContext = Pick<
	LegacyFrameRendererContext,
	| "cameraContainer"
	| "layoutCache"
	| "config"
	| "cursorFollowCamera"
	| "animationState"
	| "lastContentTimeMs"
	| "lastCursorTimeMs"
	| "portraitCameraSampler"
	| "springScale"
	| "springX"
	| "springY"
>;

export function updateAnimationState(
	context: AnimationContext,
	timeMs: number,
	cursorTimeMs: number = timeMs,
): number {
	if (context.config.portraitMouseFollow) {
		return updatePortraitAnimationState(context, timeMs, cursorTimeMs);
	}
	return updateAnimationStateOnce(context, timeMs, cursorTimeMs);
}

/**
 * Portrait follow runs on the preview's absolute 60 Hz motion clock: one
 * persistent sampler steps the fixed grid and the displayed pose is
 * interpolated, so any output frame rate matches preview framing and clip
 * cuts never sample cursor telemetry from removed footage.
 */
function updatePortraitAnimationState(
	context: AnimationContext,
	timeMs: number,
	cursorTimeMs: number,
): number {
	if (!context.cameraContainer || !context.layoutCache) return 0;
	context.portraitCameraSampler ??= createCameraSampler();
	const config = context.config;
	const { stageSize, maskRect } = context.layoutCache;
	const { target, transform } = context.portraitCameraSampler(
		{
			zoomRegions: config.zoomRegions,
			connectZooms: config.connectZooms,
			zoomInDurationMs: config.zoomInDurationMs,
			zoomOutDurationMs: config.zoomOutDurationMs,
			connectedZoomGapMs: config.connectedZoomGapMs,
			connectedZoomDurationMs: config.connectedZoomDurationMs,
			zoomClassicMode: config.zoomClassicMode,
			portraitMouseFollow: true,
			cursorTelemetry: config.cursorTelemetry,
			sourceCrop: config.cropRegion,
			stageSize,
			baseMask: maskRect,
			zoomSmoothness: config.zoomSmoothness,
			cameraSpringStiffnessMultiplier: config.cameraSpringStiffnessMultiplier,
			cameraSpringDampingMultiplier: config.cameraSpringDampingMultiplier,
			cameraSpringMassMultiplier: config.cameraSpringMassMultiplier,
			// Without timeline effects the frame time already is source time.
			clipRegions: config.timelineEffects ? config.clipRegions : undefined,
		},
		timeMs,
	);
	const state = context.animationState;
	const prevScale = state.appliedScale;
	const prevX = state.x;
	const prevY = state.y;
	state.scale = target.scale;
	state.focusX = target.focus.cx;
	state.focusY = target.focus.cy;
	state.progress = target.progress;
	state.appliedScale = transform.scale;
	state.x = transform.x;
	state.y = transform.y;
	context.lastContentTimeMs = timeMs;
	context.lastCursorTimeMs = cursorTimeMs;
	return Math.max(
		Math.abs(state.appliedScale - prevScale),
		Math.abs(state.x - prevX) / Math.max(1, stageSize.width),
		Math.abs(state.y - prevY) / Math.max(1, stageSize.height),
	);
}

function updateAnimationStateOnce(
	context: AnimationContext,
	timeMs: number,
	cursorTimeMs: number = timeMs,
): number {
	if (!context.cameraContainer || !context.layoutCache) return 0;

	const target = resolveSceneZoomTarget({
		zoomRegions: context.config.zoomRegions,
		timeMs,
		cursorTimeMs,
		connectZooms: context.config.connectZooms,
		zoomInDurationMs: context.config.zoomInDurationMs,
		zoomOutDurationMs: context.config.zoomOutDurationMs,
		connectedZoomGapMs: context.config.connectedZoomGapMs,
		connectedZoomDurationMs: context.config.connectedZoomDurationMs,
		zoomClassicMode: context.config.zoomClassicMode,
		portraitMouseFollow: context.config.portraitMouseFollow,
		cursorTelemetry: context.config.cursorTelemetry,
		cursorFollowCamera: context.cursorFollowCamera,
		sourceCrop: context.config.cropRegion,
		stageSize: context.layoutCache.stageSize,
		baseMask: context.layoutCache.maskRect,
	});

	const state = context.animationState;

	const prevScale = state.appliedScale;
	const prevX = state.x;
	const prevY = state.y;

	state.scale = target.scale;
	state.focusX = target.focus.cx;
	state.focusY = target.focus.cy;
	state.progress = target.progress;

	const deltaMs =
		context.lastContentTimeMs !== null ? timeMs - context.lastContentTimeMs : 1000 / 60;
	context.lastContentTimeMs = timeMs;
	context.lastCursorTimeMs = cursorTimeMs;
	const transform = computeCameraTransform({
		target,
		stageSize: context.layoutCache.stageSize,
		baseMask: context.layoutCache.maskRect,
		springScale: context.springScale,
		springX: context.springX,
		springY: context.springY,
		deltaMs,
		// Classic mode snaps zoom regions; portrait follow always eases.
		snap: context.config.zoomClassicMode && !context.config.portraitMouseFollow,
		zoomSmoothness: context.config.zoomSmoothness,
		tuning: {
			stiffnessMultiplier: context.config.cameraSpringStiffnessMultiplier,
			dampingMultiplier: context.config.cameraSpringDampingMultiplier,
			massMultiplier: context.config.cameraSpringMassMultiplier,
		},
	});
	state.appliedScale = transform.scale;
	state.x = transform.x;
	state.y = transform.y;

	return Math.max(
		Math.abs(state.appliedScale - prevScale),
		Math.abs(state.x - prevX) / Math.max(1, context.layoutCache.stageSize.width),
		Math.abs(state.y - prevY) / Math.max(1, context.layoutCache.stageSize.height),
	);
}
