import { type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { ExportProgress } from "@/lib/exporter";
import type { GifOptimizationSummary } from "@/lib/exporter/gifOptimization";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import { resolveExportProgressUpdate, resolveSavingExportProgress } from "../exportProgressState";
import type { PendingExportSave } from "./exportPersistence";
import type { GifSizeEstimateState } from "./useGifSizeEstimate";

export type CancelableExporter = { cancel(): void };

/** Position of the running file within a multi-ratio export. */
export type ExportBatchState = { index: number; total: number; aspectRatio: AspectRatio };

export function useExportSession() {
	const exportIdentityRef = useRef<
		import("../dashboard/libraryExportHistory").LibraryExportIdentity | null
	>(null);
	const [mp4SizeEstimate, setMp4SizeEstimate] = useState<number | null>(null);
	const [gifSizeEstimate, setGifSizeEstimate] = useState<GifSizeEstimateState | null>(null);
	const [gifOptimization, setGifOptimization] = useState<GifOptimizationSummary | null>(null);
	const [isOptimizingGif, setIsOptimizingGif] = useState(false);
	const [isExporting, setIsExporting] = useState(false);
	const [exportProgress, updateExportProgress] = useState<ExportProgress | null>(null);
	const setExportProgress = useCallback((update: SetStateAction<ExportProgress | null>) => {
		updateExportProgress((previous) =>
			resolveExportProgressUpdate(
				previous,
				typeof update === "function" ? update(previous) : update,
			),
		);
	}, []);
	const [exportError, setExportError] = useState<string | null>(null);
	const [showExportDropdown, setShowExportDropdown] = useState(false);
	const [suggestedFileName, setSuggestedFileName] = useState<string>();
	const [exportedFilePath, setExportedFilePath] = useState<string>();
	const [hasPendingExportSave, setHasPendingExportSave] = useState(false);
	const [batchFilesSkipped, setBatchFilesSkipped] = useState(0);
	const [exportBatch, setExportBatch] = useState<ExportBatchState | null>(null);
	/** Identifies the running multi-ratio export, so a finished one can't clear a newer one's state. */
	const exportBatchIdRef = useRef(0);
	const exporterRef = useRef<CancelableExporter | null>(null);
	const exportRunIdRef = useRef(0);
	const cancelledExportRunIdRef = useRef<number | null>(null);
	const pendingExportSaveRef = useRef<PendingExportSave | null>(null);
	useEffect(() => {
		window.electronAPI?.setExportInProgress?.(
			isExporting || isOptimizingGif || hasPendingExportSave,
		);
	}, [isExporting, isOptimizingGif, hasPendingExportSave]);
	useEffect(() => () => window.electronAPI?.setExportInProgress?.(false), []);

	const clearPendingExportSave = useCallback(() => {
		setBatchFilesSkipped(0);
		const pendingSave = pendingExportSaveRef.current;
		pendingExportSaveRef.current = null;
		setHasPendingExportSave(false);
		if (pendingSave?.tempFilePath && typeof window !== "undefined") {
			void window.electronAPI.discardExportedTemp?.(pendingSave.tempFilePath);
		}
	}, []);

	const markExportAsSaving = useCallback(() => {
		setExportProgress(resolveSavingExportProgress);
	}, [setExportProgress]);

	return {
		exportIdentityRef,
		mp4SizeEstimate,
		setMp4SizeEstimate,
		gifSizeEstimate,
		setGifSizeEstimate,
		gifOptimization,
		setGifOptimization,
		isOptimizingGif,
		setIsOptimizingGif,
		isExporting,
		setIsExporting,
		exportProgress,
		setExportProgress,
		exportError,
		setExportError,
		showExportDropdown,
		setShowExportDropdown,
		suggestedFileName,
		setSuggestedFileName,
		exportedFilePath,
		setExportedFilePath,
		hasPendingExportSave,
		setHasPendingExportSave,
		batchFilesSkipped,
		setBatchFilesSkipped,
		exportBatch,
		setExportBatch,
		exportBatchIdRef,
		exporterRef,
		exportRunIdRef,
		cancelledExportRunIdRef,
		pendingExportSaveRef,
		clearPendingExportSave,
		markExportAsSaving,
	};
}
