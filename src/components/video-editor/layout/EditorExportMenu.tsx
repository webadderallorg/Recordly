import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import "./EditorExportMenu.css";
import { motion, useReducedMotion } from "motion/react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RecordlyMark } from "@/components/ui/RecordlyMark";
import type { useI18n } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { captureProjectThumbnailCanvas } from "@/lib/projectThumbnailCanvas";
import { matchesShortcut, OPEN_EXPORT_MENU_SHORTCUT } from "@/lib/shortcuts";
import { ExportSettingsMenu } from "../ExportSettingsMenu";
import type { useExportDimensions } from "../export/useExportDimensions";
import type { useExportSession } from "../export/useExportSession";
import type { useExportSettings } from "../export/useExportSettings";
import type { useExportStatusViewModel } from "../export/useExportStatusViewModel";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { EditorExportCard } from "./EditorExportCard";

type Props = {
	projectRevision?: string;
	projectPath?: string | null;
	projectSourcePath?: string | null;
	openedSavedProject?: boolean;
	t: ReturnType<typeof useI18n>["t"];
	videoPlaybackRef?: RefObject<VideoPlaybackRef | null>;
	exportSettings: ReturnType<typeof useExportSettings>;
	exportSession: ReturnType<typeof useExportSession>;
	exportDimensions: ReturnType<typeof useExportDimensions>;
	exportStatus: ReturnType<typeof useExportStatusViewModel>;
	hasCaptionsForSidecar: boolean;
	nvidiaCudaExportAvailable: boolean;
	experimentalNvidiaCudaExport: boolean;
	setExperimentalNvidiaCudaExport: (enabled: boolean) => void;
	handleOpenExportDropdown: () => void;
	handleExportDropdownClose: () => void;
	handleCancelExport: () => void;
	handleRetrySaveExport: () => void;
	handleStartExportFromDropdown: () => void;
	revealExportedFile: () => void;
	onRecordNew?: () => void;
	projectTitle: string;
	prepareExportForShare: () => Promise<string | undefined>;
	onRequestShareSignIn: () => void;
	shareRequestNonce: number;
	/** Set false while the dashboard is open so Ctrl/Cmd+E cannot open the menu behind it. */
	exportShortcutEnabled?: boolean;
	authToken?: string;
	accountId?: string;
};

export function EditorExportMenu(props: Props) {
	const { t: uiText } = useUiLocale();
	const [thumbnail, setThumbnail] = useState<string>();
	const { videoPlaybackRef } = props;
	const {
		isExporting,
		exportError,
		showExportDropdown,
		setShowExportDropdown,
		exportedFilePath,
		hasPendingExportSave,
	} = props.exportSession;
	const captureThumbnail = useCallback(() => {
		const preview = videoPlaybackRef?.current;
		const app = preview?.app;
		try {
			const canvas = app?.canvas;
			if (
				app &&
				preview?.composedFrame &&
				canvas instanceof HTMLCanvasElement &&
				canvas.width &&
				canvas.height
			) {
				app.render();
				setThumbnail(captureProjectThumbnailCanvas(canvas, canvas.width, canvas.height));
				return;
			}
		} catch {
			// The export can proceed with the format icon when the preview cannot be captured.
		}
		setThumbnail(undefined);
	}, [videoPlaybackRef]);
	const localExportInProgress = isExporting;
	const showLocalExportCard = isExporting || Boolean(exportError || exportedFilePath);
	const publishMenuOpen = showExportDropdown && !showLocalExportCard;
	const reducedMotion = useReducedMotion();
	const contentRef = useRef<HTMLDivElement>(null);
	const [contentHeight, setContentHeight] = useState<number>();
	useLayoutEffect(() => {
		if (!publishMenuOpen) return;
		const content = contentRef.current;
		if (!content) return;
		// The popover scales in on entry. Its bounding rect includes that scale,
		// so measuring it would lock the wrapper to a height smaller than its content.
		const measure = () => setContentHeight(content.offsetHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(content);
		return () => observer.disconnect();
	}, [publishMenuOpen]);
	const { isMac } = useShortcuts();
	const { exportShortcutEnabled = true, handleOpenExportDropdown: openExportDropdown } = props;
	useEffect(() => {
		if (!exportShortcutEnabled || isExporting) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.repeat) return;
			if (!matchesShortcut(event, OPEN_EXPORT_MENU_SHORTCUT, isMac, "primary")) return;
			const target = event.target as HTMLElement | null;
			if (
				target instanceof HTMLInputElement ||
				target instanceof HTMLTextAreaElement ||
				target instanceof HTMLSelectElement ||
				target?.isContentEditable
			)
				return;
			// A modal dialog owns the keyboard; the export popover itself may toggle closed.
			if (target?.closest?.('[role="dialog"]') && !contentRef.current?.contains(target))
				return;
			event.preventDefault();
			// Like Escape and outside clicks, the shortcut must not close the menu during an upload.
			if (shareBusy) return;
			if (showExportDropdown) setShowExportDropdown(false);
			else openExportDropdown();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [
		exportShortcutEnabled,
		isExporting,
		isMac,
		shareBusy,
		showExportDropdown,
		setShowExportDropdown,
		openExportDropdown,
	]);
	const {
		t,
		exportSettings,
		exportSession,
		exportDimensions,
		exportStatus,
		hasCaptionsForSidecar,
		nvidiaCudaExportAvailable,
		experimentalNvidiaCudaExport,
		setExperimentalNvidiaCudaExport,
		handleOpenExportDropdown,
		handleExportDropdownClose,
		handleCancelExport,
		handleRetrySaveExport,
		handleStartExportFromDropdown,
		revealExportedFile,
	} = props;
	const {
		exportQuality,
		setExportQuality,
		exportEncodingMode,
		setExportEncodingMode,
		exportPipelineModel,
		mp4FrameRate,
		setMp4FrameRate,
		exportFormat,
		setExportFormat,
		gifFrameRate,
		setGifFrameRate,
		gifOptimizeSize,
		setGifOptimizeSize,
		gifLoop,
		setGifLoop,
		gifSizePreset,
		setGifSizePreset,
		includeCaptionSidecar,
		setIncludeCaptionSidecar,
	} = exportSettings;
	const { mp4OutputDimensions } = exportDimensions;

	const settingsForm = (
		<ExportSettingsMenu
			advancedExportSettings={exportSettings.advancedExportSettings}
			onAdvancedExportSettingsChange={exportSettings.setAdvancedExportSettings}
			customExportResolution={exportSettings.customExportResolution}
			onCustomExportResolutionChange={exportSettings.setCustomExportResolution}
			mp4SizeEstimate={exportSession.mp4SizeEstimate}
			exportFormat={exportFormat}
			onExportFormatChange={setExportFormat}
			exportEncodingMode={exportEncodingMode}
			onExportEncodingModeChange={setExportEncodingMode}
			mp4FrameRate={mp4FrameRate}
			onMp4FrameRateChange={setMp4FrameRate}
			exportPipelineModel={exportPipelineModel}
			experimentalNvidiaCudaExport={experimentalNvidiaCudaExport && nvidiaCudaExportAvailable}
			onExperimentalNvidiaCudaExportChange={setExperimentalNvidiaCudaExport}
			nvidiaCudaExportAvailable={nvidiaCudaExportAvailable}
			exportQuality={exportQuality}
			onExportQualityChange={setExportQuality}
			gifFrameRate={gifFrameRate}
			onGifFrameRateChange={setGifFrameRate}
			gifSizeEstimate={exportSession.gifSizeEstimate}
			gifOptimizeSize={gifOptimizeSize}
			onGifOptimizeSizeChange={setGifOptimizeSize}
			gifLoop={gifLoop}
			onGifLoopChange={setGifLoop}
			gifSizePreset={gifSizePreset}
			onGifSizePresetChange={setGifSizePreset}
			showCaptionSidecarOption={hasCaptionsForSidecar && exportFormat === "mp4"}
			includeCaptionSidecar={includeCaptionSidecar}
			onIncludeCaptionSidecarChange={setIncludeCaptionSidecar}
			mp4OutputDimensions={mp4OutputDimensions}
			onExport={() => {
				captureThumbnail();
				handleStartExportFromDropdown();
			}}
			hideHeading
			className="rounded-none bg-transparent px-5 pt-0 shadow-none"
		/>
	);

	return (
		<>
			<Popover
				open={publishMenuOpen}
				onOpenChange={(open) => {
					if (localExportInProgress) return;
					if (open) handleOpenExportDropdown();
					else setShowExportDropdown(false);
				}}
				modal={true}
			>
				<PopoverTrigger asChild>
					<Button
						type="button"
						disabled={localExportInProgress || hasPendingExportSave}
						className="inline-flex h-9 min-w-[104px] items-center justify-center gap-2 px-4.5"
					>
						<RecordlyMark />
						<span className="text-sm font-semibold tracking-tight">
							{uiText("ui.saveToDevice")}
						</span>
					</Button>
				</PopoverTrigger>
				<PopoverContent
					aria-label={uiText("ui.saveToDevice")}
					align="end"
					sideOffset={10}
					className="publish-menu w-[360px] max-h-[inherit] overflow-hidden p-0"
				>
					<motion.div
						initial={false}
						animate={{ height: contentHeight ?? "auto" }}
						transition={{ duration: reducedMotion ? 0 : 0.22, ease: "easeInOut" }}
						className="max-h-[inherit] overflow-hidden"
					>
						<div
							ref={contentRef}
							className="publish-menu-scroll max-h-[inherit] overflow-y-auto"
						>
							<div>{settingsForm}</div>
						</div>
					</motion.div>
				</PopoverContent>
			</Popover>
			{showLocalExportCard && (
				<EditorExportCard
					t={t}
					session={exportSession}
					status={exportStatus}
					format={exportFormat}
					projectTitle={props.projectTitle}
					thumbnail={thumbnail}
					onCancel={handleCancelExport}
					onDismiss={handleExportDropdownClose}
					onRetrySave={handleRetrySaveExport}
					onRevealFile={revealExportedFile}
					onRecordNew={props.onRecordNew}
				/>
			)}
		</>
	);
}
