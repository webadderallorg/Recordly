import { useMemo } from "react";
import { WebcamBackgroundBlurPreview } from "@/components/webcam/WebcamBackgroundBlurPreview";
import { recordAppDiagnostic } from "@/lib/feedback/diagnostics";
import { createPreviewLoad, recordPreviewFailure } from "@/lib/feedback/previewDiagnostics";
import { DEFAULT_WEBCAM_BACKGROUND_BLUR } from "@/lib/webcamBackgroundBlur";
import { formatAspectRatioForCSS } from "@/utils/aspectRatioUtils";
import { GLASS_RIM_COLOR } from "../glassRim";
import { PlaybackAnnotations } from "./PlaybackAnnotations";
import { PlaybackCaptions } from "./PlaybackCaptions";
import type { PlaybackProps } from "./playbackProps";
import type { usePlaybackCaptions } from "./usePlaybackCaptions";
import type { usePlaybackControls } from "./usePlaybackControls";
import type { usePlaybackState } from "./usePlaybackState";
import type { usePlaybackWallpaper } from "./usePlaybackWallpaper";
import type { usePlaybackWebcamLayout } from "./usePlaybackWebcamLayout";
import type { usePlaybackWebcamSync } from "./usePlaybackWebcamSync";
import { isWebcamVisibleAtTime } from "./webcamSync";

const wallpaperMirrorOffsets = [
	[-1, -1],
	[0, -1],
	[1, -1],
	[-1, 0],
	[1, 0],
	[-1, 1],
	[0, 1],
	[1, 1],
] as const;

export type PlaybackViewInput = Pick<
	ReturnType<typeof usePlaybackState> &
		PlaybackProps &
		ReturnType<typeof usePlaybackWallpaper> &
		ReturnType<typeof usePlaybackControls> &
		ReturnType<typeof usePlaybackWebcamLayout> &
		ReturnType<typeof usePlaybackWebcamSync> &
		ReturnType<typeof usePlaybackCaptions>,
	| "previewFrameRef"
	| "aspectRatio"
	| "nativeAspectRatio"
	| "resolvedWallpaperKind"
	| "resolvedWallpaper"
	| "bgVideoRef"
	| "sceneEffects"
	| "backgroundStyle"
	| "containerRef"
	| "isGap"
	| "pixiReady"
	| "basicPreview"
	| "basicCanvasRef"
	| "videoReady"
	| "overlayRef"
	| "handleOverlayPointerDown"
	| "handleOverlayPointerMove"
	| "handleOverlayPointerUp"
	| "handleOverlayPointerLeave"
	| "focusIndicatorRef"
	| "webcamBlurCanvasRef"
	| "webcam"
	| "webcamVideoPath"
	| "onWebcamSourceError"
	| "webcamBubbleRef"
	| "currentTime"
	| "timelineTime"
	| "webcamBubbleInnerRef"
	| "webcamVideoDimensions"
	| "webcamMediaSynchronized"
	| "webcamMirror"
	| "webcamCropPreviewContentStyle"
	| "webcamVideoRef"
	| "handleWebcamMediaReady"
	| "handleWebcamBlurFrame"
	| "captionFontReady"
	| "activeCaptionLayout"
	| "autoCaptionSettings"
	| "onEditAutoCaption"
	| "captionBoxRef"
	| "isCaptionEditing"
	| "te"
	| "beginCaptionEdit"
	| "captionFontFamily"
	| "captionEditSession"
	| "captionEditInputRef"
	| "setCaptionEditSession"
	| "captionEditSessionRef"
	| "commitCaptionEdit"
	| "cancelCaptionEdit"
	| "captionEditTextMetrics"
	| "annotationFrameStore"
	| "clipPlaybackRef"
	| "annotationRegions"
	| "onSelectAnnotation"
	| "selectedAnnotationId"
	| "annotationRecordingRect"
	| "onAnnotationPositionChange"
	| "onAnnotationBoundsChange"
	| "onAnnotationSizeChange"
	| "onAnnotationContentChange"
	| "onAnnotationDelete"
	| "attachVideo"
	| "videoPath"
	| "handleLoadedMetadata"
	| "onDurationChange"
	| "onError"
>;
export function PlaybackView(input: PlaybackViewInput) {
	const {
		previewFrameRef,
		aspectRatio,
		nativeAspectRatio,
		resolvedWallpaperKind,
		resolvedWallpaper,
		bgVideoRef,
		sceneEffects,
		backgroundStyle,
		containerRef,
		isGap,
		pixiReady,
		videoReady,
		overlayRef,
		handleOverlayPointerDown,
		handleOverlayPointerMove,
		handleOverlayPointerUp,
		handleOverlayPointerLeave,
		focusIndicatorRef,
		webcamBlurCanvasRef,
		webcam,
		webcamVideoPath,
		onWebcamSourceError,
		webcamBubbleRef,
		currentTime,
		timelineTime,
		webcamBubbleInnerRef,
		webcamVideoDimensions,
		webcamMediaSynchronized,
		webcamMirror,
		webcamCropPreviewContentStyle,
		webcamVideoRef,
		handleWebcamMediaReady,
		handleWebcamBlurFrame,
		te,
		annotationFrameStore,
		clipPlaybackRef,
		annotationRegions,
		onSelectAnnotation,
		selectedAnnotationId,
		annotationRecordingRect,
		onAnnotationPositionChange,
		onAnnotationBoundsChange,
		onAnnotationSizeChange,
		onAnnotationContentChange,
		onAnnotationDelete,
		attachVideo,
		videoPath,
		handleLoadedMetadata,
		onDurationChange,
		onError,
	} = input;
	const previewLoad = useMemo(() => createPreviewLoad(videoPath), [videoPath]);
	const blur =
		sceneEffects.backgroundBlurPx > 0 ? `blur(${sceneEffects.backgroundBlurPx}px)` : undefined;

	return (
		<div
			ref={previewFrameRef}
			data-preview-captions-ready={
				!input.autoCaptionSettings?.enabled || input.captionFontReady
			}
			className="relative overflow-hidden"
			style={{
				width: "100%",
				aspectRatio: formatAspectRatioForCSS(aspectRatio, nativeAspectRatio),
				borderRadius: 0,
				clipPath: "none",
			}}
		>
			{resolvedWallpaperKind === "video" && resolvedWallpaper ? (
				// An isolated backdrop filter mirrors the frame edges around a single video decoder.
				<div
					className="absolute inset-0"
					style={blur ? { willChange: "opacity" } : undefined}
				>
					<video
						data-preview-background
						data-background-kind="video"
						data-background-source={resolvedWallpaper}
						crossOrigin="anonymous"
						key={resolvedWallpaper}
						ref={bgVideoRef}
						className="absolute inset-0 h-full w-full object-cover"
						src={resolvedWallpaper}
						muted
						loop
						playsInline
					/>
					{blur && (
						<div
							aria-hidden="true"
							className="pointer-events-none absolute inset-0"
							style={{ backdropFilter: blur }}
						/>
					)}
				</div>
			) : (
				<div className="absolute inset-0" style={{ filter: blur }}>
					<div
						data-preview-background
						data-background-kind={resolvedWallpaper ? resolvedWallpaperKind : "loading"}
						data-background-source={resolvedWallpaper ?? ""}
						className="absolute inset-0 bg-cover bg-center"
						style={backgroundStyle}
					/>
					{blur &&
						resolvedWallpaper &&
						wallpaperMirrorOffsets.map(([x, y]) => (
							<div
								key={`${x},${y}`}
								aria-hidden="true"
								className="pointer-events-none absolute inset-0 bg-cover bg-center"
								style={{
									...backgroundStyle,
									transform: `translate(${x * 100}%, ${y * 100}%) scale(${x ? -1 : 1}, ${y ? -1 : 1})`,
								}}
							/>
						))}
				</div>
			)}
			<div
				ref={containerRef}
				className="absolute inset-0"
				style={{
					filter: sceneEffects.shadowFilter,
					visibility: isGap ? "hidden" : "visible",
				}}
			>
				{input.basicPreview && (
					<canvas ref={input.basicCanvasRef} className="h-full w-full object-contain" />
				)}
			</div>
			{input.basicPreview && (
				<span className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/75 px-2 py-1 text-xs text-white">
					{te("basicPreview", "Basic preview · Effects and overlays unavailable")}
				</span>
			)}
			{/* Only render overlay after PIXI and video are fully initialized */}
			{pixiReady && videoReady && (
				<div
					ref={overlayRef}
					data-preview-overlay
					className="absolute inset-0 select-none"
					style={{
						pointerEvents: "none",
						visibility: isGap ? "hidden" : "visible",
					}}
					onPointerDown={handleOverlayPointerDown}
					onPointerMove={handleOverlayPointerMove}
					onPointerUp={handleOverlayPointerUp}
					onPointerLeave={handleOverlayPointerLeave}
				>
					<div
						ref={focusIndicatorRef}
						className="absolute rounded-md border border-[#2563EB]/80 bg-[#2563EB]/20 shadow-[0_0_0_1px_rgba(37,99,235,0.35)]"
						style={{ display: "none", pointerEvents: "none" }}
					/>
					<>
						<canvas
							ref={webcamBlurCanvasRef}
							data-webcam-motion-blur
							data-webcam-frame-style={webcam?.previewFrame ?? "soft-blur"}
							aria-hidden="true"
							className="pointer-events-none absolute"
							style={{ display: "none" }}
						/>
						{webcam && webcamVideoPath ? (
							<div
								ref={webcamBubbleRef}
								data-webcam-overlay
								data-webcam-ready={Boolean(
									webcamVideoDimensions && webcamMediaSynchronized,
								)}
								className="absolute"
								style={{
									display:
										webcam.enabled &&
										!isGap &&
										isWebcamVisibleAtTime(
											webcam,
											currentTime * 1000,
											timelineTime * 1000,
										)
											? "block"
											: "none",
									pointerEvents: "none",
								}}
							>
								<div
									ref={webcamBubbleInnerRef}
									className="relative h-full w-full overflow-hidden"
								>
									<div
										className="pointer-events-none absolute inset-0 overflow-hidden"
										style={{
											opacity:
												webcamVideoDimensions && webcamMediaSynchronized
													? 1
													: 0,
											transform: webcamMirror ? "scaleX(-1)" : undefined,
										}}
									>
										<div
											className="pointer-events-none absolute"
											style={webcamCropPreviewContentStyle}
										>
											<WebcamBackgroundBlurPreview
												backgroundBlur={
													webcam.enabled && webcam.backgroundBlur
														? webcam.backgroundBlur
														: DEFAULT_WEBCAM_BACKGROUND_BLUR
												}
												sourceKey={`editor:${webcamVideoPath}`}
												onBlurFrame={handleWebcamBlurFrame}
												crossOrigin="anonymous"
												ref={webcamVideoRef}
												src={webcamVideoPath}
												onError={onWebcamSourceError}
												className="pointer-events-none absolute inset-0 block h-full w-full object-fill"
												muted
												loop={webcam?.loop}
												playsInline
												preload="auto"
												aria-hidden="true"
												onLoadedMetadata={handleWebcamMediaReady}
												onLoadedData={handleWebcamMediaReady}
												onCanPlay={handleWebcamMediaReady}
												onSeeked={handleWebcamMediaReady}
											/>
										</div>
									</div>
									<svg
										data-webcam-glass-rim
										aria-hidden="true"
										focusable="false"
										className="pointer-events-none absolute inset-0 h-full w-full"
										style={{
											opacity:
												webcamVideoDimensions && webcamMediaSynchronized
													? 1
													: 0,
										}}
									>
										<path fill="none" stroke={GLASS_RIM_COLOR} />
									</svg>
								</div>
							</div>
						) : null}
					</>
					<PlaybackCaptions {...input} />
					<div
						className="absolute inset-0"
						style={{
							pointerEvents: "none",
						}}
					>
						<div
							className="absolute"
							style={{
								pointerEvents: "none",
								left: 0,
								top: 0,
								width: overlayRef.current?.clientWidth || 800,
								height: overlayRef.current?.clientHeight || 600,
							}}
						>
							{annotationRegions.length > 0 && (
								<PlaybackAnnotations
									annotationFrameStore={annotationFrameStore}
									clipPlaybackRef={clipPlaybackRef}
									annotationRegions={annotationRegions}
									overlayRef={overlayRef}
									annotationRecordingRect={annotationRecordingRect}
									onSelectAnnotation={onSelectAnnotation}
									selectedAnnotationId={selectedAnnotationId}
									onAnnotationPositionChange={onAnnotationPositionChange}
									onAnnotationBoundsChange={onAnnotationBoundsChange}
									onAnnotationSizeChange={onAnnotationSizeChange}
									onAnnotationContentChange={onAnnotationContentChange}
									onAnnotationDelete={onAnnotationDelete}
								/>
							)}
						</div>
					</div>
				</div>
			)}
			{/* Keep the source video off-screen instead of display:none so the
					browser continues producing presented frames for Pixi and preview sync. */}
			<video
				crossOrigin="anonymous"
				ref={attachVideo}
				src={previewLoad.url}
				className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
				style={{ visibility: isGap ? "hidden" : "visible" }}
				preload="auto"
				playsInline
				aria-hidden="true"
				onLoadedMetadata={(event) => {
					previewLoad.loadedMetadata = true;
					handleLoadedMetadata(event);
				}}
				onLoadedData={() => {
					previewLoad.loadedData = true;
				}}
				onDurationChange={(e) => {
					onDurationChange(e.currentTarget.duration);
				}}
				onError={(e) => {
					const video = e.currentTarget;
					const { code, pipeline, transport } = recordPreviewFailure(previewLoad, video);
					const kind =
						code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
							? "format"
							: code === MediaError.MEDIA_ERR_NETWORK
								? "network"
								: code === MediaError.MEDIA_ERR_DECODE
									? "decode"
									: "unknown";
					const detail = {
						format: "format not supported",
						network: "network error",
						decode: "decode error",
						unknown: "unknown error",
					}[kind];
					recordAppDiagnostic(
						`[VideoPlayback] Video load error: ${detail} code=${code ?? "unknown"} readyState=${video.readyState} networkState=${video.networkState} transport=${transport} pipeline=${pipeline} loadId=${previewLoad.loadId}`,
					);
					onError(te("videoLoadFailed", "Failed to load video"), {
						videoPath,
						kind,
						diagnosticId: previewLoad.loadId,
					});
				}}
			/>
		</div>
	);
}
