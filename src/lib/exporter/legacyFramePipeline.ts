import { Sprite, Texture } from "pixi.js";
import { BASE_PREVIEW_WIDTH } from "@/components/video-editor/types";
import { webcamReferenceSeconds } from "@/components/video-editor/videoPlayback/webcamSync";
import { applyZoomTransform } from "@/components/video-editor/videoPlayback/zoomTransform";
import { renderAnnotations } from "./annotationRenderer";
import { renderCaptions } from "./captionRenderer";
import type { LegacyFrameRendererContext } from "./legacyFrameRendererContext";
import { PixiTextureInput, VideoTextureSource } from "./legacyFrameRendererContext";

export async function renderFrame(
	context: Pick<
		LegacyFrameRendererContext,
		| "sourceRedaction"
		| "sourceRedactionTextureActive"
		| "app"
		| "videoContainer"
		| "cameraContainer"
		| "compositeCtx"
		| "currentVideoTime"
		| "webcamMotionBlur"
		| "updateAnimationState"
		| "backgroundForwardFrameSource"
		| "backgroundVideoElement"
		| "syncBackgroundFrame"
		| "compositeWithShadows"
		| "videoSprite"
		| "videoTextureSource"
		| "cursorOverlay"
		| "cursorContainer"
		| "updateLayout"
		| "layoutCache"
		| "webcamForwardFrameSource"
		| "webcamVideoElement"
		| "syncWebcamFrame"
		| "config"
		| "webcamMotionTimeMs"
		| "zoomBlurFilter"
		| "motionBlurFilter"
		| "animationState"
		| "motionBlurState"
	>,
	videoFrame: VideoFrame | null,
	timestamp: number,
	cursorTimestamp: number = timestamp,
	_frameDurationUs?: number,
	backgroundTimelineTimestamp: number = timestamp,
): Promise<void> {
	if (
		!context.app ||
		!context.videoContainer ||
		!context.cameraContainer ||
		!context.compositeCtx
	) {
		throw new Error("Renderer not initialized");
	}

	context.currentVideoTime = timestamp / 1000000;
	context.cameraContainer.visible = videoFrame !== null;
	if (!videoFrame) {
		context.webcamMotionBlur.reset();
		context.updateAnimationState(backgroundTimelineTimestamp / 1000, cursorTimestamp / 1000);
		if (context.backgroundForwardFrameSource || context.backgroundVideoElement) {
			await context.syncBackgroundFrame(backgroundTimelineTimestamp / 1_000_000);
		}
		context.app.renderer.render(context.app.stage);
		context.compositeWithShadows(false);
		return;
	}

	const timeMs = context.config.timelineEffects
		? backgroundTimelineTimestamp / 1000
		: timestamp / 1000;
	const redactedSource = context.sourceRedaction.render(videoFrame, {
		width: videoFrame.displayWidth || context.config.videoWidth,
		height: videoFrame.displayHeight || context.config.videoHeight,
		annotations: context.config.annotationRegions ?? [],
		timeMs,
		cropRegion: context.config.cropRegion,
	});
	const source = redactedSource ?? videoFrame;
	const sourceRedactionActive = redactedSource !== null;

	// Create or update video sprite from VideoFrame
	if (!context.videoSprite || context.sourceRedactionTextureActive !== sourceRedactionActive) {
		const texture = Texture.from(source as unknown as PixiTextureInput);
		if (context.videoSprite) {
			const previous = context.videoSprite.texture;
			context.videoSprite.texture = texture;
			previous.destroy(true);
		} else {
			context.videoSprite = new Sprite(texture);
			context.videoContainer.addChild(context.videoSprite);
		}
		context.videoTextureSource = texture.source as unknown as VideoTextureSource;
		context.sourceRedactionTextureActive = sourceRedactionActive;
		if (context.cursorOverlay && context.cursorContainer) {
			context.cursorContainer.addChild(context.cursorOverlay.container);
		}
	} else {
		context.videoTextureSource ??= context.videoSprite.texture
			.source as unknown as VideoTextureSource;
		context.videoTextureSource.resource = source;
		context.videoTextureSource.update();
	}

	// Apply layout
	context.updateLayout();
	const layoutCache = context.layoutCache;
	if (!layoutCache) {
		return;
	}

	if (context.webcamForwardFrameSource || context.webcamVideoElement) {
		const webcamTime = webcamReferenceSeconds(
			context.config.webcam?.loop,
			context.currentVideoTime,
			backgroundTimelineTimestamp / 1_000_000,
		);
		await context.syncWebcamFrame(Math.max(0, webcamTime));
	}

	// Sync video wallpaper frame
	if (context.backgroundForwardFrameSource || context.backgroundVideoElement) {
		await context.syncBackgroundFrame(Math.max(0, backgroundTimelineTimestamp / 1_000_000));
	}

	context.webcamMotionTimeMs = context.config.webcam?.loop
		? backgroundTimelineTimestamp / 1000
		: timeMs;
	const cursorTimeMs = cursorTimestamp / 1000;

	const TICKS_PER_FRAME = 1;

	for (let i = 0; i < TICKS_PER_FRAME; i++) {
		context.updateAnimationState(timeMs, cursorTimeMs);
	}

	if (context.cursorOverlay) {
		context.cursorOverlay.setCameraScale(context.animationState.appliedScale || 1);
		context.cursorOverlay.update(
			context.config.cursorTelemetry ?? [],
			cursorTimeMs,
			layoutCache.maskRect,
			context.config.showCursor ?? true,
			false,
		);
	}

	applyZoomTransform({
		cameraContainer: context.cameraContainer,
		zoomBlurFilter: context.zoomBlurFilter,
		motionBlurFilter: context.motionBlurFilter,
		stageSize: layoutCache.stageSize,
		baseMask: layoutCache.maskRect,
		zoomScale: context.animationState.scale,
		zoomProgress: context.animationState.progress,
		focusX: context.animationState.focusX,
		focusY: context.animationState.focusY,
		isPlaying: true,
		motionBlurAmount: context.config.zoomMotionBlur ?? 0,
		motionBlurTuning: context.config.zoomMotionBlurTuning,
		transformOverride: {
			scale: context.animationState.appliedScale,
			x: context.animationState.x,
			y: context.animationState.y,
		},
		motionBlurState: context.motionBlurState,
		frameTimeMs: timeMs,
	});

	// Render the PixiJS stage to its canvas (video only, transparent background)
	context.app.renderer.render(context.app.stage);

	// Composite with shadows to final output canvas
	context.compositeWithShadows();

	// Draw device frame overlay on top of video content

	const regions = context.config.annotationRegions ?? [];
	const paint = async () => {
		if (!regions.length || !context.compositeCtx) return;
		const recordingRect = context.layoutCache?.maskRect;
		const scaleFactor = (recordingRect?.width ?? context.config.width) / BASE_PREVIEW_WIDTH;

		await renderAnnotations(
			context.compositeCtx,
			regions,
			context.config.width,
			context.config.height,
			timeMs,
			scaleFactor,
			undefined,
			{
				scale: context.animationState.appliedScale,
				x: context.animationState.x,
				y: context.animationState.y,
			},
			recordingRect,
			context.config.cursorTelemetry,
			cursorTimeMs,
			context.config.clipRegions,
		);
	};
	// Keep text, images and strokes in the same z-order as preview.
	const captionsFirst = regions.some((a) => a.type === "drawing");
	if (!captionsFirst) await paint();
	if (
		context.config.autoCaptions &&
		context.config.autoCaptions.length > 0 &&
		context.config.autoCaptionSettings &&
		context.compositeCtx
	) {
		renderCaptions(
			context.compositeCtx,
			context.config.autoCaptions,
			context.config.autoCaptionSettings,
			context.config.width,
			context.config.height,
			timestamp / 1000,
		);
	}
	if (captionsFirst) await paint();
}
