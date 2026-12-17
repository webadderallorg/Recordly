import type { useI18n } from "@/contexts/I18nContext";
import { resolveExportStatusModel } from "../exportStatusModel";
import { getBatchProgressPercent } from "./aspectRatioBatch";
import { type ExportLoadingMessage, getExportLoadingMessages } from "./exportLoadingMessages";
import type { useExportSession } from "./useExportSession";
import type { useExportSettings } from "./useExportSettings";

type Input = {
	t: ReturnType<typeof useI18n>["t"];
	session: ReturnType<typeof useExportSession>;
	settings: ReturnType<typeof useExportSettings>;
	durationSeconds: number | null;
};

export function useExportStatusViewModel({ t, session, settings, durationSeconds }: Input) {
	const status = resolveExportStatusModel({
		isExporting: session.isExporting,
		exportProgress: session.exportProgress,
		exportFormat: settings.exportFormat,
		exportPipelineModel: settings.exportPipelineModel,
	});
	const exportRenderSpeedLabel = status.renderSpeedFps
		? t("editor.exportStatus.renderSpeed", "Render speed {{fps}} FPS", {
				fps: status.renderSpeedFps,
			})
		: null;
	let exportPhaseLabel = t("editor.exportStatus.exporting", "Exporting");
	let exportHeadlines: readonly ExportLoadingMessage[] | undefined;
	if (session.isOptimizingGif) {
		exportPhaseLabel = t("editor.exportStatus.optimizingGif", "Optimizing GIF…");
	} else if (status.isExportSaving) {
		exportPhaseLabel =
			settings.exportFormat === "gif"
				? t("editor.exportStatus.savingGif", "Saving GIF…")
				: t("editor.exportStatus.savingVideo", "Saving video…");
	} else if (status.isExportFinalizing) {
		exportPhaseLabel = status.isGifFinalizing
			? t("editor.exportStatus.encodingGif", "Finishing GIF…")
			: t("editor.exportStatus.finishingVideo", "Finishing video…");
	} else {
		exportHeadlines = getExportLoadingMessages(durationSeconds);
	}
	const batch = session.exportBatch;
	const exportBatchLabel = batch
		? t("editor.exportStatus.batchProgress", "File {{current}} of {{total}} · {{ratio}}", {
				current: batch.index + 1,
				total: batch.total,
				ratio:
					batch.aspectRatio === "native" ? t("editing.auto", "Auto") : batch.aspectRatio,
			})
		: null;
	return {
		...status,
		exportDisplayProgress: batch
			? getBatchProgressPercent(batch.index, batch.total, status.exportDisplayProgress)
			: status.exportDisplayProgress,
		exportBatchLabel,
		exportRenderSpeedLabel,
		exportPhaseLabel,
		exportHeadlines,
	};
}
