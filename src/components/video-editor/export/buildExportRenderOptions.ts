import type { ExportProgress } from "@/lib/exporter";
import { toFileUrl } from "../projectPersistence";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import type { CursorTelemetryPoint, SpeedRegion, ZoomRegion } from "../types";
import { shouldFollowPortrait } from "../videoPlayback/portraitPan";

type AppearanceState = ReturnType<typeof useAppearanceState>;
type TimelineState = ReturnType<typeof useTimelineState>;

type BuildExportRenderOptionsInput = {
	appearance: AppearanceState;
	timeline: TimelineState;
	effectiveSpeedRegions: SpeedRegion[];
	effectiveZoomRegions: ZoomRegion[];
	effectiveCursorTelemetry: CursorTelemetryPoint[];
	effectiveShowCursor: boolean;
	previewAspectRatioValue: number;
	previewWidth: number;
	previewHeight: number;
	shadowIntensity: number;
	onProgress: (progress: ExportProgress) => void;
};

export function buildExportRenderOptions({
	appearance,
	timeline,
	effectiveSpeedRegions,
	effectiveZoomRegions,
	effectiveCursorTelemetry,
	effectiveShowCursor,
	previewAspectRatioValue,
	previewWidth,
	previewHeight,
	shadowIntensity,
	onProgress,
}: BuildExportRenderOptionsInput) {
	return {
		clipRegions: timeline.clipRegions,
		wallpaper: appearance.wallpaper,
		trimRegions: timeline.trimRegions,
		speedRegions: effectiveSpeedRegions,
		showShadow: shadowIntensity > 0,
		shadowIntensity,
		backgroundBlur: appearance.backgroundBlur,
		zoomMotionBlur: appearance.zoomMotionBlur,
		zoomMotionBlurTuning: appearance.zoomMotionBlurTuning,
		connectZooms: appearance.connectZooms,
		zoomInDurationMs: appearance.zoomInDurationMs,
		zoomInOverlapMs: appearance.zoomInOverlapMs,
		zoomOutDurationMs: appearance.zoomOutDurationMs,
		connectedZoomGapMs: appearance.connectedZoomGapMs,
		connectedZoomDurationMs: appearance.connectedZoomDurationMs,
		zoomInEasing: appearance.zoomInEasing,
		zoomOutEasing: appearance.zoomOutEasing,
		connectedZoomEasing: appearance.connectedZoomEasing,
		borderRadius: appearance.borderRadius,
		padding: appearance.padding,
		cropRegion: appearance.cropRegion,
		webcam: appearance.webcam,
		webcamUrl:
			appearance.resolvedWebcamVideoUrl ??
			(appearance.webcam.sourcePath ? toFileUrl(appearance.webcam.sourcePath) : null),
		annotationRegions: timeline.annotationRegions,
		autoCaptions: timeline.autoCaptions,
		autoCaptionSettings: timeline.autoCaptionSettings,
		zoomRegions: effectiveZoomRegions,
		cursorTelemetry: effectiveCursorTelemetry,
		showCursor: effectiveShowCursor,
		cursorStyle: appearance.cursorStyle,
		cursorSize: appearance.cursorSize,
		cursorSmoothing: appearance.cursorSmoothing,
		cursorSpringStiffnessMultiplier: appearance.cursorSpringStiffnessMultiplier,
		cursorSpringDampingMultiplier: appearance.cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier: appearance.cursorSpringMassMultiplier,
		cameraSpringStiffnessMultiplier: appearance.cameraSpringStiffnessMultiplier,
		cameraSpringDampingMultiplier: appearance.cameraSpringDampingMultiplier,
		cameraSpringMassMultiplier: appearance.cameraSpringMassMultiplier,
		zoomSmoothness: appearance.zoomSmoothness,
		zoomClassicMode: appearance.zoomClassicMode,
		portraitMouseFollow: shouldFollowPortrait(
			previewAspectRatioValue,
			effectiveCursorTelemetry,
			timeline.annotationRegions,
		),
		cursorMotionBlur: appearance.cursorMotionBlur,
		cursorClickEffect: appearance.cursorClickEffect,
		cursorClickEffectColor: appearance.cursorClickEffectColor,
		cursorPerButtonClickEffects: appearance.cursorPerButtonClickEffects,
		cursorClickEffectScale: appearance.cursorClickEffectScale,
		cursorClickEffectOpacity: appearance.cursorClickEffectOpacity,
		cursorClickEffectDurationMs: appearance.cursorClickEffectDurationMs,
		cursorClickBounce: appearance.cursorClickBounce,
		cursorClickBounceDuration: appearance.cursorClickBounceDuration,
		cursorSway: appearance.cursorSway,
		cursorZoomScaling: appearance.cursorZoomScaling,
		cursorIdleHide: appearance.cursorIdleHide,
		previewWidth,
		previewHeight,
		onProgress,
	};
}
