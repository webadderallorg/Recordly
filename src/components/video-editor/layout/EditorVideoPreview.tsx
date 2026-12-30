import type { ComponentProps, Dispatch, RefObject, SetStateAction } from "react";
import type { PreviewMediaInfo } from "@/lib/preview-proxy/proxyMedia";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import type { useVideoEditorAudio } from "../audio/useVideoEditorAudio";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import type { CursorTelemetryPoint, ZoomRegion } from "../types";
import VideoPlayback, { type VideoPlaybackRef } from "../VideoPlayback";
import { shouldFollowPortrait } from "../videoPlayback/portraitPan";

type PlaybackProps = ComponentProps<typeof VideoPlayback>;
type Handlers = Pick<
	PlaybackProps,
	| "onSelectZoom"
	| "onZoomFocusChange"
	| "onEditAutoCaption"
	| "onSelectAnnotation"
	| "onAnnotationPositionChange"
	| "onAnnotationBoundsChange"
	| "onAnnotationSizeChange"
	| "onAnnotationContentChange"
	| "onAnnotationDelete"
>;

type Props = {
	videoPath: string | null;
	proxy?: { videoUrl?: string; webcamUrl?: string; original?: PreviewMediaInfo };
	onWebcamProxyError?: (url: string) => void;
	previewVersion: number;
	aspectRatio: AspectRatio;
	/** Effective ratio including native source dimensions (for `native`). */
	previewAspectRatioValue: number;
	playbackRef: RefObject<VideoPlaybackRef | null>;
	currentTime: number;
	isPlaying: boolean;
	previewVolume: number;
	previewResolutionScale: number;
	suspendRendering: boolean;
	appearance: ReturnType<typeof useAppearanceState>;
	timeline: ReturnType<typeof useTimelineState>;
	audio: ReturnType<typeof useVideoEditorAudio>;
	effectiveZoomRegions: ZoomRegion[];
	effectiveCursorTelemetry: CursorTelemetryPoint[];
	effectiveShowCursor: boolean;
	setDuration: Dispatch<SetStateAction<number>>;
	setIsPreviewReady: Dispatch<SetStateAction<boolean>>;
	setCurrentTime: Dispatch<SetStateAction<number>>;
	setIsPlaying: Dispatch<SetStateAction<boolean>>;
	setError: PlaybackProps["onError"];
	handlers: Handlers;
};

export function EditorVideoPreview({
	videoPath,
	proxy,
	onWebcamProxyError,
	previewVersion,
	aspectRatio,
	previewAspectRatioValue,
	playbackRef,
	currentTime,
	isPlaying,
	previewVolume,
	previewResolutionScale,
	suspendRendering,
	appearance,
	timeline,
	audio,
	effectiveZoomRegions,
	effectiveCursorTelemetry,
	effectiveShowCursor,
	setDuration,
	setIsPreviewReady,
	setCurrentTime,
	setIsPlaying,
	setError,
	handlers,
}: Props) {
	// Home can open before any recording is loaded. Don’t initialize Pixi or
	// preload cursor textures for a player that has nothing to preview.
	if (!videoPath) return null;
	const playbackUrl = proxy?.videoUrl ?? videoPath;
	const webcamProxyUrl = proxy?.webcamUrl;
	return (
		<VideoPlayback
			clipRegions={timeline.clipRegions}
			key={`${videoPath}:${previewVersion}:${playbackUrl}:inline`}
			aspectRatio={aspectRatio}
			ref={playbackRef}
			videoPath={playbackUrl}
			originalVideoDimensions={proxy?.original}
			onDurationChange={(duration) => setDuration(proxy?.original?.duration ?? duration)}
			onPreviewReadyChange={setIsPreviewReady}
			onTimeUpdate={setCurrentTime}
			currentTime={currentTime}
			onPlayStateChange={setIsPlaying}
			onError={setError}
			wallpaper={appearance.wallpaper}
			zoomRegions={effectiveZoomRegions}
			selectedZoomId={timeline.selectedZoomId}
			isPlaying={isPlaying}
			previewResolutionScale={isPlaying ? previewResolutionScale : 1}
			showShadow={appearance.shadowIntensity > 0}
			shadowIntensity={appearance.shadowIntensity}
			backgroundBlur={appearance.backgroundBlur}
			connectZooms={appearance.connectZooms}
			zoomInDurationMs={appearance.zoomInDurationMs}
			zoomInOverlapMs={appearance.zoomInOverlapMs}
			zoomOutDurationMs={appearance.zoomOutDurationMs}
			connectedZoomGapMs={appearance.connectedZoomGapMs}
			connectedZoomDurationMs={appearance.connectedZoomDurationMs}
			zoomInEasing={appearance.zoomInEasing}
			zoomOutEasing={appearance.zoomOutEasing}
			connectedZoomEasing={appearance.connectedZoomEasing}
			borderRadius={appearance.borderRadius}
			padding={appearance.padding}
			cropRegion={appearance.cropRegion}
			webcam={appearance.webcam}
			webcamVideoPath={
				appearance.webcam.sourcePath
					? (webcamProxyUrl ?? appearance.resolvedWebcamVideoUrl)
					: null
			}
			onWebcamSourceError={
				webcamProxyUrl ? () => onWebcamProxyError?.(webcamProxyUrl) : undefined
			}
			annotationRegions={timeline.annotationRegions}
			autoCaptions={timeline.autoCaptions}
			autoCaptionSettings={timeline.autoCaptionSettings}
			selectedAnnotationId={timeline.selectedAnnotationId}
			cursorTelemetry={effectiveCursorTelemetry}
			showCursor={effectiveShowCursor}
			cursorStyle={appearance.cursorStyle}
			cursorSize={appearance.cursorSize}
			cursorSmoothing={appearance.cursorSmoothing}
			cursorSpringStiffnessMultiplier={appearance.cursorSpringStiffnessMultiplier}
			cursorSpringDampingMultiplier={appearance.cursorSpringDampingMultiplier}
			cursorSpringMassMultiplier={appearance.cursorSpringMassMultiplier}
			cameraSpringStiffnessMultiplier={appearance.cameraSpringStiffnessMultiplier}
			cameraSpringDampingMultiplier={appearance.cameraSpringDampingMultiplier}
			cameraSpringMassMultiplier={appearance.cameraSpringMassMultiplier}
			zoomSmoothness={appearance.zoomSmoothness}
			zoomClassicMode={appearance.zoomClassicMode}
			portraitMouseFollow={shouldFollowPortrait(
				previewAspectRatioValue,
				effectiveCursorTelemetry,
				timeline.annotationRegions,
			)}
			zoomMotionBlur={appearance.zoomMotionBlur}
			zoomMotionBlurTuning={appearance.zoomMotionBlurTuning}
			cursorMotionBlur={appearance.cursorMotionBlur}
			cursorClickEffect={appearance.cursorClickEffect}
			cursorClickEffectColor={appearance.cursorClickEffectColor}
			cursorPerButtonClickEffects={appearance.cursorPerButtonClickEffects}
			cursorClickEffectScale={appearance.cursorClickEffectScale}
			cursorClickEffectOpacity={appearance.cursorClickEffectOpacity}
			cursorClickEffectDurationMs={appearance.cursorClickEffectDurationMs}
			cursorClickBounce={appearance.cursorClickBounce}
			cursorClickBounceDuration={appearance.cursorClickBounceDuration}
			cursorSway={appearance.cursorSway}
			cursorZoomScaling={appearance.cursorZoomScaling}
			cursorIdleHide={appearance.cursorIdleHide}
			volume={
				audio.shouldMutePreviewVideo || audio.isCurrentClipMuted
					? 0
					: Math.max(0, Math.min(1, previewVolume * audio.embeddedSourcePreviewGain))
			}
			suspendRendering={suspendRendering}
			{...handlers}
		/>
	);
}
