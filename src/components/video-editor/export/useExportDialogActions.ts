import { type RefObject, useCallback } from "react";
import { useExportUpgradePrompt } from "@/components/billing/upgradePrompts";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { ExportFormat, ExportSettings } from "@/lib/exporter";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { createExportDiagnostics } from "@/lib/feedback/exportDiagnostics";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import type { LibraryExportIdentity } from "../dashboard/libraryExportHistory";
import { resolveExportStartSettings, resolveShareExportSettings } from "../exportStartSettings";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { getSourceVideoDimensions } from "../videoPlayback/sourceVideoDimensions";
import {
	buildAspectRatioBatchPlan,
	deriveBatchSiblingFileName,
	getBatchItemFileName,
	runAspectRatioBatch,
} from "./aspectRatioBatch";
import type { ExportRunOptions } from "./exportBranchContext";
import { getSaveDialogCanceledMessage, showCaptionSidecarWarning } from "./exportRunnerSupport";
import type { useExportSession } from "./useExportSession";
import type { useExportSettings } from "./useExportSettings";

type ExportSession = ReturnType<typeof useExportSession>;
type ExportSettingsState = ReturnType<typeof useExportSettings>;

type UseExportDialogActionsInput = {
	videoPath: string | null;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	hasCaptionsForSidecar: boolean;
	settings: ExportSettingsState;
	session: ExportSession;
	handleExport: (
		settings: ExportSettings,
		options?: ExportRunOptions,
	) => Promise<string | undefined>;
	recordSuccessfulExport: (identity?: LibraryExportIdentity) => void;
	projectName?: string;
	aspectRatio?: AspectRatio;
};

export function useExportDialogActions({
	videoPath,
	videoPlaybackRef,
	hasCaptionsForSidecar,
	settings,
	session,
	handleExport,
	recordSuccessfulExport,
	projectName,
	aspectRatio = "native",
}: UseExportDialogActionsInput) {
	const { scheduleExportUpgradePrompt, cancelExportUpgradePrompt } = useExportUpgradePrompt();
	const handleOpenExportDropdown = useCallback(() => {
		if (!videoPath) {
			toast.error(translate("notifications.noVideo", "No video loaded"));
			return;
		}
		if (session.isExporting) {
			session.setShowExportDropdown(true);
			return;
		}

		if (session.hasPendingExportSave) {
			session.setShowExportDropdown(true);
			session.setExportError(
				getSaveDialogCanceledMessage(session.pendingExportSaveRef.current),
			);
			return;
		}
		session.setShowExportDropdown(true);
		session.setExportProgress(null);
		session.setGifOptimization(null);
		session.setExportError(null);
		session.setExportedFilePath(undefined);
	}, [videoPath, session]);

	const resolveCurrentSettings = useCallback(
		(
			exportFormat: ExportFormat = settings.exportFormat,
			destination: "download" | "share" = "download",
		) => {
			const blocked = (stage: string, message: string) => {
				const diagnostics = createExportDiagnostics(
					{ format: exportFormat },
					destination,
					beginAppOperation("export.run"),
				);
				diagnostics.block(stage);
				diagnostics.complete(false);
				toast.error(message);
				return null;
			};
			const playback = videoPlaybackRef.current;
			if (!videoPath) {
				return blocked(
					"missing-media",
					translate("notifications.noVideo", "No video loaded"),
				);
			}
			if (!playback?.video) {
				return blocked(
					"preview-not-ready",
					translate("notifications.videoNotReady", "Video not ready"),
				);
			}
			const source = getSourceVideoDimensions(playback);
			if (!source || source.width <= 0 || source.height <= 0) {
				return blocked(
					"preview-metadata-not-ready",
					translate("notifications.metadataLoading", "Video metadata is still loading"),
				);
			}

			return resolveExportStartSettings({
				sourceWidth: source.width,
				sourceHeight: source.height,
				exportFormat,
				includeCaptionSidecar: hasCaptionsForSidecar && settings.includeCaptionSidecar,
				exportEncodingMode: settings.exportEncodingMode,
				exportQuality: settings.exportQuality,
				mp4FrameRate: settings.mp4FrameRate,
				exportBackendPreference: settings.exportBackendPreference,
				exportPipelineModel: settings.exportPipelineModel,
				gifFrameRate: settings.gifFrameRate,
				gifLoop: settings.gifLoop,
				gifOptimizeSize: settings.gifOptimizeSize,
				gifSizePreset: settings.gifSizePreset,
			});
		},
		[videoPath, videoPlaybackRef, hasCaptionsForSidecar, settings],
	);

	const handleStartExportFromDropdown = useCallback(() => {
		const resolvedSettings = resolveCurrentSettings();
		if (!resolvedSettings) return;
		session.setExportError(null);
		session.setExportedFilePath(undefined);
		scheduleExportUpgradePrompt();
		const plan =
			resolvedSettings.format === "mp4"
				? buildAspectRatioBatchPlan(aspectRatio, settings.extraExportAspectRatios)
				: [];
		if (plan.length < 2) {
			void handleExport(resolvedSettings, { destination: "download" });
			return;
		}
		// One file per ratio, in order. Only the first asks where to save.
		// Each run clears this marker when it starts; Cancel sets it for the running file.
		session.cancelledExportRunIdRef.current = null;
		const batchId = session.exportBatchIdRef.current + 1;
		session.exportBatchIdRef.current = batchId;
		const isCurrentBatch = () => session.exportBatchIdRef.current === batchId;
		const wasCancelled = () =>
			session.cancelledExportRunIdRef.current !== null || !isCurrentBatch();
		// Every file renders the project that was open when the export started.
		const batchProject: NonNullable<ExportRunOptions["batchProject"]> = {};
		let firstSavedPath: string | undefined;
		void runAspectRatioBatch(
			plan,
			async (item, index) => {
				session.setExportBatch({
					index,
					total: plan.length,
					aspectRatio: item.aspectRatio,
				});
				session.setExportedFilePath(undefined);
				let savedPath: string | undefined;
				await handleExport(resolvedSettings, {
					destination: "download",
					aspectRatio: item.aspectRatio,
					fileName: firstSavedPath
						? deriveBatchSiblingFileName(firstSavedPath, plan[0], item, "mp4")
						: getBatchItemFileName(projectName, "mp4", item),
					saveBesidePath: firstSavedPath,
					batchProject,
					batchFilesAfter: plan.length - index - 1,
					onSaved: (path) => {
						savedPath = path;
					},
				});
				if (wasCancelled()) return "cancelled";
				if (!savedPath) return "failed";
				firstSavedPath ??= savedPath;
				return "saved";
			},
			wasCancelled,
		)
			.then((result) => {
				if (result.stopped === null) {
					toast.success(
						translate("notifications.batchExportComplete", "Exported {{count}} files", {
							count: result.completed,
						}),
					);
				}
			})
			.finally(() => {
				if (isCurrentBatch()) session.setExportBatch(null);
			});
	}, [
		resolveCurrentSettings,
		session,
		scheduleExportUpgradePrompt,
		handleExport,
		aspectRatio,
		projectName,
		settings,
	]);

	const prepareExportForShare = useCallback(async () => {
		const resolvedSettings = resolveCurrentSettings("mp4", "share");
		if (!resolvedSettings) return undefined;
		session.setExportError(null);
		return handleExport(resolveShareExportSettings(resolvedSettings), { destination: "share" });
	}, [resolveCurrentSettings, session, handleExport]);

	const handleCancelExport = useCallback(() => {
		if (!session.isExporting) return;
		cancelExportUpgradePrompt();
		session.cancelledExportRunIdRef.current = session.exportRunIdRef.current;
		session.exportRunIdRef.current += 1;
		session.exporterRef.current?.cancel();
		session.exporterRef.current = null;
		toast.info(translate("notifications.exportCanceled", "Export canceled"));
		session.clearPendingExportSave();
		session.setExportBatch(null);
		session.setIsExporting(false);
		session.setIsOptimizingGif(false);
		session.setExportProgress(null);
		session.setExportError(null);
		session.setExportedFilePath(undefined);
	}, [session, cancelExportUpgradePrompt]);

	const handleExportDropdownClose = useCallback(() => {
		session.clearPendingExportSave();
		session.setShowExportDropdown(false);
		session.setExportProgress(null);
		session.setExportError(null);
		session.setExportedFilePath(undefined);
	}, [session]);

	const handleRetrySaveExport = useCallback(async () => {
		const pendingSave = session.pendingExportSaveRef.current;
		if (!pendingSave) return;
		const exportIdentity = { ...session.exportIdentityRef?.current };
		const { captionSidecar } = pendingSave;

		const format = pendingSave.fileName.toLowerCase().endsWith(".gif") ? "gif" : "mp4";
		const diagnostics = createExportDiagnostics(
			{ format },
			"download",
			beginAppOperation("export.save-retry"),
		);
		diagnostics.stage("retry-save-output");
		const save = async () =>
			pendingSave.tempFilePath
				? await window.electronAPI.finalizeExportedVideo({
						tempPath: pendingSave.tempFilePath,
						fileName: pendingSave.fileName,
						outputPath: null,
						captionSidecar,
					})
				: pendingSave.arrayBuffer
					? await window.electronAPI.saveExportedVideo(
							pendingSave.arrayBuffer,
							pendingSave.fileName,
							captionSidecar,
						)
					: {
							success: false,
							error: undefined,
							message: translate(
								"notifications.noPendingExport",
								"No pending export to save",
							),
						};
		const saveResult = await save().catch((error: unknown) => ({
			success: false,
			error: error instanceof Error ? error.message : String(error),
			message: error instanceof Error ? error.message : undefined,
			canceled: false,
			path: undefined,
		}));

		if (saveResult.canceled) {
			diagnostics.record("save-canceled");
			diagnostics.complete(false);
			session.setExportError(getSaveDialogCanceledMessage(pendingSave));
			toast.info(
				translate("notifications.saveCanceled", "Save canceled. You can try again."),
			);
			return;
		}
		if (saveResult.success && saveResult.path) {
			diagnostics.record("saved");
			diagnostics.complete(false);
			session.pendingExportSaveRef.current = null;
			session.setHasPendingExportSave(false);
			session.setBatchFilesSkipped(pendingSave.batchFilesSkipped ?? 0);
			session.setExportError(null);
			session.setExportedFilePath(saveResult.path);
			recordSuccessfulExport(exportIdentity);
			showCaptionSidecarWarning(saveResult);
			return;
		}

		const errorMessage =
			(format === "gif"
				? translate("notifications.saveGifFailed", "Failed to save GIF")
				: translate("notifications.saveVideoFailed", "Failed to save video")) +
			(saveResult.message ? `: ${saveResult.message}` : "");
		diagnostics.record("save-failed", { error: saveResult.error || errorMessage });
		diagnostics.complete(false);
		session.setExportError(errorMessage);
		toast.error(errorMessage);
	}, [session, recordSuccessfulExport]);

	const revealExportedFile = useCallback(async () => {
		if (!session.exportedFilePath) return;
		try {
			const result = await window.electronAPI.revealInFolder(session.exportedFilePath);
			if (!result.success) {
				toast.error(
					translate("notifications.revealFailed", "Failed to reveal item in folder."),
					{ description: result.error || result.message },
				);
			}
		} catch (error) {
			toast.error(
				translate(
					"notifications.revealError",
					"Failed to reveal item in folder: {{error}}",
					{ error: String(error) },
				),
			);
		}
	}, [session.exportedFilePath]);

	return {
		handleOpenExportDropdown,
		handleStartExportFromDropdown,
		prepareExportForShare,
		handleCancelExport,
		handleExportDropdownClose,
		handleRetrySaveExport,
		revealExportedFile,
	};
}
