import { SlidingTagList } from "@/components/ui/choice-group";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import "./EditorExportMenu.css";
import { Tag, TagGroup } from "@heroui/react";
import { motion, useReducedMotion } from "motion/react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useOptionalBilling } from "@/components/billing/BillingProvider";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RecordlyMark } from "@/components/ui/RecordlyMark";
import { toast } from "@/components/ui/toast";
import type { useI18n } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { captureProjectThumbnailCanvas } from "@/lib/projectThumbnailCanvas";
import { matchesShortcut, OPEN_EXPORT_MENU_SHORTCUT } from "@/lib/shortcuts";
import { uiSpring } from "@/lib/uiSpring";
import { CloudShareButton } from "../cloud/CloudShareButton";
import { getProjectShare, isProjectShareStale } from "../cloud/projectShareLinks";
import { ExportSettingsMenu } from "../ExportSettingsMenu";
import { getExportFileName } from "../export/exportFileName";
import { buildOpenTimeline, type TimelineEdits } from "../export/openTimeline";
import type { useExportDimensions } from "../export/useExportDimensions";
import type { useExportSession } from "../export/useExportSession";
import type { useExportSettings } from "../export/useExportSettings";
import type { useExportStatusViewModel } from "../export/useExportStatusViewModel";
import type { ShareEvent } from "../hooks/agentWorkflow";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { EditorExportCard } from "./EditorExportCard";
import { PublishLinkIcon, PublishSaveIcon } from "./PublishDestinationIcons";

type Props = {
	timelineEdits: TimelineEdits;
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
	const billing = useOptionalBilling();
	const openPricing = billing?.openPricing;
	const shareLinkLabel = uiText("ui.createShareLink");
	const saveToDeviceLabel = uiText("ui.saveToDevice", "Save to device");
	const { publishDestination: destination, setPublishDestination: setDestination } =
		props.exportSettings;
	const [shareBusy, setShareBusy] = useState(false);
	const [savingTimeline, setSavingTimeline] = useState(false);
	async function saveTimeline() {
		const sourcePath = props.projectSourcePath;
		if (!sourcePath || savingTimeline) return;
		setSavingTimeline(true);
		try {
			const { success, metadata } =
				await window.electronAPI.probeNativeVideoMetadata(sourcePath);
			if (!success || !metadata || metadata.frameRateSource === "fallback") {
				toast.error(uiText("ui.timelineProbeFailed"));
				return;
			}
			const timeline = buildOpenTimeline({
				...props.timelineEdits,
				name: props.projectTitle,
				sourcePath,
				duration: metadata.streamDuration ?? metadata.duration,
				frameRate: metadata.frameRate,
			});
			const result = await window.electronAPI.saveExportedVideo(
				new TextEncoder().encode(JSON.stringify(timeline)).buffer,
				getExportFileName(props.projectTitle, "otio"),
			);
			if (result.success) toast.success(uiText("ui.timelineSaved"));
			else if (!result.canceled) toast.error(uiText("ui.timelineSaveFailed"));
		} catch {
			toast.error(uiText("ui.timelineSaveFailed"));
		} finally {
			setSavingTimeline(false);
		}
	}
	const [hasStartedShare, setHasStartedShare] = useState(false);
	const [shareContainer, setShareContainer] = useState<HTMLDivElement | null>(null);
	const [thumbnail, setThumbnail] = useState<string>();
	const { videoPlaybackRef } = props;
	const {
		isExporting,
		exportProgress,
		exportError,
		showExportDropdown,
		setShowExportDropdown,
		exportedFilePath,
		hasPendingExportSave,
	} = props.exportSession;
	const requestSharingUpgrade = useCallback(() => {
		setShowExportDropdown(false);
		openPricing?.("share");
	}, [openPricing, setShowExportDropdown]);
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
	const handleShareBusyChange = useCallback((busy: boolean) => {
		setShareBusy(busy);
		if (busy) setHasStartedShare(true);
	}, []);
	const localExportInProgress = destination === "local" && isExporting;
	const showLocalExportCard =
		destination === "local" && (isExporting || Boolean(exportError || exportedFilePath));
	// The export cancel handler closes the dropdown; keep the share visible until cleanup settles.
	const publishMenuOpen =
		(showExportDropdown || (destination === "link" && shareBusy)) && !showLocalExportCard;
	const reducedMotion = useReducedMotion();
	const handledShareRequest = useRef(0);
	useEffect(() => {
		function handle(event: Event) {
			const detail = (event as CustomEvent<ShareEvent>).detail;
			if (!detail || detail.path !== props.projectPath) return;
			if (shareBusy) {
				detail.result = { state: "uploading" };
				return;
			}
			const link = props.accountId
				? getProjectShare(detail.path, props.accountId)
				: undefined;
			if (
				link &&
				props.projectRevision &&
				!isProjectShareStale(link, props.projectRevision)
			) {
				detail.result = { state: "shared", url: link.url };
				return;
			}
			if (detail.open && !isExporting) {
				setDestination("link");
				props.handleOpenExportDropdown();
			}
			detail.result = {
				state: props.authToken ? "awaiting_user_approval" : "sign_in_required",
			};
		}
		window.addEventListener("recordly-agent-share", handle);
		return () => window.removeEventListener("recordly-agent-share", handle);
	}, [props, shareBusy, isExporting, setDestination]);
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
	useEffect(() => {
		if (props.shareRequestNonce > handledShareRequest.current) {
			handledShareRequest.current = props.shareRequestNonce;
			if (isExporting || shareBusy) return;
			setDestination("link");
			props.handleOpenExportDropdown();
		}
	}, [
		props.shareRequestNonce,
		props.handleOpenExportDropdown,
		setDestination,
		isExporting,
		shareBusy,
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
			nativeMetalExport={
				exportSettings.metalAvailable ? exportSettings.nativeMetalExport : undefined
			}
			onNativeMetalExportChange={exportSettings.setNativeMetalExport}
			advancedExportSettings={exportSettings.advancedExportSettings}
			onAdvancedExportSettingsChange={exportSettings.setAdvancedExportSettings}
			customExportResolution={exportSettings.customExportResolution}
			onCustomExportResolutionChange={exportSettings.setCustomExportResolution}
			mp4SizeEstimate={exportSession.mp4SizeEstimate}
			exportFormat={destination === "link" ? "mp4" : exportFormat}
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
			hideAction={destination === "link"}
			linkMode={destination === "link"}
			className="rounded-none bg-transparent px-5 pt-0 shadow-none"
		/>
	);

	return (
		<>
			<Popover
				open={publishMenuOpen}
				onOpenChange={(open) => {
					if (shareBusy || localExportInProgress) return;
					if (open) handleOpenExportDropdown();
					else setShowExportDropdown(false);
				}}
				modal={true}
			>
				<PopoverTrigger asChild>
					<Button
						type="button"
						disabled={localExportInProgress || hasPendingExportSave || shareBusy}
						className="inline-flex h-9 min-w-[104px] items-center justify-center gap-2 px-4.5"
					>
						<RecordlyMark />
						<span className="text-sm font-semibold tracking-tight">
							{uiText("ui.publish")}
						</span>
					</Button>
				</PopoverTrigger>
				<PopoverContent
					aria-label={uiText("ui.publish")}
					align="end"
					sideOffset={10}
					className="publish-menu w-[360px] max-h-[inherit] overflow-hidden p-0"
					isKeyboardDismissDisabled={shareBusy}
					shouldCloseOnInteractOutside={() => !shareBusy}
				>
					<motion.div
						initial={false}
						animate={{ height: contentHeight ?? "auto" }}
						transition={reducedMotion ? { duration: 0 } : uiSpring}
						className="max-h-[inherit] overflow-hidden"
					>
						<div
							ref={contentRef}
							className="publish-menu-scroll max-h-[inherit] overflow-y-auto"
						>
							{(!isExporting || destination === "link") && (
								<div className="p-5 space-y-3">
									<h2 className="text-sm font-semibold">
										{uiText("ui.publish")}
									</h2>
									<TagGroup
										aria-label={uiText("ui.publishDestination")}
										selectionMode="single"
										disallowEmptySelection
										selectedKeys={[destination]}
										onSelectionChange={(keys) => {
											if (
												keys !== "all" &&
												keys.size > 0 &&
												!isExporting &&
												!shareBusy
											)
												setDestination(keys.has("link") ? "link" : "local");
										}}
									>
										<SlidingTagList className="flex gap-2">
											<Tag
												id="link"
												textValue={shareLinkLabel}
												isDisabled={isExporting || shareBusy}
												className="h-24 flex-1 flex-col justify-center gap-2 rounded-xl border border-foreground/10"
											>
												{({ isHovered, isDisabled }) => (
													<>
														<PublishLinkIcon
															hovered={
																isHovered &&
																!isDisabled &&
																!reducedMotion
															}
														/>
														{shareLinkLabel}
													</>
												)}
											</Tag>
											<Tag
												id="local"
												textValue={saveToDeviceLabel}
												isDisabled={isExporting || shareBusy}
												className="h-24 flex-1 flex-col justify-center gap-2 rounded-xl border border-foreground/10"
											>
												{({ isHovered, isDisabled }) => (
													<>
														<PublishSaveIcon
															hovered={
																isHovered &&
																!isDisabled &&
																!reducedMotion
															}
														/>
														{saveToDeviceLabel}
													</>
												)}
											</Tag>
										</SlidingTagList>
									</TagGroup>
								</div>
							)}
							<div>
								{destination === "link" ? (
									<div className="px-5 pb-5" ref={setShareContainer} />
								) : (
									<>
										{settingsForm}
										<details className="px-5 pb-4 text-xs text-muted-foreground">
											<summary className="cursor-pointer">
												{uiText("ui.timelineExport")}
											</summary>
											<p className="my-2">{uiText("ui.timelineScope")}</p>
											{props.timelineEdits.hasSpeedChanges ||
											props.timelineEdits.clips.some(
												(clip) => clip.speed !== 1,
											) ? (
												<p>{uiText("ui.timelineSpeed")}</p>
											) : (
												<Button
													type="button"
													disabled={
														savingTimeline || !props.projectSourcePath
													}
													onClick={saveTimeline}
												>
													{uiText("ui.saveTimeline")}
												</Button>
											)}
										</details>
									</>
								)}
							</div>
						</div>
					</motion.div>
				</PopoverContent>
			</Popover>
			{/* Keep the controller and unsaved project's link alive when Publish closes. */}
			{(hasStartedShare || (destination === "link" && publishMenuOpen)) && (
				<CloudShareButton
					inline
					projectPath={props.projectPath}
					projectSourcePath={props.projectSourcePath}
					openedSavedProject={props.openedSavedProject}
					projectRevision={props.projectRevision}
					projectTitle={props.projectTitle}
					prepareFile={props.prepareExportForShare}
					onCancelPrepare={handleCancelExport}
					preparationProgress={exportProgress?.percentage ?? 0}
					authToken={props.authToken}
					accountId={props.accountId}
					onBusyChange={handleShareBusyChange}
					onRequestSignIn={() => {
						setShowExportDropdown(false);
						props.onRequestShareSignIn();
					}}
					onRequestUpgrade={openPricing ? requestSharingUpgrade : undefined}
					inlineContainer={
						publishMenuOpen && destination === "link" ? shareContainer : null
					}
					suppressSuccessToast
				/>
			)}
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
