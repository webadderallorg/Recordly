import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { DEFAULT_WEBCAM_ROUNDNESS, DEFAULT_WEBCAM_SIZE } from "@/components/video-editor/types";
import { computeCameraTransform } from "@/components/video-editor/videoPlayback/cameraTransform";
import { createCursorFollowCameraState } from "@/components/video-editor/videoPlayback/cursorFollowCamera";
import { getCursorViewportScale } from "@/components/video-editor/videoPlayback/cursorScale";
import { computePaddedLayout } from "@/components/video-editor/videoPlayback/layoutUtils";
import { createCameraSampler } from "@/components/video-editor/videoPlayback/mediaMotion";
import { createSpringState } from "@/components/video-editor/videoPlayback/motionSmoothing";
import { resolveSceneZoomTarget } from "@/components/video-editor/videoPlayback/sceneMotion";
import { getCursorStyleSizeMultiplier } from "@/components/video-editor/videoPlayback/uploadedCursorAssets";
import {
	getWebcamCornerRadiusPx,
	getWebcamOverlayPosition,
	getWebcamOverlaySizePx,
} from "@/components/video-editor/webcamOverlay";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";
import { buildNativeStaticLayoutCursorTelemetry } from "./nativeStaticLayoutTelemetry";
import { getWebcamShadowStrength } from "./shadowProfile";

export type NativeStaticLayoutWebcamOverlay = {
	inputPath: string;
	left: number;
	top: number;
	size: number;
	radius: number;
	shadowIntensity: number;
	mirror: boolean;
	timeOffsetMs: number;
};

export type NativeStaticLayoutZoomSample = {
	timeMs: number;
	previousTransform?: { scale: number; x: number; y: number };
	scale: number;
	x: number;
	y: number;
};

export function getNativeStaticLayoutWebcamOverlay(
	config: VideoExporterConfig,
	inputPath: string | null,
): NativeStaticLayoutWebcamOverlay | null {
	const webcam = config.webcam;
	if (!webcam?.enabled) {
		return null;
	}

	if (!inputPath) {
		return null;
	}

	const margin = webcam.margin ?? 24;
	const rawSize = getWebcamOverlaySizePx({
		containerWidth: config.width,
		containerHeight: config.height,
		sizePercent: webcam.width ?? webcam.size ?? DEFAULT_WEBCAM_SIZE,
		margin,
		zoomScale: 1,
		reactToZoom: webcam.reactToZoom ?? true,
	});
	const size = Math.max(2, Math.round(rawSize / 2) * 2);
	const position = getWebcamOverlayPosition({
		containerWidth: config.width,
		containerHeight: config.height,
		size,
		margin,
		positionPreset: webcam.positionPreset ?? webcam.corner,
		positionX: webcam.positionX ?? 1,
		positionY: webcam.positionY ?? 1,
		legacyCorner: webcam.corner,
	});

	return {
		inputPath,
		left: Math.round(position.x),
		top: Math.round(position.y),
		size,
		radius: getWebcamCornerRadiusPx(
			webcam.roundness ?? DEFAULT_WEBCAM_ROUNDNESS,
			size,
			size,
			webcam.shape,
		),
		shadowIntensity: getWebcamShadowStrength(webcam.shadow ?? 0),
		mirror: webcam.mirror !== false,
		timeOffsetMs: Number.isFinite(webcam.timeOffsetMs) ? webcam.timeOffsetMs : 0,
	};
}

export function getNativeStaticLayoutCursorTelemetry(
	config: VideoExporterConfig,
	effectiveDurationSec: number,
):
	| Array<{
			timeMs: number;
			cx: number;
			cy: number;
			cursorType?: CursorTelemetryPoint["cursorType"];
			cursorTypeIndex?: number;
			bounceScale?: number;
			visible?: boolean;
	  }>
	| undefined {
	const telemetry = config.cursorTelemetry ?? [];
	if (config.showCursor !== true || telemetry.length === 0) {
		return undefined;
	}

	return buildNativeStaticLayoutCursorTelemetry(telemetry, {
		frameRate: config.frameRate,
		durationSec: effectiveDurationSec || 0,
		cursorStyle: config.cursorStyle,
		clickBounce: config.cursorClickBounce,
		clickBounceDurationMs: config.cursorClickBounceDuration,
		sourceCrop: config.cropRegion,
	});
}

export function getNativeStaticLayoutCursorSize(config: VideoExporterConfig, contentWidth: number) {
	const cursorStyle = config.cursorStyle ?? "tahoe";
	const viewportScale = getCursorViewportScale(contentWidth);
	return (
		28 * (config.cursorSize ?? 3) * viewportScale * getCursorStyleSizeMultiplier(cursorStyle)
	);
}

export function getNativeStaticLayoutZoomTelemetry(
	config: VideoExporterConfig,
	layout: ReturnType<typeof computePaddedLayout>,
	totalFrames: number,
	sourceTimes?: Float64Array,
): NativeStaticLayoutZoomSample[] | undefined {
	const zoomRegions = config.zoomRegions ?? [];
	if ((zoomRegions.length === 0 && !config.portraitMouseFollow) || totalFrames <= 0) {
		return undefined;
	}

	const stageSize = { width: config.width, height: config.height };
	const baseMask = {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
		sourceCrop: config.cropRegion,
	};
	if (
		// The fixed-step sampler uses timeline time. Retimed frames need the
		// per-frame source time below, even when following a portrait crop.
		(config.portraitMouseFollow ||
			(config.nativeMetalExport &&
				!config.zoomClassicMode &&
				zoomRegions.some((region) => region.mode !== "manual"))) &&
		// Tail trims can supply a time map without changing any retained frame.
		(!sourceTimes ||
			sourceTimes.every((time, i) => Math.abs(time - i / config.frameRate) < 1e-9))
	) {
		const sample = createCameraSampler();
		const options = {
			zoomRegions,
			stageSize,
			baseMask,
			sourceCrop: config.cropRegion,
			connectZooms: config.connectZooms,
			zoomInDurationMs: config.zoomInDurationMs,
			zoomOutDurationMs: config.zoomOutDurationMs,
			connectedZoomGapMs: config.connectedZoomGapMs,
			connectedZoomDurationMs: config.connectedZoomDurationMs,
			cursorTelemetry: config.cursorTelemetry,
			clipRegions: config.clipRegions,
			portraitMouseFollow: config.portraitMouseFollow,
			zoomClassicMode: config.zoomClassicMode,
			zoomSmoothness: config.zoomSmoothness,
			cameraSpringStiffnessMultiplier: config.cameraSpringStiffnessMultiplier,
			cameraSpringDampingMultiplier: config.cameraSpringDampingMultiplier,
			cameraSpringMassMultiplier: config.cameraSpringMassMultiplier,
		};
		return Array.from({ length: totalFrames }, (_, i) => {
			const timeMs = (i * 1000) / config.frameRate;
			const { transform, previousTransform } = sample(options, timeMs);
			return { timeMs, ...transform, previousTransform };
		});
	}
	const cursorFollowCamera = createCursorFollowCameraState();
	const springScale = createSpringState(1);
	const springX = createSpringState(0);
	const springY = createSpringState(0);
	const frameDurationMs = 1000 / Math.max(1, config.frameRate);
	const samples: NativeStaticLayoutZoomSample[] = [];
	let lastContentTimeMs: number | null = null;

	for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
		const timelineMs = frameIndex * frameDurationMs;
		const cursorTimeMs = sourceTimes ? Math.max(0, sourceTimes[frameIndex] * 1000) : timelineMs;
		const timeMs = config.clipRegions ? timelineMs : cursorTimeMs;
		const target = resolveSceneZoomTarget({
			zoomRegions,
			timeMs,
			cursorTimeMs,
			connectZooms: config.connectZooms,
			zoomInDurationMs: config.zoomInDurationMs,
			zoomOutDurationMs: config.zoomOutDurationMs,
			connectedZoomGapMs: config.connectedZoomGapMs,
			connectedZoomDurationMs: config.connectedZoomDurationMs,
			zoomClassicMode: config.zoomClassicMode,
			portraitMouseFollow: config.portraitMouseFollow,
			cursorTelemetry: config.cursorTelemetry ?? [],
			cursorFollowCamera,
			sourceCrop: config.cropRegion,
			stageSize,
			baseMask,
		});

		const deltaMs = lastContentTimeMs !== null ? timeMs - lastContentTimeMs : frameDurationMs;
		lastContentTimeMs = timeMs;
		const transform = computeCameraTransform({
			target,
			stageSize,
			baseMask,
			springScale,
			springX,
			springY,
			deltaMs,
			snap: config.zoomClassicMode && !config.portraitMouseFollow,
			zoomSmoothness: config.zoomSmoothness,
			tuning: {
				stiffnessMultiplier: config.cameraSpringStiffnessMultiplier,
				dampingMultiplier: config.cameraSpringDampingMultiplier,
				massMultiplier: config.cameraSpringMassMultiplier,
			},
		});

		samples.push({
			timeMs,
			...transform,
		});
	}

	return samples;
}
