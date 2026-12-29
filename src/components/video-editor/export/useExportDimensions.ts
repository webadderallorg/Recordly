import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { translate } from "@/i18n/runtime";
import {
	calculateOutputDimensions,
	DEFAULT_MP4_CODEC,
	type ExportMp4FrameRate,
	type ExportQuality,
	GIF_SIZE_PRESETS,
	type GifSizePreset,
	probeSupportedMp4Dimensions,
	type SupportedMp4Dimensions,
} from "@/lib/exporter";
import { getSourceQualityBitrate } from "@/lib/exporter/exportBitrate";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import { capShareDimensions, type ShareResolution } from "../cloud/shareResolution";
import {
	calculateMp4ExportDimensions,
	calculateMp4SourceDimensions,
	fitCustomExportResolution,
	isValidCustomExportResolution,
	type Mp4SupportProbeSnapshot,
	shouldDebounceMp4SupportProbe,
} from "../exportDimensions";
import type { Mp4ExportRouting } from "../mp4ExportRouting";
import type { CropRegion } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { getSourceVideoDimensions } from "../videoPlayback/sourceVideoDimensions";

const MP4_CROP_PROBE_DEBOUNCE_MS = 200;

type Input = {
	onCustomExportResolutionChange?: (resolution: { width: number; height: number }) => void;
	customExportResolution?: { width: number; height: number };
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	isPreviewReady: boolean;
	aspectRatio: AspectRatio;
	cropRegion: CropRegion;
	mp4FrameRate: ExportMp4FrameRate;
	gifSizePreset: GifSizePreset;
};

export function useExportDimensions({
	onCustomExportResolutionChange,
	customExportResolution,
	videoPlaybackRef,
	isPreviewReady,
	aspectRatio,
	cropRegion,
	mp4FrameRate,
	gifSizePreset,
}: Input) {
	const [supportedSourceDimensions, setSupportedSourceDimensions] =
		useState<SupportedMp4Dimensions>({
			width: 1920,
			height: 1080,
			capped: false,
			encoderPath: null,
		});
	const requestRef = useRef(0);
	const previousProbeRef = useRef<Mp4SupportProbeSnapshot | null>(null);
	const source = getSourceVideoDimensions(videoPlaybackRef.current);
	const sourceWidth = source?.width || 1920;
	const sourceHeight = source?.height || 1080;
	const sourceDimensions = useMemo(
		() => ({ width: sourceWidth, height: sourceHeight }),
		[sourceWidth, sourceHeight],
	);
	const gifOutputDimensions = useMemo(
		() =>
			calculateOutputDimensions(
				sourceDimensions.width,
				sourceDimensions.height,
				gifSizePreset,
				GIF_SIZE_PRESETS,
			),
		[gifSizePreset, sourceDimensions],
	);
	const desiredSourceDimensions = useMemo(
		() =>
			calculateMp4SourceDimensions(
				sourceDimensions.width,
				sourceDimensions.height,
				aspectRatio,
				cropRegion,
			),
		[sourceDimensions, aspectRatio, cropRegion],
	);
	useEffect(() => {
		// A source switch can briefly expose the fallback 16:9 size. Never persist it.
		if (
			!isPreviewReady ||
			!onCustomExportResolutionChange ||
			!isValidCustomExportResolution(customExportResolution)
		)
			return;
		const next = fitCustomExportResolution(customExportResolution!, desiredSourceDimensions);
		if (
			next.width !== customExportResolution!.width ||
			next.height !== customExportResolution!.height
		)
			onCustomExportResolutionChange(next);
	}, [
		isPreviewReady,
		customExportResolution,
		desiredSourceDimensions,
		onCustomExportResolutionChange,
	]);
	const outputDimensions = useMemo(() => {
		const width = supportedSourceDimensions.encoderPath
			? supportedSourceDimensions.width
			: desiredSourceDimensions.width;
		const height = supportedSourceDimensions.encoderPath
			? supportedSourceDimensions.height
			: desiredSourceDimensions.height;
		const preset = (quality: ExportQuality) =>
			calculateMp4ExportDimensions(
				desiredSourceDimensions.width,
				desiredSourceDimensions.height,
				quality,
				undefined,
				aspectRatio,
			);
		return {
			hd: preset("hd"),
			custom: isValidCustomExportResolution(customExportResolution)
				? { ...customExportResolution! }
				: { width: 0, height: 0 },
			medium: preset("medium"),
			good: preset("good"),
			high: preset("high"),
			source: calculateMp4ExportDimensions(width, height, "source"),
		};
	}, [supportedSourceDimensions, desiredSourceDimensions, customExportResolution, aspectRatio]);
	const ensureSupportedSourceDimensions = useCallback(
		async (
			frameRate: ExportMp4FrameRate,
			quality: ExportQuality = "source",
			shareResolution?: ShareResolution,
			route?: Pick<Mp4ExportRouting, "pipelineModel" | "backendPreference">,
			aspectRatioOverride?: AspectRatio,
		) => {
			// Multi-ratio exports re-run this with another canvas ratio.
			const canvas =
				aspectRatioOverride && aspectRatioOverride !== aspectRatio
					? calculateMp4SourceDimensions(
							sourceDimensions.width,
							sourceDimensions.height,
							aspectRatioOverride,
							cropRegion,
						)
					: desiredSourceDimensions;
			const requested = calculateMp4ExportDimensions(
				canvas.width,
				canvas.height,
				quality,
				canvas !== desiredSourceDimensions &&
					isValidCustomExportResolution(customExportResolution)
					? fitCustomExportResolution(customExportResolution!, canvas)
					: customExportResolution,
				aspectRatioOverride ?? aspectRatio,
			);
			const target = shareResolution
				? capShareDimensions(requested, shareResolution)
				: requested;
			// Modern native routes can encode raw frames with bundled FFmpeg when
			// WebCodecs cannot encode this size. Browser-only routes still probe below.
			const canUseNativeEncoder = route
				? route.pipelineModel === "modern" && route.backendPreference !== "webcodecs"
				: shareResolution !== undefined;
			if (
				canUseNativeEncoder &&
				typeof window.electronAPI?.nativeVideoExportStart === "function"
			) {
				return { ...target, capped: false, encoderPath: null };
			}
			const result = await probeSupportedMp4Dimensions({
				width: target.width,
				height: target.height,
				frameRate,
				codec: DEFAULT_MP4_CODEC,
				getBitrate: getSourceQualityBitrate,
			});
			if (!result.encoderPath) {
				throw new Error(
					translate(
						"notifications.encodingUnsupported",
						"Video encoding not supported on this system. Tried codec {{codec}} at {{fps}} FPS up to {{width}}x{{height}}.",
						{
							codec: DEFAULT_MP4_CODEC,
							fps: frameRate,
							width: target.width,
							height: target.height,
						},
					),
				);
			}
			if (quality !== "source" && result.capped) {
				throw new Error(
					translate(
						"notifications.resolutionUnsupported",
						"This system cannot export {{width}} × {{height}} at {{fps}} FPS. Choose a lower resolution or frame rate.",
						{ width: target.width, height: target.height, fps: frameRate },
					),
				);
			}
			return result;
		},
		[
			aspectRatio,
			cropRegion,
			sourceDimensions,
			desiredSourceDimensions,
			customExportResolution,
		],
	);

	const sourceProbeRef = useRef(ensureSupportedSourceDimensions);
	// Explicit custom validation stays fresh without restarting the source-only probe.
	useEffect(() => {
		sourceProbeRef.current = ensureSupportedSourceDimensions;
	}, [ensureSupportedSourceDimensions]);
	useEffect(() => {
		const probeSource = sourceProbeRef.current;
		let cancelled = false;
		const requestId = ++requestRef.current;
		const snapshot: Mp4SupportProbeSnapshot = {
			sourceWidth: sourceDimensions.width,
			sourceHeight: sourceDimensions.height,
			targetWidth: desiredSourceDimensions.width,
			targetHeight: desiredSourceDimensions.height,
			aspectRatio,
			frameRate: mp4FrameRate,
		};
		const shouldDebounce = shouldDebounceMp4SupportProbe(previousProbeRef.current, snapshot);
		previousProbeRef.current = snapshot;
		const fallback = { ...desiredSourceDimensions, capped: false, encoderPath: null };
		setSupportedSourceDimensions(fallback);
		const runProbe = () => {
			void probeSource(mp4FrameRate)
				.then((result) => {
					if (!cancelled && requestId === requestRef.current)
						setSupportedSourceDimensions(result);
				})
				.catch(() => {
					if (!cancelled && requestId === requestRef.current)
						setSupportedSourceDimensions(fallback);
				});
		};
		const timeoutId = shouldDebounce
			? window.setTimeout(runProbe, MP4_CROP_PROBE_DEBOUNCE_MS)
			: null;
		if (timeoutId === null) runProbe();
		return () => {
			cancelled = true;
			if (timeoutId !== null) window.clearTimeout(timeoutId);
		};
	}, [sourceDimensions, desiredSourceDimensions, aspectRatio, mp4FrameRate]);

	return {
		gifOutputDimensions,
		canvasDimensions: desiredSourceDimensions,
		mp4OutputDimensions: outputDimensions,
		supportedMp4SourceDimensions: supportedSourceDimensions,
		ensureSupportedMp4SourceDimensions: ensureSupportedSourceDimensions,
	};
}
