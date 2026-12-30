import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { getTempStorageDir } from "../../../storageLocations";
import { getFfprobeBinaryPath } from "../../ffmpeg/binary";
import {
	buildNativeStaticLayoutChunks,
	type NativeStaticLayoutExportArgsConfig,
} from "../../nativeVideoExport";
import { muxNativeVideoExportAudio } from "./audio";
import { tryNativeStaticGpuExport } from "./gpuAttempt";
import {
	hasNativeStaticLayoutSourceCrop,
	hasNativeStaticLayoutTimeline,
	normalizeNativeStaticLayoutBackground,
	shouldUsePrecompositedStaticLayout,
} from "./layout";
import { renderMetalLayout, supportsMetalLayout } from "./metal";
import { createMetalValidation } from "./metalValidation";
import { validateNativeVideoOutputFile } from "./probe";
import { nativeStaticLayoutExportSessions } from "./sessions";
import { prepareNativeStaticLayoutSourceInput } from "./sourceProxy";
import { renderNativeStaticFfmpeg } from "./staticFfmpeg";
import { removeTemporaryExportFile } from "./stream";
import { prepareNativeStaticLayoutTimelineMap } from "./timeline";
import {
	type NativeStaticLayoutExportMetrics,
	type NativeStaticLayoutExportOptions,
	type NativeStaticLayoutExportProgress,
	type NativeStaticLayoutExportSession,
} from "./types";

export async function exportNativeStaticLayoutVideo(
	ffmpegPath: string,
	options: NativeStaticLayoutExportOptions,
	onProgress?: (progress: NativeStaticLayoutExportProgress) => void,
	onOutputFile?: (filePath: string) => void,
	watchOwner?: (session: NativeStaticLayoutExportSession) => () => void,
) {
	if (options.width % 2 !== 0 || options.height % 2 !== 0) {
		throw new Error("Native static layout export requires even output dimensions");
	}
	if (!Number.isFinite(options.durationSec) || options.durationSec <= 0) {
		throw new Error("Native static layout export requires a positive duration");
	}
	const sessionId =
		options.sessionId ??
		`recordly-static-layout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	if (typeof sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(sessionId)) {
		throw new Error("Native static layout export requires a safe session ID");
	}
	const metal =
		process.platform === "darwin" &&
		process.arch === "arm64" &&
		process.env.RECORDLY_METAL_EXPORT !== "0" &&
		options.metalFrames !== undefined;
	if (options.metalFrames && !metal) throw new Error("Metal export unavailable");
	if (metal && !supportsMetalLayout(options)) throw new Error("Unsupported Metal layout");
	options = await normalizeNativeStaticLayoutBackground(options);
	if (
		options.webcamInputPath &&
		!metal &&
		!(options.experimentalWindowsGpuCompositor && process.platform === "win32")
	) {
		throw new Error("Native webcam overlay requires the Windows GPU compositor");
	}
	if (
		options.zoomTelemetry?.length &&
		!metal &&
		!(options.experimentalWindowsGpuCompositor && process.platform === "win32")
	) {
		throw new Error("Native zoom telemetry requires the Windows GPU compositor");
	}
	if (
		options.cursorTelemetry?.length &&
		!(options.experimentalWindowsGpuCompositor && process.platform === "win32")
	) {
		throw new Error("Native cursor telemetry requires the Windows GPU compositor");
	}

	const chunkDurationSec = Math.max(1, Math.min(300, options.chunkDurationSec ?? 120));
	const chunks = buildNativeStaticLayoutChunks(options.durationSec, chunkDurationSec);
	if (chunks.length === 0) {
		throw new Error("Native static layout export produced no chunks");
	}

	let signalCleanupComplete!: () => void;
	const cleanupComplete = new Promise<void>((resolve) => {
		signalCleanupComplete = resolve;
	});
	const probe = new AbortController();
	let validation: ReturnType<typeof createMetalValidation>;
	const session: NativeStaticLayoutExportSession = {
		cancelValidation() {
			probe.abort();
			validation?.cancel();
		},
		terminating: false,
		currentProcess: null,
		cleanupComplete,
	};
	const tempRoot = await getTempStorageDir();
	// Session IDs correlate IPC only. A later job may reuse one while a
	// completed output is still waiting for the user to choose a save location.
	if (nativeStaticLayoutExportSessions.has(sessionId))
		throw Error("Static export session already active");
	const chunkDirectory = path.join(tempRoot, "recordly-static-layout-" + randomUUID());
	const concatListPath = path.join(chunkDirectory, "chunks.txt");
	const videoOnlyPath = chunkDirectory + ".mp4";
	const detachOwner = watchOwner?.(session);
	let outputPathToKeep: string | null = null;
	let videoOutputValidated = false;
	const metrics: NativeStaticLayoutExportMetrics = {
		chunkCount: chunks.length,
		chunkDurationSec,
		chunkExecMs: 0,
		fallbackChunkCount: 0,
		chunks: [],
	};
	try {
		nativeStaticLayoutExportSessions.set(sessionId, session);
		onOutputFile?.(videoOnlyPath);
		const ffprobePath = await getFfprobeBinaryPath();
		if (session.terminating) throw new Error("Native static layout export was cancelled");
		const validateRenderedVideoOutput = async () => {
			await validateNativeVideoOutputFile(ffprobePath, videoOnlyPath, {
				...(metal ? { parallelDecode: true } : {}),
				signal: probe.signal,
				durationSec: options.durationSec,
				targetFrames: Math.ceil(options.durationSec * options.frameRate),
			});
			videoOutputValidated = true;
		};
		await fs.mkdir(chunkDirectory, { recursive: true });
		if (!metal) {
			const sourceInput = await prepareNativeStaticLayoutSourceInput(
				ffmpegPath,
				options,
				path.join(chunkDirectory, "source-proxy.mp4"),
				session,
			);
			if (sourceInput.elapsedMs > 0) {
				metrics.staticAssetExecMs =
					(metrics.staticAssetExecMs ?? 0) + sourceInput.elapsedMs;
			}
			if (sourceInput.inputPath !== options.inputPath) {
				console.info("[native-static-layout-export] Prepared H.264 source proxy", {
					sourceCodec: sourceInput.sourceCodec,
					proxyCodec: sourceInput.proxyCodec,
					elapsedMs: sourceInput.elapsedMs,
				});
				options = {
					...options,
					inputPath: sourceInput.inputPath,
				};
			}
		}
		const timelineMapPath = await prepareNativeStaticLayoutTimelineMap(
			options,
			path.join(chunkDirectory, "timeline-map.csv"),
		);
		if (timelineMapPath) {
			if (!(options.experimentalWindowsGpuCompositor && process.platform === "win32")) {
				throw new Error("Native timeline-map export requires the Windows GPU compositor");
			}
			options = {
				...options,
				timelineMapPath,
			};
		}
		const fullConfig: NativeStaticLayoutExportArgsConfig = {
			inputPath: options.inputPath,
			outputPath: videoOnlyPath,
			width: options.width,
			height: options.height,
			frameRate: options.frameRate,
			bitrate: options.bitrate,
			encodingMode: options.encodingMode,
			contentWidth: options.contentWidth,
			contentHeight: options.contentHeight,
			offsetX: options.offsetX,
			offsetY: options.offsetY,
			sourceCropX: options.sourceCropX,
			sourceCropY: options.sourceCropY,
			sourceCropWidth: options.sourceCropWidth,
			sourceCropHeight: options.sourceCropHeight,
			backgroundColor: options.backgroundColor,
			backgroundImagePath: options.backgroundImagePath,
			backgroundBlurPx: options.backgroundBlurPx,
			borderRadius: options.borderRadius,
			shadowIntensity: options.shadowIntensity,
			durationSec: options.durationSec,
		};
		const usePrecompositedLayout = shouldUsePrecompositedStaticLayout(options);

		if (metal) {
			validation = createMetalValidation(
				ffprobePath,
				videoOnlyPath,
				options.durationSec,
				options.frameRate,
			);
		}
		const renderGpu = metal ? renderMetalLayout : tryNativeStaticGpuExport;
		const { didRenderVideo, didMuxAudioInline } = await renderGpu({
			validation,
			ffmpegPath,
			options,
			session,
			chunkDirectory,
			videoOnlyPath,
			metrics,
			onProgress,
			validateRenderedVideoOutput,
		});

		if (!didRenderVideo && hasNativeStaticLayoutTimeline(options)) {
			throw new Error("Native timeline-map export requires a GPU compositor backend");
		}
		if (!didRenderVideo && hasNativeStaticLayoutSourceCrop(options)) {
			throw new Error("Native crop export requires a GPU compositor backend");
		}

		if (!didRenderVideo) {
			await renderNativeStaticFfmpeg({
				ffmpegPath,
				options,
				session,
				chunkDirectory,
				videoOnlyPath,
				concatListPath,
				metrics,
				fullConfig,
				chunks,
				usePrecompositedLayout,
			});
		}

		const videoOnlyStat = await fs.stat(videoOnlyPath);
		metrics.videoOnlyBytes = videoOnlyStat.size;
		if (!videoOutputValidated && !(await validation?.finish())) {
			if (session.terminating) throw new Error("Native static layout export was cancelled");
			await validateRenderedVideoOutput();
		}
		if (session.terminating) throw new Error("Native static layout export was cancelled");
		if (didMuxAudioInline) {
			outputPathToKeep = videoOnlyPath;
		} else {
			const audioMuxProgressStart = 97.25;
			const audioMuxProgressEnd = 99;
			const progressTotalFrames = Math.max(
				1,
				Math.ceil(options.durationSec * options.frameRate),
			);
			const finalized = await muxNativeVideoExportAudio(
				videoOnlyPath,
				options.audioOptions ?? {},
				(progress) => {
					const ratio = Math.max(0, Math.min(1, progress.ratio));
					const percentage =
						audioMuxProgressStart +
						(audioMuxProgressEnd - audioMuxProgressStart) * ratio;
					const progressPayload: NativeStaticLayoutExportProgress = {
						sessionId,
						stage: "finalizing",
						currentFrame: progressTotalFrames,
						totalFrames: progressTotalFrames,
						percentage,
					};
					const backend = metrics.chunks[0]?.backend;
					if (backend) {
						progressPayload.backend = backend;
					}
					onProgress?.(progressPayload);
				},
				session,
			);
			if (session.terminating) {
				await removeTemporaryExportFile(finalized.outputPath, true);
				throw new Error("Native static layout export was cancelled");
			}
			Object.assign(metrics, finalized.metrics);
			outputPathToKeep = finalized.outputPath;
		}
	} catch (error) {
		validation?.cancel();
		await removeTemporaryExportFile(videoOnlyPath);
		throw error;
	} finally {
		try {
			await fs
				.rm(chunkDirectory, { force: true, recursive: true, maxRetries: 3 })
				.catch(() => undefined);
			if (outputPathToKeep !== videoOnlyPath) {
				await removeTemporaryExportFile(videoOnlyPath, session.terminating);
			}
			if (session.terminating && outputPathToKeep) {
				await removeTemporaryExportFile(outputPathToKeep, true);
				outputPathToKeep = null;
			}
		} finally {
			if (nativeStaticLayoutExportSessions.get(sessionId) === session)
				nativeStaticLayoutExportSessions.delete(sessionId);
			signalCleanupComplete();
			detachOwner?.();
		}
	}
	if (!outputPathToKeep) throw new Error("Native static layout export was cancelled");
	return { outputPath: outputPathToKeep, metrics };
}
