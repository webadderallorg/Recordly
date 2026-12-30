import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { getWebcamShadowFilter } from "@/lib/exporter/shadowProfile";
import { getWebcamGlassRimPath, getWebcamGlassRimWidth } from "../glassRim";
import {
	DEFAULT_WEBCAM_REACT_TO_ZOOM,
	DEFAULT_WEBCAM_ROUNDNESS,
	DEFAULT_WEBCAM_SHADOW,
	DEFAULT_WEBCAM_SIZE,
} from "../types";
import { getWebcamEdgeFeatherPixels } from "../webcamEdgeFeather";
import {
	getCropMatchedWebcamHeightPercent,
	getWebcamClipPath,
	getWebcamCornerRadiusPx,
	getWebcamCropSourceRect,
	getWebcamOverlayDimensionsPx,
	getWebcamOverlayPosition,
	scaleWebcamOverlayPixels,
} from "../webcamOverlay";
import { findPreviewClipAtTimelineTime } from "./clipPlayback";
import type { PlaybackProps } from "./playbackProps";
import type { usePlaybackState } from "./usePlaybackState";
import { isWebcamVisibleAtTime } from "./webcamSync";
export type usePlaybackWebcamLayoutInput = Pick<
	PlaybackProps & ReturnType<typeof usePlaybackState>,
	| "webcam"
	| "webcamVideoDimensions"
	| "webcamBubbleRef"
	| "webcamBlurCanvasRef"
	| "webcamBubbleInnerRef"
	| "overlayRef"
	| "webcamVideoPath"
	| "timelineTimeRef"
	| "clipRegionsRef"
	| "currentTimeRef"
	| "webcamMotionBlurRef"
	| "webcamVideoRef"
	| "webcamMediaSynchronized"
	| "isPlayingRef"
	| "isSeekingRef"
	| "zoomMotionBlurRef"
	| "animationStateRef"
	| "isPlaying"
>;
export function usePlaybackWebcamLayout(input: usePlaybackWebcamLayoutInput) {
	const {
		webcam,
		webcamVideoDimensions,
		webcamBubbleRef,
		webcamBlurCanvasRef,
		webcamBubbleInnerRef,
		overlayRef,
		webcamVideoPath,
		timelineTimeRef,
		clipRegionsRef,
		currentTimeRef,
		webcamMotionBlurRef,
		webcamVideoRef,
		webcamMediaSynchronized,
		isPlayingRef,
		isSeekingRef,
		zoomMotionBlurRef,
		animationStateRef,
		isPlaying,
	} = input;

	// Retain only a completed frame from the current source while a seek decodes.
	const renderedSourceRef = useRef<string | null>(null);
	const processedFrameRef = useRef<HTMLCanvasElement | null>(null);

	const webcamEnabled = webcam?.enabled ?? false;
	const webcamShape = webcam?.shape ?? "squircle";

	const webcamMargin = webcam?.margin ?? 24;

	const webcamWidth = webcam?.width ?? webcam?.size ?? DEFAULT_WEBCAM_SIZE;
	const rawWebcamHeight = webcam?.height ?? webcam?.size ?? DEFAULT_WEBCAM_SIZE;

	const webcamReactToZoom = webcam?.reactToZoom ?? DEFAULT_WEBCAM_REACT_TO_ZOOM;

	const webcamPositionPreset = webcam?.positionPreset ?? webcam?.corner ?? "bottom-right";

	const webcamPositionX = webcam?.positionX ?? 1;

	const webcamPositionY = webcam?.positionY ?? 1;

	const webcamCorner = webcam?.corner ?? "bottom-right";

	const webcamRoundness = webcam?.roundness ?? DEFAULT_WEBCAM_ROUNDNESS;

	const webcamShadow = webcam?.shadow ?? DEFAULT_WEBCAM_SHADOW;

	const webcamTimeOffsetMs = webcam?.timeOffsetMs;

	const webcamCropRegion = webcam?.cropRegion;

	const webcamMirror = webcam?.mirror ?? false;

	const webcamHeight = getCropMatchedWebcamHeightPercent(
		webcamWidth,
		rawWebcamHeight,
		webcamVideoDimensions?.width,
		webcamVideoDimensions?.height,
		webcamCropRegion,
		webcamShape,
	);

	const webcamCropPreviewContentStyle = useMemo<React.CSSProperties>(() => {
		if (!webcamVideoDimensions) {
			return { opacity: 0 };
		}

		const { sx, sy, sw, sh } = getWebcamCropSourceRect(
			webcamCropRegion,
			webcamVideoDimensions.width,
			webcamVideoDimensions.height,
		);
		const targetAspect =
			webcamShape === "circle"
				? 1
				: Math.max(0.01, webcamWidth) / Math.max(0.01, webcamHeight);
		const coverScale = Math.max(targetAspect / sw, 1 / sh);
		const drawWidth = webcamVideoDimensions.width * coverScale;
		const drawHeight = webcamVideoDimensions.height * coverScale;
		const drawX = (targetAspect - sw * coverScale) / 2 - sx * coverScale;
		const drawY = (1 - sh * coverScale) / 2 - sy * coverScale;

		return {
			left: `${(drawX / targetAspect) * 100}%`,
			top: `${drawY * 100}%`,
			width: `${(drawWidth / targetAspect) * 100}%`,
			height: `${drawHeight * 100}%`,
			maxWidth: "none",
			willChange: "left, top, width, height",
		};
	}, [webcamCropRegion, webcamHeight, webcamVideoDimensions, webcamWidth, webcamShape]);

	const applyWebcamBubbleLayout = useCallback(
		(zoomScale: number) => {
			const bubble = webcamBubbleRef.current;
			const blurCanvas = webcamBlurCanvasRef.current;
			const bubbleInner = webcamBubbleInnerRef.current;
			const overlay = overlayRef.current;
			if (
				!bubble ||
				!bubbleInner ||
				!overlay ||
				!webcamEnabled ||
				!webcamVideoPath ||
				!findPreviewClipAtTimelineTime(
					timelineTimeRef.current * 1000,
					clipRegionsRef.current,
				) ||
				!isWebcamVisibleAtTime(
					webcam,
					currentTimeRef.current,
					timelineTimeRef.current * 1000,
				)
			) {
				webcamMotionBlurRef.current.reset();
				renderedSourceRef.current = null;
				if (blurCanvas) blurCanvas.style.display = "none";
				if (bubble) {
					bubble.style.display = "none";
				}
				return;
			}
			const scaledMargin = scaleWebcamOverlayPixels(webcamMargin, overlay.clientWidth);

			const scaledDimensions = getWebcamOverlayDimensionsPx({
				shape: webcamShape,
				containerWidth: overlay.clientWidth,
				containerHeight: overlay.clientHeight,
				widthPercent: webcamWidth,
				heightPercent: webcamHeight,
				margin: scaledMargin,
				zoomScale,
				reactToZoom: webcamReactToZoom,
			});
			const scaledRadius = getWebcamCornerRadiusPx(
				webcamRoundness,
				scaledDimensions.width,
				scaledDimensions.height,
				webcamShape,
			);
			const { x, y } = getWebcamOverlayPosition({
				containerWidth: overlay.clientWidth,
				containerHeight: overlay.clientHeight,
				width: scaledDimensions.width,
				height: scaledDimensions.height,
				margin: scaledMargin,
				positionPreset: webcamPositionPreset,
				positionX: webcamPositionX,
				positionY: webcamPositionY,
				legacyCorner: webcamCorner,
			});

			bubble.style.display = "block";
			bubble.style.left = `${x}px`;
			bubble.style.top = `${y}px`;
			bubble.style.width = `${scaledDimensions.width}px`;
			bubble.style.height = `${scaledDimensions.height}px`;
			bubble.style.aspectRatio = `${scaledDimensions.width} / ${scaledDimensions.height}`;
			const webcamClipPath = getWebcamClipPath(
				webcamRoundness,
				scaledDimensions.width,
				scaledDimensions.height,
				webcamShape,
			);
			const shadowSize = Math.min(scaledDimensions.width, scaledDimensions.height);
			bubble.style.filter = getWebcamShadowFilter(shadowSize, webcamShadow);
			bubble.style.borderRadius = "0px";
			bubble.style.boxShadow = "none";

			bubbleInner.style.borderRadius = "0px";
			bubbleInner.style.overflow = "hidden";
			bubbleInner.style.contain = "paint";
			bubbleInner.style.clipPath = webcamClipPath;
			bubbleInner.style.setProperty("-webkit-clip-path", webcamClipPath);
			const rim = bubbleInner.querySelector<SVGSVGElement>("[data-webcam-glass-rim]");
			if (rim) {
				const viewBox = `0 0 ${scaledDimensions.width} ${scaledDimensions.height}`;
				if (rim.getAttribute("viewBox") !== viewBox) rim.setAttribute("viewBox", viewBox);
				const path = rim.querySelector("path");
				const contour = getWebcamGlassRimPath({
					...scaledDimensions,
					radius: scaledRadius,
					shape: webcamShape,
				});
				if (path) {
					const strokeWidth = String(
						getWebcamGlassRimWidth(scaledDimensions.width, scaledDimensions.height) * 2,
					);
					if (path.getAttribute("stroke-width") !== strokeWidth)
						path.setAttribute("stroke-width", strokeWidth);
					if (path.getAttribute("d") !== contour) path.setAttribute("d", contour);
				}
			}
			const edgeFeatherPx = getWebcamEdgeFeatherPixels(
				webcam?.previewFrame,
				overlay.clientWidth,
			);
			const video = webcamVideoRef.current;
			const processed = webcam?.backgroundBlur?.enabled ? processedFrameRef.current : null;
			if (!video || video.readyState < 2 || !webcamMediaSynchronized) {
				webcamMotionBlurRef.current.reset();
			}
			const blur =
				video && video.readyState >= 2 && webcamMediaSynchronized
					? webcamMotionBlurRef.current.render({
							// Keep one renderer throughout playback, including tiny zoom steps
							// and frames at rest, so edges/shadows never switch mid-animation.
							renderStill:
								edgeFeatherPx > 0 ||
								(isPlayingRef.current && !isSeekingRef.current),
							edgeFeatherPx,
							layout: { x, y, ...scaledDimensions, radius: scaledRadius },
							// Supersample small cameras even on standard-density displays.
							resolution: Math.max(2, window.devicePixelRatio || 1),
							shape: webcamShape,
							timeMs: timelineTimeRef.current * 1000,
							playing: isPlayingRef.current && !isSeekingRef.current,
							amount: zoomMotionBlurRef.current,
							source: processed ?? video,
							sourceWidth: processed?.width ?? video.videoWidth,
							sourceHeight: processed?.height ?? video.videoHeight,
							cropRegion: webcamCropRegion,
							mirror: webcamMirror,
							shadow: webcamShadow,
						})
					: null;
			if (blur && blurCanvas) {
				if (blurCanvas.width !== blur.canvas.width) blurCanvas.width = blur.canvas.width;
				if (blurCanvas.height !== blur.canvas.height)
					blurCanvas.height = blur.canvas.height;
				const context = blurCanvas.getContext("2d");
				if (context) {
					context.clearRect(0, 0, blurCanvas.width, blurCanvas.height);
					context.drawImage(blur.canvas, 0, 0);
					blurCanvas.style.width = `${blur.width}px`;
					blurCanvas.style.height = `${blur.height}px`;
					blurCanvas.style.left = `${blur.x}px`;
					blurCanvas.style.top = `${blur.y}px`;
					blurCanvas.style.display = "block";
					bubble.style.visibility = "hidden";
					renderedSourceRef.current = edgeFeatherPx > 0 ? webcamVideoPath : null;
					return;
				}
			}
			if (edgeFeatherPx > 0) {
				// A decoder temporarily loses HAVE_CURRENT_DATA during seeking. Keep
				// the last feathered frame until the ready event redraws the new one.
				if (blurCanvas) {
					blurCanvas.style.display =
						renderedSourceRef.current === webcamVideoPath ? "block" : "none";
				}
				bubble.style.visibility = "hidden";
				return;
			}
			renderedSourceRef.current = null;
			if (blurCanvas) blurCanvas.style.display = "none";
			bubble.style.visibility = "visible";
		},
		[
			webcamCorner,
			webcamRoundness,
			webcam,
			webcamShape,
			webcamEnabled,
			webcamMargin,
			webcamPositionPreset,
			webcamPositionX,
			webcamPositionY,
			webcamReactToZoom,
			webcamShadow,
			webcamHeight,
			webcamVideoPath,
			webcamWidth,
			webcamMediaSynchronized,
			webcamCropRegion,
			webcamMirror,
			webcamBubbleRef,
			webcamBlurCanvasRef,
			webcamBubbleInnerRef,
			overlayRef,
			timelineTimeRef,
			clipRegionsRef,
			currentTimeRef,
			webcamMotionBlurRef,
			webcamVideoRef,
			isPlayingRef,
			isSeekingRef,
			zoomMotionBlurRef,
		],
	);

	useEffect(() => () => webcamMotionBlurRef.current.destroy(), [webcamMotionBlurRef]);

	useEffect(() => {
		if (!isPlaying) {
			webcamMotionBlurRef.current.reset();
			// Keep the native video at the exact pose where playback stopped.
			applyWebcamBubbleLayout(animationStateRef.current.appliedScale || 1);
		}
	}, [isPlaying, webcamMotionBlurRef, applyWebcamBubbleLayout, animationStateRef]);
	const handleWebcamBlurFrame = useCallback(
		(canvas: HTMLCanvasElement | null) => {
			processedFrameRef.current = canvas;
			if (!canvas) renderedSourceRef.current = null;
			// A paused preview has no ticker to redraw the feathered overlay.
			applyWebcamBubbleLayout(animationStateRef.current.appliedScale || 1);
		},
		[applyWebcamBubbleLayout, animationStateRef],
	);
	return {
		handleWebcamBlurFrame,
		webcamEnabled,
		webcamMargin,
		webcamWidth,
		rawWebcamHeight,
		webcamReactToZoom,
		webcamPositionPreset,
		webcamPositionX,
		webcamPositionY,
		webcamCorner,
		webcamRoundness,
		webcamShadow,
		webcamTimeOffsetMs,
		webcamCropRegion,
		webcamMirror,
		webcamHeight,
		webcamCropPreviewContentStyle,
		applyWebcamBubbleLayout,
	};
}
