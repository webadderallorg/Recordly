import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { exportCloudVideo } from "@/lib/exporter/cloudVideoExporter";
import { getMp4ExportBitrate } from "@/lib/exporter/exportBitrate";
import { exportMp4WithRecovery } from "@/lib/exporter/modernExportRecovery";
import { DEFAULT_MP4_CODEC } from "@/lib/exporter/mp4Support";
import { getCloudShareBitrate } from "../cloud/shareBitrate";
import { getShareResolution } from "../cloud/shareResolution";
import { resolveMp4ExportRouting } from "../mp4ExportRouting";
import { resolveMp4ExportSettings } from "../mp4ExportSettings";
import { buildExportRenderOptions } from "./buildExportRenderOptions";
import type { ExportBranchContext, ExportBranchOutcome } from "./exportBranchContext";
import { getExportFileName } from "./exportFileName";
import {
	type PendingExportSave,
	saveExportBlob,
	streamExportBlobToTempFile,
	writeSmokeExportReport,
} from "./exportPersistence";
import { prepareExportRouteMemory } from "./exportRouteMemory";
import {
	showCaptionSidecarWarning,
	showExportErrorToast,
	showWebcamBackgroundBlurWarning,
	trackOmittedExportLayers,
} from "./exportRunnerSupport";
export async function runMp4Export(context: ExportBranchContext): Promise<ExportBranchOutcome> {
	const {
		input,
		settings,
		options,
		billingRef,
		exportWasCancelled,
		diagnostics,
		previewWidth,
		previewHeight,
		effectiveShadowIntensity,
		recordSmokeProgress,
		smokeExportStartedAt,
		discardCancelledTemp,
		smokeProgressSamples,
		recordSuccessfulExport,
	} = context;
	const {
		videoPath,
		appearance,
		timeline,
		audio,
		smokeExportConfig,
		effectiveSpeedRegions,
		effectiveZoomRegions,
		effectiveCursorTelemetry,
		effectiveShowCursor,
		ensureSupportedMp4SourceDimensions,
		captionSidecarPayload,
		experimentalNvidiaCudaExport,
		nvidiaCudaExportAvailable,
		exportSettings,
		exportSession,
	} = input;
	const { audioRegions, clipRegions } = timeline;
	const {
		exportQuality,
		exportEncodingMode,
		exportBackendPreference,
		exportPipelineModel,
		mp4FrameRate,
	} = exportSettings;
	const {
		setExportProgress,
		setExportError,
		setExportedFilePath,
		setHasPendingExportSave,
		exporterRef,
		pendingExportSaveRef,
		markExportAsSaving,
	} = exportSession;

	// MP4 Export
	const { quality, encodingMode, selectedMp4FrameRate } = resolveMp4ExportSettings({
		smokeExportConfig: {
			enabled: smokeExportConfig.enabled,
			quality: smokeExportConfig.quality,
			encodingMode: smokeExportConfig.encodingMode,
			fps: smokeExportConfig.fps,
		},
		settings,
		exportQuality,
		exportEncodingMode,
		mp4FrameRate,
	});
	const {
		pipelineModel,
		useExperimentalNativeExport,
		useExperimentalNvidiaCudaExport,
		backendPreference,
	} = resolveMp4ExportRouting({
		smokeExportConfig: {
			enabled: smokeExportConfig.enabled,
			pipelineModel: smokeExportConfig.pipelineModel,
			useNativeExport: smokeExportConfig.useNativeExport,
			backendPreference: smokeExportConfig.backendPreference,
		},
		settings,
		exportPipelineModel,
		exportBackendPreference,
		experimentalNvidiaCudaExport,
		nvidiaCudaExportAvailable,
	});
	const sharing = options?.destination === "share";
	const plan = billingRef.current;
	diagnostics.stage("validate-output-dimensions");
	const supportedSourceDimensions = await ensureSupportedMp4SourceDimensions(
		selectedMp4FrameRate,
		sharing ? "source" : quality,
		sharing
			? getShareResolution(plan?.loading ? undefined : plan?.status?.billing.plan)
			: undefined,
		sharing
			? { pipelineModel: "modern", backendPreference: "breeze" }
			: { pipelineModel, backendPreference },
	);
	if (exportWasCancelled()) return { exit: true };
	const { width: exportWidth, height: exportHeight } = supportedSourceDimensions;
	const bitrate = sharing
		? getCloudShareBitrate({
				width: exportWidth,
				height: exportHeight,
				frameRate: selectedMp4FrameRate,
			})
		: getMp4ExportBitrate({
				width: exportWidth,
				height: exportHeight,
				frameRate: selectedMp4FrameRate,
				quality,
				encodingMode,
				useModernNativeStaticLayout: useExperimentalNativeExport,
			});
	const nativeMetalExport =
		!sharing && useExperimentalNativeExport && exportSettings.nativeMetalExport === true;
	diagnostics.record("configured", {
		nativeMetalExport,
		width: exportWidth,
		height: exportHeight,
		frameRate: selectedMp4FrameRate,
		quality: sharing ? "source" : quality,
		encodingMode: sharing ? "balanced" : encodingMode,
		pipelineModel: sharing ? "modern" : pipelineModel,
		backendPreference: sharing ? "breeze" : backendPreference,
		...(sharing ? { deliveryProfile: "cloud", rateControl: "variable" } : {}),
		bitrate,
	});
	const sourceAudioTrackSettingsForExport = timeline.defaultSourceAudioTrackSettings;
	let reportedNvidiaFallback = false;
	let reportedBlurFallback = false;
	const omittedLayers = trackOmittedExportLayers(diagnostics.record);

	const exporterConfig = {
		videoUrl: videoPath,
		width: exportWidth,
		height: exportHeight,
		frameRate: selectedMp4FrameRate,
		bitrate,
		codec: DEFAULT_MP4_CODEC,
		encodingMode,
		preferredEncoderPath: supportedSourceDimensions.encoderPath,
		preferredRenderBackend: smokeExportConfig.renderBackend,
		experimentalNativeExport: useExperimentalNativeExport,
		nativeMetalExport,
		experimentalNvidiaCudaExport: useExperimentalNvidiaCudaExport,
		maxEncodeQueue: smokeExportConfig.maxEncodeQueue,
		maxDecodeQueue: smokeExportConfig.maxDecodeQueue,
		maxPendingFrames: smokeExportConfig.maxPendingFrames,
		onStage: diagnostics.stage,
		onDiagnostic: omittedLayers.onDiagnostic,
		onWebcamBackgroundBlurWarning: () => {
			// Sharing uploads the rendered file immediately, without a local review step.
			if (sharing)
				throw new Error(
					translate(
						"settings.effects.webcamBackgroundBlurUnavailable",
						"Background blur is unavailable.",
					),
				);
			if (!reportedBlurFallback) {
				reportedBlurFallback = true;
				showWebcamBackgroundBlurWarning();
			}
		},
		onBackendAttempt: diagnostics.backend,
		...buildExportRenderOptions({
			appearance,
			timeline,
			effectiveSpeedRegions,
			effectiveZoomRegions,
			effectiveCursorTelemetry,
			effectiveShowCursor,
			previewWidth,
			previewHeight,
			shadowIntensity: effectiveShadowIntensity,
			onProgress: (progress) => {
				if (exportWasCancelled()) return;
				if (progress.nvidiaCudaFailed && !reportedNvidiaFallback) {
					reportedNvidiaFallback = true;
					toast.warning(
						translate(
							"editor.exportStatus.nvidiaCudaFallback",
							"NVIDIA CUDA export failed. Recordly is trying another export path.",
						),
					);
				}
				diagnostics.progress(progress);
				recordSmokeProgress(progress);
				setExportProgress(progress);
			},
		}),
		audioRegions,
		clipRegions,
		sourceAudioFallbackPaths: audio.sourceAudioFallbackPaths,
		sourceAudioFallbackStartDelayMsByPath: audio.sourceAudioFallbackStartDelayMsByPath,
		sourceAudioTrackSettings: sourceAudioTrackSettingsForExport,
		sourceAudioTrackSettingsByClip: timeline.sourceAudioTrackSettingsByClip,
	};

	// Start where this device last needed to be, instead of rediscovering each fallback.
	const routeMemory = prepareExportRouteMemory({
		config: { ...exporterConfig, backendPreference },
		delivery: sharing ? "cloud" : "download",
		record: diagnostics.record,
		enabled: !smokeExportConfig.enabled && (sharing || pipelineModel === "modern"),
	});
	routeMemory.startBackgroundProbe();
	let exportRun: Awaited<ReturnType<typeof exportMp4WithRecovery>> | undefined;
	try {
		exportRun = await (sharing ? exportCloudVideo : exportMp4WithRecovery)({
			pipelineModel,
			initialRoute: routeMemory.initialRoute,
			config: routeMemory.config,
			isCancelled: exportWasCancelled,
			setActiveExporter: (exporter) => {
				exporterRef.current = exporter;
			},
			onAttemptStart: (route) => {
				omittedLayers.resetAttempt();
				diagnostics.beginAttempt(route);
			},
			onAttemptResult: (route, attemptResult) => {
				diagnostics.record("pipeline-attempt", {
					route,
					success: attemptResult.success,
					failureStage: attemptResult.failureStage,
				});
				diagnostics.result(attemptResult);
			},
			onRecovery: (attempt) => {
				diagnostics.record("recovery-started", {
					route: attempt.route,
					initialError: attempt.initialError,
				});
				setExportProgress((previous) => previous && { ...previous, phase: "preparing" });
			},
			discardTempFile: (tempFilePath) =>
				discardCancelledTemp({ fileName: "export.mp4", tempFilePath }),
		});
	} finally {
		routeMemory.finish(
			exportRun
				? {
						result: exportRun.result,
						recoveryRoute: exportRun.recovery?.route,
						cancelled: exportWasCancelled(),
					}
				: // An unexpected rejection proves nothing about the routes.
					{ result: { success: false }, cancelled: true },
		);
	}
	const { result, pipelineModel: actualPipelineModel, recovery } = exportRun;
	diagnostics.record("pipeline-completed", {
		pipelineModel: actualPipelineModel,
		recovery: recovery?.route,
		success: result.success,
	});
	if (exportWasCancelled()) return { exit: true };
	omittedLayers.warnIfOmitted(result);
	if (result.success && !result.blob && !result.tempFilePath) {
		diagnostics.record("exception", { error: "Exporter succeeded without an output file" });
	}
	const smokeExportElapsedMs =
		smokeExportStartedAt !== null
			? Math.round(performance.now() - smokeExportStartedAt)
			: undefined;

	if (result.success && (result.blob || result.tempFilePath)) {
		const fileName = getExportFileName(input.projectName, "mp4");
		if (options?.destination === "share") {
			diagnostics.stage("prepare-share-file");
			if (result.tempFilePath) return { exit: true, path: result.tempFilePath };
			if (result.blob) {
				const tempPath = await streamExportBlobToTempFile(result.blob, "mp4", diagnostics);
				if (tempPath) return { exit: true, path: tempPath };
			}
			throw new Error(
				translate(
					"notifications.prepareVideoFailed",
					"Could not prepare the video for sharing.",
				),
			);
		}
		const sidecarForThisExport = settings.includeCaptionSidecar
			? captionSidecarPayload
			: undefined;
		diagnostics.record("saving");
		diagnostics.stage(result.tempFilePath ? "finalize-output-file" : "write-output-file");
		markExportAsSaving();

		let saveResult: {
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
			canceled?: boolean;
			captionSidecarFailed?: boolean;
		};
		let pendingOnCancel: PendingExportSave;

		if (result.tempFilePath) {
			// Preferred path: main process already holds the finished MP4 on
			// disk, so we just ask it to move the temp file into place. This
			// avoids ever allocating a multi-GiB ArrayBuffer in the renderer.
			saveResult = await window.electronAPI.finalizeExportedVideo({
				tempPath: result.tempFilePath,
				fileName,
				outputPath: smokeExportConfig.enabled
					? smokeExportConfig.outputPath
					: (options?.agentOutputPath ?? null),
				captionSidecar: sidecarForThisExport,
			});
			if (exportWasCancelled()) {
				await discardCancelledTemp({
					fileName,
					tempFilePath: result.tempFilePath,
					captionSidecar: sidecarForThisExport,
				});
				return { exit: true };
			}
			pendingOnCancel = {
				fileName,
				tempFilePath: result.tempFilePath,
				captionSidecar: sidecarForThisExport,
			};
		} else if (result.blob) {
			// Legacy fallback: some export paths still surface a Blob, but in
			// Electron we stream it into a temp file first so save/finalize
			// never requires a giant renderer ArrayBuffer.
			const blobSave = await saveExportBlob(
				result.blob,
				fileName,
				smokeExportConfig.enabled
					? smokeExportConfig.outputPath
					: (options?.agentOutputPath ?? null),
				sidecarForThisExport,
				diagnostics,
			);
			if (exportWasCancelled()) {
				await discardCancelledTemp(blobSave.pendingSave);
				return { exit: true };
			}
			saveResult = blobSave.saveResult;
			pendingOnCancel = blobSave.pendingSave;
		} else {
			saveResult = { success: false, message: "Export produced no output" };
			pendingOnCancel = { fileName };
		}

		if (saveResult.canceled) {
			diagnostics.record("save-canceled");
			if (smokeExportConfig.enabled) {
				await writeSmokeExportReport(smokeExportConfig.outputPath, {
					success: false,
					phase: "save",
					format: "mp4",
					pipelineModel: actualPipelineModel,
					recovery,
					backendPreference,
					encodingMode,
					shadowIntensity: effectiveShadowIntensity,
					elapsedMs: smokeExportElapsedMs,
					error: "Save canceled",
					progressSamples: smokeProgressSamples,
					metrics: result.metrics,
				});
			}
			pendingExportSaveRef.current = pendingOnCancel;
			setHasPendingExportSave(true);
			setExportError(
				translate(
					"notifications.saveDialogCanceled",
					"Save dialog canceled. Click Save Again to save without re-rendering.",
				),
			);
			toast.info(
				translate(
					"notifications.saveAgain",
					"Save canceled. You can save again without re-exporting.",
				),
			);
		} else if (saveResult.success && saveResult.path) {
			diagnostics.record("saved", { captionSidecarFailed: saveResult.captionSidecarFailed });
			if (smokeExportConfig.enabled) {
				await writeSmokeExportReport(smokeExportConfig.outputPath, {
					success: true,
					phase: "saved",
					format: "mp4",
					pipelineModel: actualPipelineModel,
					recovery,
					backendPreference,
					encodingMode,
					shadowIntensity: effectiveShadowIntensity,
					elapsedMs: smokeExportElapsedMs,
					outputPath: saveResult.path,
					progressSamples: smokeProgressSamples,
					metrics: result.metrics,
				});
			}
			if (smokeExportStartedAt !== null) {
				console.log(
					`[smoke-export] Completed in ${Math.round(performance.now() - smokeExportStartedAt)}ms (${saveResult.path})`,
				);
			}
			recordSuccessfulExport();
			showCaptionSidecarWarning(saveResult);
			setExportedFilePath(saveResult.path);
			if (options?.agentOutputPath) return { exit: true, path: saveResult.path };
			if (smokeExportConfig.enabled) {
				window.close();
				return { exit: true };
			}
		} else {
			if (smokeExportConfig.enabled) {
				await writeSmokeExportReport(smokeExportConfig.outputPath, {
					success: false,
					phase: "save",
					format: "mp4",
					pipelineModel: actualPipelineModel,
					recovery,
					backendPreference,
					encodingMode,
					shadowIntensity: effectiveShadowIntensity,
					elapsedMs: smokeExportElapsedMs,
					error:
						saveResult.message ||
						translate("notifications.saveVideoFailed", "Failed to save video"),
					progressSamples: smokeProgressSamples,
					metrics: result.metrics,
				});
			}
			diagnostics.record("save-failed", {
				error:
					saveResult.error ||
					saveResult.message ||
					translate("notifications.saveVideoFailed", "Failed to save video"),
			});
			setExportError(
				saveResult.message ||
					translate("notifications.saveVideoFailed", "Failed to save video"),
			);
			// Keep the pending-save entry so the user can retry without
			// re-rendering. The temp file is still on disk (the main
			// process only moves/deletes it on success) and the
			// ArrayBuffer fallback still references its in-memory blob.
			if (pendingOnCancel.tempFilePath || pendingOnCancel.arrayBuffer) {
				pendingExportSaveRef.current = pendingOnCancel;
				setHasPendingExportSave(true);
			}
			if (smokeExportConfig.enabled) {
				window.close();
				return { exit: true };
			}
		}
	} else {
		if (smokeExportConfig.enabled) {
			await writeSmokeExportReport(smokeExportConfig.outputPath, {
				success: false,
				phase: "export",
				format: "mp4",
				pipelineModel: actualPipelineModel,
				recovery,
				backendPreference,
				encodingMode,
				shadowIntensity: effectiveShadowIntensity,
				elapsedMs: smokeExportElapsedMs,
				error:
					translate("notifications.exportFailed", "Export failed") +
					(result.error ? `: ${result.error}` : ""),
				progressSamples: smokeProgressSamples,
				metrics: result.metrics,
			});
		}
		setExportError(
			translate("notifications.exportFailed", "Export failed") +
				(result.error ? `: ${result.error}` : ""),
		);
		if (sharing) {
			showExportErrorToast(
				translate("notifications.exportFailed", "Export failed") +
					(result.error ? `: ${result.error}` : ""),
			);
		}
		if (smokeExportConfig.enabled) {
			window.close();
			return { exit: true };
		}
	}

	return { exit: false };
}
