import { buildNativeCursorAtlas } from "@/components/video-editor/videoPlayback/cursorRenderer";
import {
	computePaddedLayout,
	scalePreviewBorderRadius,
} from "@/components/video-editor/videoPlayback/layoutUtils";
import { getSceneEffectMetrics } from "@/components/video-editor/videoPlayback/sceneEffects";
import { redactDiagnostic } from "@/lib/feedback/diagnosticRedaction";
import { DEFAULT_WALLPAPER_PATH, isVideoWallpaperSource } from "@/lib/wallpapers";
import { normalizeLightningRuntimePlatform } from "./backendPolicy";
import { getLocalFilePath } from "./localMediaSource";
import { buildMetalFrames, metalVideoCoversOutput } from "./metalFrames";
import {
	getNowMs,
	NATIVE_STATIC_LAYOUT_FRAME_COMPLETE_PROGRESS,
	NATIVE_STATIC_LAYOUT_MAX_EXTRACTING_PROGRESS,
	STATIC_LAYOUT_CHUNK_DURATION_SEC,
} from "./modernExportConstants";
import type { ModernExportHooks } from "./modernExportHooks";
import type { ModernExportSession } from "./modernExportSession";
import { usesMetalExport } from "./modernNativeStaticEligibility";
import { type NativeAudioPlan } from "./nativeExportAudioPlan";
import { metalSourceTimes } from "./nativeExportTimeline";
import { roundNativeStaticLayoutContentSize } from "./nativeStaticLayoutGeometry";
import { getNativeStaticLayoutCursorSize } from "./nativeStaticLayoutOverlays";
import { resolveExportWallpaper } from "./rendererMedia";

import { type DecodedVideoInfo } from "./streamingDecoder";
import type { ExportFfmpegAudioMuxBreakdown, ExportResult } from "./types";

type Hooks = Pick<
	ModernExportHooks,
	| "buildNativeStaticLayoutVideoTimelineSegments"
	| "cleanupNativeStaticLayoutBackground"
	| "getNativeStaticLayoutAudioOptions"
	| "getNativeStaticLayoutCursorSize"
	| "getNativeStaticLayoutCursorTelemetry"
	| "getNativeStaticLayoutSkipReason"
	| "getNativeStaticLayoutSkipReasons"
	| "getNativeStaticLayoutSourceCrop"
	| "getNativeStaticLayoutWebcamOverlay"
	| "getNativeStaticLayoutZoomTelemetry"
	| "getNativeVideoSourcePath"
	| "isDefaultCropRegion"
	| "resolveNativeStaticLayoutBackground"
	| "shouldUseNativeStaticLayoutTimelineMap"
>;

type Session = Pick<
	ModernExportSession,
	"cancelled" | "config" | "metrics" | "native" | "progress" | "throwIfCancelled"
>;

export async function tryExportNativeStaticLayout(
	session: Session,
	hooks: Hooks,
	videoInfo: DecodedVideoInfo,
	audioPlan: NativeAudioPlan,
	effectiveDuration: number,
	totalFrames: number,
): Promise<ExportResult | null> {
	session.metrics.recordBackendAttempt({ route: "native-static-layout", status: "attempted" });
	const metal = usesMetalExport(session.config);
	const start = getNowMs();
	if (metal)
		session.config.onDiagnostic?.("metal-export-started", {
			width: session.config.width,
			height: session.config.height,
			frameRate: session.config.frameRate,
			totalFrames,
		});
	const result = await exportNativeStaticLayout(
		session,
		hooks,
		videoInfo,
		audioPlan,
		effectiveDuration,
		totalFrames,
	);
	session.metrics.recordBackendAttempt({
		route: "native-static-layout",
		status: result?.success ? "selected" : "unavailable",
		reason: session.native.nativeStaticLayoutSkipReasons.join(", ") || result?.error,
	});
	if (metal) {
		const status = session.cancelled ? "cancelled" : result?.success ? "completed" : "fallback";
		session.config.onDiagnostic?.("metal-export-" + status, {
			elapsedMs: Math.round(getNowMs() - start),
			reason: session.native.nativeStaticLayoutSkipReason ?? undefined,
		});
	}
	// Capture the selected route in metrics returned by a successful native export.
	if (result?.metrics) result.metrics.diagnostics = session.metrics.buildDiagnosticSnapshot();
	return result;
}

export async function exportNativeStaticLayout(
	session: Session,
	hooks: Hooks,
	videoInfo: DecodedVideoInfo,
	audioPlan: NativeAudioPlan,
	effectiveDuration: number,
	totalFrames: number,
): Promise<ExportResult | null> {
	const skipReason = hooks.getNativeStaticLayoutSkipReason(
		audioPlan,
		videoInfo,
		effectiveDuration,
	);
	const skipReasons = skipReason
		? hooks.getNativeStaticLayoutSkipReasons(audioPlan, videoInfo, effectiveDuration)
		: [];
	if (skipReason) {
		session.native.nativeStaticLayoutSkipReason = skipReason;
		session.native.nativeStaticLayoutSkipReasons = skipReasons;
		console.info("[VideoExporter] Native static layout skipped", {
			reason: skipReason,
			reasons: skipReasons,
			audioMode: audioPlan.audioMode,
			zoomRegions: session.config.zoomRegions?.length ?? 0,
			speedRegions: session.config.speedRegions?.length ?? 0,
			audioRegions: session.config.audioRegions?.length ?? 0,
			annotationRegions: session.config.annotationRegions?.length ?? 0,
			backgroundBlur: session.config.backgroundBlur,
			hasCursorOverlay:
				session.config.showCursor === true &&
				(session.config.cursorTelemetry?.length ?? 0) > 0,
			experimentalNativeExport: session.config.experimentalNativeExport === true,
		});
		return null;
	}

	const sourcePath = hooks.getNativeVideoSourcePath();
	session.config.onStage?.("prepare-native-audio");
	const audioOptions = await hooks.getNativeStaticLayoutAudioOptions(audioPlan, totalFrames);
	if (!sourcePath || !audioOptions) {
		session.native.nativeStaticLayoutSkipReason = !sourcePath
			? "missing-source-path"
			: "missing-audio-options";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		return null;
	}
	session.config.onStage?.("prepare-native-background");
	const metal = usesMetalExport(session.config);
	const wallpaper = session.config.wallpaper?.trim() || DEFAULT_WALLPAPER_PATH;
	const paintWallpaper = metal && !/^#?[0-9a-f]{6}$/i.test(wallpaper);
	const background = paintWallpaper
		? { backgroundColor: "#000000", backgroundImagePath: null }
		: await hooks.resolveNativeStaticLayoutBackground();
	if (!background) {
		session.native.nativeStaticLayoutSkipReason =
			session.native.nativeStaticLayoutBackgroundSkipReason ?? "unsupported-background";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		return null;
	}

	const layout = computePaddedLayout({
		width: session.config.width,
		height: session.config.height,
		padding: session.config.padding ?? 0,
		cropRegion: session.config.cropRegion,
		videoWidth: videoInfo.width,
		videoHeight: videoInfo.height,
	});
	const contentSize = roundNativeStaticLayoutContentSize({
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
	});
	const contentWidth = contentSize.width;
	const contentHeight = contentSize.height;
	if (
		contentWidth > session.config.width ||
		contentHeight > session.config.height ||
		!Number.isFinite(effectiveDuration) ||
		effectiveDuration <= 0
	) {
		session.native.nativeStaticLayoutSkipReason = "invalid-layout-or-duration";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		await hooks.cleanupNativeStaticLayoutBackground(background);
		return null;
	}

	const offsetX = Math.round(layout.centerOffsetX);
	const offsetY = Math.round(layout.centerOffsetY);
	const sourceCrop = hooks.isDefaultCropRegion()
		? null
		: hooks.getNativeStaticLayoutSourceCrop(videoInfo);
	// Decide whether the video fills the frame before rounding for the encoder.
	// Even-size rounding can otherwise turn a full-frame fit into a rounded inset.
	const logicalBorderRadius = scalePreviewBorderRadius(
		layout.croppedDisplayWidth,
		layout.croppedDisplayHeight,
		session.config.borderRadius ?? 0,
		{ width: session.config.width, height: session.config.height },
	);
	const borderRadius =
		logicalBorderRadius === 0
			? 0
			: scalePreviewBorderRadius(
					contentWidth,
					contentHeight,
					session.config.borderRadius ?? 0,
				);
	const webcamOverlay = hooks.getNativeStaticLayoutWebcamOverlay();

	const cursorTelemetry = metal ? undefined : hooks.getNativeStaticLayoutCursorTelemetry();
	const needsCursor = metal
		? session.config.showCursor !== false && !!session.config.cursorTelemetry?.length
		: !!cursorTelemetry?.length;
	const sourceTimes = metal
		? metalSourceTimes(session.config, videoInfo, totalFrames)
		: undefined;
	const zoomTelemetry = hooks.getNativeStaticLayoutZoomTelemetry(
		layout,
		totalFrames,
		sourceTimes,
	);
	const mask = {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
	};
	const covered =
		metal &&
		!sourceTimes?.includes(-1) &&
		metalVideoCoversOutput(session.config, mask, logicalBorderRadius, zoomTelemetry);
	const shadowIntensity =
		!covered && session.config.showShadow
			? Math.min(1, Math.max(0, session.config.shadowIntensity))
			: 0;
	const needsTimelineMap =
		!metal && hooks.shouldUseNativeStaticLayoutTimelineMap(videoInfo, effectiveDuration);
	const timelineSegments = needsTimelineMap
		? hooks.buildNativeStaticLayoutVideoTimelineSegments(videoInfo)
		: undefined;
	if (needsTimelineMap && !timelineSegments?.length) {
		session.native.nativeStaticLayoutSkipReason =
			(session.config.speedRegions ?? []).length > 0
				? "invalid-native-speed-timeline"
				: "invalid-native-trim-timeline";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		await hooks.cleanupNativeStaticLayoutBackground(background);
		return null;
	}
	const cursorSize = metal
		? getNativeStaticLayoutCursorSize(
				{ ...session.config, cursorSize: session.config.cursorSize ?? 1.4 },
				layout.croppedDisplayWidth,
			)
		: hooks.getNativeStaticLayoutCursorSize(contentWidth);
	const cursorAtlas = needsCursor
		? await buildNativeCursorAtlas(
				session.config.cursorStyle ?? "tahoe",
				metal ? cursorSize : undefined,
			).catch((error) => {
				console.warn("[VideoExporter] Native cursor atlas unavailable", error);
				return null;
			})
		: null;
	if (needsCursor && !cursorAtlas) {
		session.native.nativeStaticLayoutSkipReason = "cursor-atlas-unavailable";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		await hooks.cleanupNativeStaticLayoutBackground(background);
		return null;
	}
	const startedAt = getNowMs();
	const sessionId = `recordly-static-layout-${Date.now()}-${Math.random()
		.toString(36)
		.slice(2, 8)}`;
	const previousEncodeBackend = session.metrics.encodeBackend;
	const previousEncoderName = session.metrics.encoderName;
	const previousDiagnosticEncoder = session.metrics.diagnosticEncoder;
	const previousDiagnosticMuxer = session.metrics.diagnosticMuxer;
	const restoreEncoderState = () => {
		session.metrics.encodeBackend = previousEncodeBackend;
		session.metrics.encoderName = previousEncoderName;
		session.metrics.diagnosticEncoder = previousDiagnosticEncoder;
		session.metrics.diagnosticMuxer = previousDiagnosticMuxer;
	};

	session.progress.exportStartTimeMs = startedAt;
	session.progress.lastThroughputLogTimeMs = startedAt;
	session.progress.lastProgressSampleTimeMs = startedAt;
	session.progress.lastProgressSampleFrame = 0;
	session.native.nativeStaticLayoutSessionId = sessionId;
	session.metrics.diagnosticEncoder = undefined;
	session.metrics.diagnosticMuxer = "native-static-layout";
	session.native.nativeStaticLayoutSkipReason = null;
	session.native.nativeStaticLayoutSkipReasons = [];
	session.progress.nativeStaticLayoutAverageFps = null;
	session.metrics.encodeBackend = "ffmpeg";
	const runtimePlatform =
		typeof navigator !== "undefined"
			? normalizeLightningRuntimePlatform(navigator.userAgent)
			: "unknown";
	session.metrics.encoderName =
		runtimePlatform === "darwin" && metal
			? "macos-metal-compositor"
			: session.config.experimentalNativeExport === true && runtimePlatform === "win32"
				? "windows-native-compositor"
				: "static-layout-h264-nvenc";
	session.progress.reportProgress(0, totalFrames, "preparing");
	let unsubscribeNativeProgress: (() => void) | undefined;
	unsubscribeNativeProgress = window.electronAPI.onNativeStaticLayoutExportProgress?.(
		(progress) => {
			if (progress.sessionId && progress.sessionId !== sessionId) {
				return;
			}
			if (!Number.isFinite(progress.currentFrame) || !Number.isFinite(progress.totalFrames)) {
				return;
			}
			if (progress.nvidiaCudaFailed) session.progress.nvidiaCudaFailed = true;

			const nativeTotalFrames = Math.max(1, Math.floor(progress.totalFrames));
			const rawNativeCurrentFrame = Math.max(0, Math.floor(progress.currentFrame));
			const rawNativePercentage = Number.isFinite(progress.percentage)
				? Math.max(0, progress.percentage)
				: 0;
			if (
				progress.backend === "nvidia-cuda-compositor" ||
				progress.backend === "macos-metal-compositor" ||
				progress.backend === "windows-d3d11-compositor"
			) {
				session.metrics.encoderName = progress.backend;
			}
			if (
				progress.stage === "preparing" ||
				(progress.stage !== "finalizing" &&
					rawNativeCurrentFrame === 0 &&
					rawNativePercentage <= 3)
			) {
				session.progress.nativeStaticLayoutAverageFps = null;
				session.metrics.processedFrameCount = 0;
				session.progress.reportProgress(0, totalFrames, "preparing");
				return;
			}
			const progressPercentFrame = Number.isFinite(progress.percentage)
				? Math.floor((nativeTotalFrames * progress.percentage) / 100)
				: 0;
			const nativeCurrentFrame = Math.max(rawNativeCurrentFrame, progressPercentFrame);
			const nativeFramesComplete = nativeCurrentFrame >= nativeTotalFrames;
			const nativeFinalizingProgress =
				progress.stage === "finalizing" && Number.isFinite(progress.percentage)
					? Math.max(
							NATIVE_STATIC_LAYOUT_FRAME_COMPLETE_PROGRESS,
							Math.min(99, progress.percentage),
						)
					: NATIVE_STATIC_LAYOUT_FRAME_COMPLETE_PROGRESS;
			const maxExtractingFrame = Math.max(
				0,
				Math.min(
					totalFrames - 1,
					Math.floor(totalFrames * (NATIVE_STATIC_LAYOUT_MAX_EXTRACTING_PROGRESS / 100)),
				),
			);
			const currentFrame = Math.min(
				maxExtractingFrame,
				Math.max(session.metrics.processedFrameCount, nativeCurrentFrame),
			);
			session.progress.nativeStaticLayoutAverageFps =
				progress.stage === "finalizing"
					? null
					: typeof progress.instantFps === "number" &&
							Number.isFinite(progress.instantFps) &&
							progress.instantFps > 0
						? progress.instantFps
						: typeof progress.averageFps === "number" &&
								Number.isFinite(progress.averageFps) &&
								progress.averageFps > 0
							? progress.averageFps
							: null;
			session.metrics.processedFrameCount = currentFrame;
			if (progress.stage === "finalizing" || nativeFramesComplete) {
				session.progress.reportFinalizingProgress(totalFrames, nativeFinalizingProgress);
			} else {
				session.progress.reportProgress(currentFrame, totalFrames, "extracting");
			}
		},
	);

	try {
		session.throwIfCancelled();
		session.config.onStage?.("run-native-compositor");
		let metalWallpaper: string | undefined;
		let backgroundVideoPath: string | undefined;
		if (paintWallpaper && !covered && isVideoWallpaperSource(wallpaper)) {
			backgroundVideoPath = wallpaper.startsWith("/wallpapers/")
				? wallpaper
				: (getLocalFilePath(wallpaper) ?? undefined);
			if (!backgroundVideoPath) throw Error("Video wallpaper requires renderer playback");
		} else if (paintWallpaper && !covered) {
			const { resolveWallpaperForExport, renderStaticBackground } = await import(
				"./staticBackgroundCanvas"
			);
			const resolved = await resolveExportWallpaper(() =>
				resolveWallpaperForExport(wallpaper),
			);
			session.throwIfCancelled();
			const canvas = await renderStaticBackground(resolved, session.config);
			metalWallpaper = canvas.toDataURL("image/png");
			session.throwIfCancelled();
		}
		const frames = metal
			? buildMetalFrames(
					session.config,
					mask,
					zoomTelemetry,
					cursorAtlas,
					cursorSize,
					totalFrames,
					logicalBorderRadius,
					shadowIntensity,
					sourceTimes,
				)
			: undefined;
		let metalLayers;
		if (
			metal &&
			(session.config.annotationRegions?.length || session.config.autoCaptions?.length)
		) {
			const { buildMetalLayers } = await import("./metalLayers");
			metalLayers = await buildMetalLayers(
				session.config,
				mask,
				zoomTelemetry,
				sourceTimes,
				totalFrames,
				() => session.throwIfCancelled(),
			);
			session.throwIfCancelled();
		}
		const result = await window.electronAPI.nativeStaticLayoutExport({
			backgroundVideoPath,
			metalLayers,
			...frames,
			metalWallpaper,
			sessionId,
			inputPath: sourcePath,
			width: session.config.width,
			height: session.config.height,
			frameRate: session.config.frameRate,
			bitrate: session.config.bitrate,
			encodingMode: session.config.encodingMode ?? "balanced",
			durationSec: effectiveDuration,
			contentWidth,
			contentHeight,
			offsetX,
			offsetY,
			sourceCropX: sourceCrop?.x,
			sourceCropY: sourceCrop?.y,
			sourceCropWidth: sourceCrop?.width,
			sourceCropHeight: sourceCrop?.height,
			backgroundColor: background.backgroundColor,
			backgroundImagePath: background.backgroundImagePath ?? null,
			backgroundBlurPx: getSceneEffectMetrics({
				viewportWidth: session.config.width,
				backgroundBlur: session.config.backgroundBlur ?? 0,
				shadowIntensity: 0,
			}).backgroundBlurPx,
			borderRadius,
			shadowIntensity,
			webcamInputPath: webcamOverlay?.inputPath ?? null,
			webcamLeft: webcamOverlay?.left,
			webcamTop: webcamOverlay?.top,
			webcamSize: webcamOverlay?.size,
			webcamRadius: webcamOverlay?.radius,
			webcamShadowIntensity: webcamOverlay?.shadowIntensity,
			webcamMirror: webcamOverlay?.mirror,
			webcamTimeOffsetMs: webcamOverlay?.timeOffsetMs,
			cursorTelemetry,
			cursorSize,
			cursorAtlasPngDataUrl: cursorAtlas?.dataUrl ?? null,
			cursorAtlasEntries: metal ? undefined : cursorAtlas?.entries,
			zoomTelemetry: metal ? undefined : zoomTelemetry,
			timelineSegments,
			chunkDurationSec: STATIC_LAYOUT_CHUNK_DURATION_SEC,
			experimentalWindowsGpuCompositor: session.config.experimentalNativeExport === true,
			experimentalNvidiaCudaExport: session.config.experimentalNvidiaCudaExport === true,
			audioOptions: {
				...audioOptions,
				outputDurationSec: effectiveDuration,
			},
		});

		if (session.cancelled) {
			// Native finalization may already have retired the session, leaving
			// cancellation with no handle to the completed temporary file.
			if (result.tempPath) await window.electronAPI.discardExportedTemp(result.tempPath);
			return {
				success: false,
				error: "Export cancelled",
				metrics: session.metrics.buildExportMetrics(),
			};
		}

		if (!result.success || !result.tempPath) {
			console.warn("[VideoExporter] Native static layout export unavailable", {
				error: redactDiagnostic(result.error ?? "").slice(0, 300),
			});
			session.native.nativeStaticLayoutSkipReason = redactDiagnostic(
				result.error || "native-static-export-unavailable",
			).slice(0, 300);
			session.native.nativeStaticLayoutSkipReasons = [
				session.native.nativeStaticLayoutSkipReason,
			];
			restoreEncoderState();
			return null;
		}

		const elapsedMs = getNowMs() - startedAt;
		session.metrics.encoderName = result.encoderName ?? "static-layout-h264-nvenc";
		session.progress.nativeStaticLayoutAverageFps = null;
		session.metrics.processedFrameCount = totalFrames;
		session.metrics.decodeLoopTimeMs = result.metrics?.chunkExecMs ?? elapsedMs;
		session.metrics.finalizationTimeMs = Math.max(
			0,
			elapsedMs - session.metrics.decodeLoopTimeMs,
		);
		session.metrics.finalizationStageMs.nativeExportFinalizeMs = elapsedMs;
		if (result.metrics) {
			const metrics: ExportFfmpegAudioMuxBreakdown = {
				tempVideoWriteMs: result.metrics.tempVideoWriteMs,
				tempEditedAudioWriteMs: result.metrics.tempEditedAudioWriteMs,
				ffmpegExecMs: result.metrics.ffmpegExecMs,
				muxedVideoReadMs: result.metrics.muxedVideoReadMs,
				tempVideoBytes: result.metrics.tempVideoBytes,
				tempEditedAudioBytes: result.metrics.tempEditedAudioBytes,
				muxedVideoBytes: result.metrics.muxedVideoBytes,
				chunkCount: result.metrics.chunkCount,
				chunkDurationSec: result.metrics.chunkDurationSec,
				chunkExecMs: result.metrics.chunkExecMs,
				concatExecMs: result.metrics.concatExecMs,
				staticAssetExecMs: result.metrics.staticAssetExecMs,
				fallbackChunkCount: result.metrics.fallbackChunkCount,
				videoOnlyBytes: result.metrics.videoOnlyBytes,
				chunks: result.metrics.chunks,
			};
			session.metrics.finalizationStageMs.ffmpegAudioMuxBreakdown = metrics;
		}
		session.progress.reportFinalizingProgress(totalFrames, 99);

		return {
			success: true,
			tempFilePath: result.tempPath,
			metrics: session.metrics.buildExportMetrics(),
		};
	} catch (error) {
		if (session.cancelled) {
			return {
				success: false,
				error: "Export cancelled",
				metrics: session.metrics.buildExportMetrics(),
			};
		}

		const reason = redactDiagnostic(
			error instanceof Error ? error.message : String(error),
		).slice(0, 300);
		console.warn("[VideoExporter] Native static layout export failed; falling back", reason);
		if (metal) session.config.onDiagnostic?.("metal-export-error", { reason });
		session.native.nativeStaticLayoutSkipReason = "native-static-runtime-failed";
		session.native.nativeStaticLayoutSkipReasons = [
			session.native.nativeStaticLayoutSkipReason,
		];
		restoreEncoderState();
		return null;
	} finally {
		unsubscribeNativeProgress?.();
		await hooks.cleanupNativeStaticLayoutBackground(background);
		if (session.native.nativeStaticLayoutSessionId === sessionId) {
			session.native.nativeStaticLayoutSessionId = null;
		}
	}
}
