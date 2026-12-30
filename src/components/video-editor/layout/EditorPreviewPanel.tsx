import {
	type Dispatch,
	type RefObject,
	type SetStateAction,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useBilling } from "@/components/billing/BillingProvider";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Crop,
	FilmStrip,
	FolderOpen,
	Gauge,
	Keyboard,
	MagicWand,
	MagnifyingGlassPlus,
	MusicNotes,
	Pause,
	Play,
	Plus,
	Scissors,
	SkipBack,
	SkipForward,
	TextT,
	Trash,
} from "@/components/ui/icons";
import { Skeleton } from "@/components/ui/skeleton";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import type { useI18n } from "@/contexts/I18nContext";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { bindingsEqual, CLEAR_ALL_ZOOMS_SHORTCUT, formatBinding } from "@/lib/shortcuts";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import { AutoMask } from "../annotations/AutoMask";
import { buildShortcutBlocks } from "../annotations/shortcuts";
import type { useVideoEditorAudio } from "../audio/useVideoEditorAudio";
import type { CaptionEditTarget } from "../captionEditing";
import { loadEditorPreferences } from "../editorPreferences";
import type { useAnnotationRegionCommands } from "../hooks/useAnnotationRegionCommands";
import { useAutomaticPreviewProxy } from "../hooks/useAutomaticPreviewProxy";
import type { useEditorPlaybackControls } from "../hooks/useEditorPlaybackControls";
import { type ProxySourceId, useEditorPreviewProxy } from "../hooks/useEditorPreviewProxy";
import { usePlaybackResolution } from "../hooks/usePlaybackResolution";
import { useProxySourceDetails } from "../hooks/useProxySourceDetails";
import type { useTimelineProjection } from "../hooks/useTimelineProjection";
import type { useZoomRegionCommands } from "../hooks/useZoomRegionCommands";
import type { IdleClipEditMode } from "../idleClipEdit";
import { formatPlaybackTime } from "../playbackTime";
import { fromFileUrl } from "../projectMediaPaths";
import { UnsplashWallpaperCredit } from "../settings/UnsplashWallpaperCredit";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import type { TimelineEditorHandle } from "../timeline/TimelineEditor";
import type { ClipRegion } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";
import type { VideoPlaybackProps } from "../videoPlayback/playbackTypes";
import { getSourceVideoDimensions } from "../videoPlayback/sourceVideoDimensions";
import { AnnotationToolbar } from "./AnnotationToolbar";
import { AspectRatioPicker } from "./AspectRatioPicker";
import { EditorVideoPreview } from "./EditorVideoPreview";
import { InlineCropEditor } from "./InlineCropEditor";
import { PreviewProxyControl } from "./PreviewProxyControl";
import { TimelineZoomSlider } from "./TimelineZoomSlider";

// Temporarily hide the toolbar while retaining the annotation tools.
const SHOW_ANNOTATION_TOOLBAR = false;

function TimestampDigits({ value }: { value: string }) {
	return Array.from(value, (character, index) => (
		<span
			key={value.length - index}
			aria-hidden="true"
			className={/[0-9]/.test(character) ? "inline-block w-[0.65em] text-center" : undefined}
		>
			{character}
		</span>
	));
}

type Props = {
	t: ReturnType<typeof useI18n>["t"];
	videoPath: string | null;
	videoSourcePath: string | null;
	previewVersion: number;
	aspectRatio: AspectRatio;
	setAspectRatio: Dispatch<SetStateAction<AspectRatio>>;
	previewAspectRatioValue: number;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	timelineRef: RefObject<TimelineEditorHandle | null>;
	timelineZoomPosition: number | null;
	currentTime: number;
	isPlaying: boolean;
	isExporting: boolean;
	previewVolume: number;
	appearance: ReturnType<typeof useAppearanceState>;
	timeline: ReturnType<typeof useTimelineState>;
	audio: ReturnType<typeof useVideoEditorAudio>;
	projection: ReturnType<typeof useTimelineProjection>;
	playback: ReturnType<typeof useEditorPlaybackControls>;
	zoomCommands: ReturnType<typeof useZoomRegionCommands>;
	shortcutMarkers: import("@/shared/recordingShortcuts").ShortcutMarker[];
	annotationCommands: ReturnType<typeof useAnnotationRegionCommands>;
	effectiveCursorTelemetry: ReturnType<typeof useTimelineState>["cursorTelemetry"];
	effectiveShowCursor: boolean;
	handleOpenCropEditor: () => void;
	isCropping: boolean;
	onCancelCrop: () => void;
	onDoneCrop: () => void;
	handleSaveAutoCaptionEdit: (target: CaptionEditTarget, text: string) => void;
	handleSelectAnnotation: (id: string | null) => void;
	setDuration: Dispatch<SetStateAction<number>>;
	isPreviewReady: boolean;
	setIsPreviewReady: Dispatch<SetStateAction<boolean>>;
	setCurrentTime: Dispatch<SetStateAction<number>>;
	setIsPlaying: Dispatch<SetStateAction<boolean>>;
	setError: VideoPlaybackProps["onError"];
	addMenuTriggerRef: RefObject<HTMLButtonElement | null>;
	onOpenClips: () => void;
	onImportVideoFile: () => void;
	canImportVideoFile: boolean;
	onIdleClipEdit?: (mode: IdleClipEditMode) => void;
};

export function EditorPreviewPanel(props: Props) {
	const { t: uiText } = useUiLocale();
	const { shortcuts, isMac } = useShortcuts();
	const billing = useBilling();
	const {
		t,
		videoPath,
		videoSourcePath,
		previewVersion,
		aspectRatio,
		setAspectRatio,
		previewAspectRatioValue,
		videoPlaybackRef,
		timelineRef,
		timelineZoomPosition,
		currentTime,
		isPlaying,
		previewVolume,
		appearance,
		timeline,
		audio,
		projection,
		playback,
		zoomCommands,
		annotationCommands,
		effectiveCursorTelemetry,
		effectiveShowCursor,
		handleOpenCropEditor,
		isCropping,
		onCancelCrop,
		onDoneCrop,
		handleSaveAutoCaptionEdit,
		handleSelectAnnotation,
		setDuration,
		isPreviewReady,
		setIsPreviewReady,
		setCurrentTime,
		setIsPlaying,
		setError,
	} = props;
	const screenPath = videoSourcePath ? fromFileUrl(videoSourcePath) : null;
	const webcamPath =
		appearance.webcam.enabled && appearance.webcam.sourcePath
			? fromFileUrl(appearance.webcam.sourcePath)
			: null;
	const proxy = useEditorPreviewProxy(screenPath, webcamPath);
	const playbackScale = usePlaybackResolution(
		videoPlaybackRef,
		isPlaying && !isCropping,
		proxy.screen?.url ?? videoPath,
	);
	const [proxyMenuOpen, setProxyMenuOpen] = useState(false);
	const screenDuration = proxy.original?.duration ?? videoPlaybackRef.current?.video?.duration;
	const screenDurationMs =
		screenDuration && Number.isFinite(screenDuration) ? screenDuration * 1000 : undefined;
	const sourceDetails = useProxySourceDetails(
		proxyMenuOpen,
		screenPath,
		webcamPath,
		screenDurationMs,
	);
	const sourceDimensions = getSourceVideoDimensions(videoPlaybackRef.current);
	function screenSwitch() {
		videoPlaybackRef.current?.pause();
		setIsPlaying(false);
		setIsPreviewReady(false);
	}
	const playbackForProxy = {
		transport: videoPlaybackRef,
		getScreenInfo: () => {
			if (proxy.original) return proxy.original;
			const video = videoPlaybackRef.current?.video;
			if (
				!video?.videoWidth ||
				!video.videoHeight ||
				!Number.isFinite(video.duration) ||
				video.duration <= 0
			)
				return undefined;
			return { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
		},
		onScreenSwitch: screenSwitch,
	};
	const sources = (["screen", "webcam"] as const).flatMap((id) => {
		if (!(id === "screen" ? screenPath : webcamPath)) return [];
		const details = sourceDetails[id];
		const dimensions = id === "screen" ? sourceDimensions : details;
		return [
			{
				id,
				label:
					id === "screen"
						? t("editor.playback.proxy.mainSource", "Main video")
						: t("settings.sections.webcam", "Webcam"),
				dimensions:
					dimensions?.width && dimensions.height
						? `${dimensions.width} × ${dimensions.height}`
						: undefined,
				thumbnailUrl: details?.image,
				filmstripPath: (id === "screen" ? screenPath : webcamPath) ?? undefined,
				durationMs: id === "screen" ? screenDurationMs : undefined,
				selected: proxy.selected[id],
				ready: proxy.isReady(id),
				failed: proxy.isFailed(id),
			},
		];
	});
	const onSource = (id: string, action: (source: ProxySourceId) => void) => {
		if (id === "screen" || id === "webcam") action(id);
	};
	function handleProxyChange() {
		if (proxy.progress !== null) proxy.cancel();
		else if (proxy.ready) proxy.toggle(screenSwitch);
		else void proxy.prepare(playbackForProxy);
	}
	const onPlaybackError: VideoPlaybackProps["onError"] = (error, failure) => {
		if (proxy.screen) {
			setIsPlaying(false);
			setIsPreviewReady(false);
			proxy.fallback("screen", proxy.screen.url);
		} else {
			setError(error, failure);
		}
	};
	const { wallpaper } = appearance;
	const selectedUnsplash = useMemo(
		() =>
			loadEditorPreferences().unsplashWallpapers.find(
				(photo) => photo.imageUrl === wallpaper,
			),
		[wallpaper],
	);
	const wallpaperCredit = isCropping ? undefined : selectedUnsplash;
	const cropButton = useRef<HTMLButtonElement>(null);
	const cropWasOpen = useRef(false);
	const importFromClipsLabel = t("ui.importFromClips");
	const importFromDeviceLabel = t("ui.importFromDevice");
	const annotationLabel = t("timeline.annotation.label");
	const shortcutLabel = t("timeline.addShortcut", "Add shortcut");
	const importLabel = t("timeline.importShortcuts", "Add recorded shortcuts");
	const shortcutBlocks = useMemo(
		() =>
			buildShortcutBlocks(
				props.shortcutMarkers,
				timeline.clipRegions,
				Math.round(projection.timelineDuration * 1000),
				timeline.annotationRegions,
			),
		[
			props.shortcutMarkers,
			timeline.clipRegions,
			projection.timelineDuration,
			timeline.annotationRegions,
		],
	);
	const audioLabel = t("timeline.audio.label");
	const idlePartsLabel = t("timeline.idle.menu");
	const speedUpIdleLabel = t("timeline.idle.speedUp");
	const cutIdleLabel = t("timeline.idle.cut");
	useEffect(() => {
		if (cropWasOpen.current && !isCropping) cropButton.current?.focus();
		cropWasOpen.current = isCropping;
	}, [isCropping]);
	const clearZoomsLabel = t("settings.zoom.clearAllZooms");
	const clearZoomsTitle = Object.values(shortcuts).some((binding) =>
		bindingsEqual(binding, CLEAR_ALL_ZOOMS_SHORTCUT),
	)
		? clearZoomsLabel
		: `${clearZoomsLabel} (${formatBinding(CLEAR_ALL_ZOOMS_SHORTCUT, isMac)})`;
	const splitClipLabel = `${uiText("editing.splitClip", "Split Clip")} (${formatBinding(shortcuts.splitClip, isMac)})`;
	const [scan, setScan] = useState<{
		video: HTMLVideoElement;
		clips: ClipRegion[];
		path: string;
		crop: typeof appearance.cropRegion;
	}>();
	const redactLabel = uiText("editing.redact", "Redact");
	const canRedact =
		import.meta.env.DEV ||
		billing.status?.billing.plan === "pro" ||
		billing.desktopLicense?.result?.state === "active";
	const showRedactDialog =
		scan &&
		scan.video === videoPlaybackRef.current?.video &&
		scan.path === screenPath &&
		scan.clips === timeline.clipRegions &&
		scan.crop === appearance.cropRegion &&
		!isPlaying &&
		!isCropping;
	useEffect(() => {
		if (scan && !showRedactDialog) setScan(undefined);
	}, [scan, showRedactDialog]);
	useAutomaticPreviewProxy({
		proxy,
		playback: playbackForProxy,
		screenPath,
		webcamPath,
		idle: isPreviewReady && !isPlaying && !isCropping && !showRedactDialog && !proxyMenuOpen,
		exporting: props.isExporting,
		currentTime,
	});
	const currentTimestamp = formatPlaybackTime(projection.timelinePlayheadTime);
	const durationTimestamp = formatPlaybackTime(projection.timelineDuration);
	// Reserve label and digit space without changing the inherited UI typography.
	const timestampWidth = `calc(${Math.max(6, durationTimestamp.length)} * 0.65em)`;

	return (
		<>
			{showRedactDialog && (
				<AutoMask
					video={scan.video}
					durationMs={Math.round((screenDuration ?? scan.video.duration) * 1000)}
					path={scan.path}
					clips={scan.clips}
					crop={scan.crop}
					scanAccess={
						canRedact
							? "allowed"
							: billing.loading || billing.desktopLicense?.loading
								? "checking"
								: "upgrade"
					}
					onUpgrade={() => {
						setScan(undefined);
						billing.openPricing("redact");
					}}
					onClose={() => setScan(undefined)}
					onAdd={(boxes) =>
						annotationCommands.addPrivacyMasks(
							boxes,
							scan.crop,
							timeline.annotationRegions.reduce(
								(next, region) => Math.max(next, (region.trackIndex ?? 0) + 1),
								0,
							),
						)
					}
				/>
			)}
			<div className="editor-preview-panel col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col">
				<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
					<div
						className={
							isCropping
								? "hidden"
								: "sliding-highlight-group relative flex h-10 shrink-0 items-center justify-center gap-3"
						}
					>
						<SlidingHighlight />
						<AspectRatioPicker
							value={aspectRatio}
							onChange={setAspectRatio}
							sourceWidth={sourceDimensions?.width}
							sourceHeight={sourceDimensions?.height}
						/>
						<div className="h-4 w-px bg-foreground/20" />
						<Button
							ref={cropButton}
							variant="ghost"
							size="sm"
							onClick={() => {
								setIsPlaying(false);
								handleOpenCropEditor();
							}}
							disabled={!videoPath || !isPreviewReady}
							className="h-7 gap-1.5 px-2 text-xs"
						>
							<Crop className="h-3.5 w-3.5" />
							<span className="font-medium">
								{t("settings.sections.crop", "Crop")}
							</span>
						</Button>
						{import.meta.env.DEV && proxy.available && (
							<PreviewProxyControl
								ready={proxy.ready}
								active={proxy.active}
								progress={proxy.progress}
								failed={proxy.failed}
								disabled={!isPreviewReady && proxy.progress === null}
								onClick={handleProxyChange}
								onUseOriginal={() => proxy.toggle(screenSwitch)}
								profile={proxy.profile}
								sources={sources}
								onOpenChange={setProxyMenuOpen}
								onProfileChange={(profile) =>
									proxy.setProfile(profile, screenSwitch)
								}
								onSelectSource={(id, enabled) =>
									onSource(id, (source) =>
										proxy.setSource(source, enabled, screenSwitch),
									)
								}
								onSelectAll={(enabled) => proxy.setAll(enabled, screenSwitch)}
								onRegenerate={(id) =>
									onSource(
										id,
										(source) => void proxy.prepare(playbackForProxy, source),
									)
								}
							/>
						)}
						{wallpaperCredit && <UnsplashWallpaperCredit photo={wallpaperCredit} />}
					</div>
					<div
						className="flex min-h-0 w-full flex-1 items-stretch gap-3 px-4 py-3"
						style={{ flex: "1 1 auto", margin: 0 }}
					>
						{SHOW_ANNOTATION_TOOLBAR && (
							<AnnotationToolbar
								disabled={!videoPath || !isPreviewReady || isCropping}
								onAdd={(type) => {
									videoPlaybackRef.current?.pause();
									setIsPlaying(false);
									const nextTrack = timeline.annotationRegions.reduce(
										(next, region) =>
											Math.max(next, (region.trackIndex ?? 0) + 1),
										0,
									);
									timelineRef.current?.addAnnotation(
										nextTrack,
										type,
										videoPlaybackRef.current?.getAnnotationPlacement?.() ??
											undefined,
									);
								}}
							/>
						)}
						<div
							className="editor-preview-stage relative flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center"
							style={{ containerType: "size" }}
							onPointerDownCapture={(event) => {
								if (
									event.button === 0 &&
									!isCropping &&
									timeline.selectedAnnotationId &&
									event.target instanceof Element &&
									!event.target.closest("[data-annotation-id]")
								) {
									handleSelectAnnotation(null);
								}
							}}
						>
							{isCropping && (
								<InlineCropEditor
									videoElement={videoPlaybackRef.current?.video ?? null}
									originalVideoDimensions={proxy.screen?.original}
									cropRegion={appearance.cropRegion}
									onCropChange={appearance.setCropRegion}
									onCancel={onCancelCrop}
									onDone={onDoneCrop}
								/>
							)}
							<div
								className="editor-preview-frame relative"
								inert={isCropping}
								style={{
									width: `min(100cqw, calc(100cqh * ${previewAspectRatioValue}))`,
									height: `min(100cqh, calc(100cqw / ${previewAspectRatioValue}))`,
									aspectRatio: previewAspectRatioValue,
									maxWidth: "100%",
									margin: "0 auto",
									boxSizing: "border-box",
									opacity: isCropping ? 0 : 1,
									transition: "none",
								}}
							>
								{videoPath && !isPreviewReady && (
									<Skeleton
										aria-label={uiText("ui.loadingPreview")}
										className="pointer-events-none absolute inset-0 z-20 h-full w-full rounded-none"
									/>
								)}
								<EditorVideoPreview
									videoPath={videoPath}
									proxy={
										proxy.active
											? {
													videoUrl: proxy.screen?.url,
													webcamUrl: proxy.webcam?.url,
													original: proxy.screen?.original,
												}
											: undefined
									}
									onWebcamProxyError={(url) => proxy.fallback("webcam", url)}
									previewVersion={previewVersion}
									aspectRatio={aspectRatio}
									playbackRef={videoPlaybackRef}
									currentTime={currentTime}
									isPlaying={isPlaying && !isCropping}
									previewVolume={previewVolume}
									previewResolutionScale={playbackScale}
									suspendRendering={isCropping}
									appearance={appearance}
									timeline={timeline}
									audio={audio}
									effectiveZoomRegions={projection.effectiveZoomRegions}
									effectiveCursorTelemetry={effectiveCursorTelemetry}
									effectiveShowCursor={effectiveShowCursor}
									setDuration={setDuration}
									setIsPreviewReady={setIsPreviewReady}
									setCurrentTime={setCurrentTime}
									setIsPlaying={setIsPlaying}
									setError={onPlaybackError}
									handlers={{
										onSelectZoom: zoomCommands.handleSelectZoom,
										onZoomFocusChange: zoomCommands.handleZoomFocusChange,
										onEditAutoCaption: handleSaveAutoCaptionEdit,
										onSelectAnnotation: handleSelectAnnotation,
										onAnnotationContentChange:
											annotationCommands.handleAnnotationContentChange,
										onAnnotationDelete:
											annotationCommands.handleAnnotationDelete,
										onAnnotationPositionChange:
											annotationCommands.handleAnnotationPositionChange,
										onAnnotationBoundsChange:
											annotationCommands.handleAnnotationBoundsChange,
										onAnnotationSizeChange:
											annotationCommands.handleAnnotationSizeChange,
									}}
								/>
							</div>
						</div>
					</div>
				</div>
			</div>

			<div className="editor-playback relative col-span-full row-start-2 grid min-h-14 grid-cols-[1fr_auto_1fr] items-center gap-3 px-4">
				<div className="editor-playback-tools sliding-highlight-group z-10 flex min-w-0 items-center gap-2">
					<SlidingHighlight />
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								ref={props.addMenuTriggerRef}
								variant="ghost"
								size="sm"
								className="editor-playback-add-layer h-9 gap-2 px-3"
								aria-label={t("editor.toolbar.addLayer")}
								title={t("editor.toolbar.addLayer")}
							>
								<Plus className="h-3.5 w-3.5" />
								<span className="editor-playback-add-label font-medium">
									{t("editor.toolbar.addLayer")}
								</span>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							<DropdownMenuItem
								onClick={props.onOpenClips}
								textValue={importFromClipsLabel}
							>
								<FilmStrip
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								{importFromClipsLabel}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={props.onImportVideoFile}
								disabled={!props.canImportVideoFile}
								textValue={importFromDeviceLabel}
							>
								<FolderOpen
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								{importFromDeviceLabel}
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								textValue={annotationLabel}
								onClick={() => {
									const nextTrack =
										timeline.annotationRegions.length > 0
											? Math.max(
													...timeline.annotationRegions.map(
														(region) => region.trackIndex ?? 0,
													),
												) + 1
											: 0;
									timelineRef.current?.addAnnotation(nextTrack);
								}}
							>
								<TextT
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								{annotationLabel}
							</DropdownMenuItem>
							<DropdownMenuItem
								textValue={shortcutLabel}
								onClick={() => timelineRef.current?.addAnnotation(0, "shortcut")}
							>
								<Keyboard
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								{shortcutLabel}
							</DropdownMenuItem>
							{shortcutBlocks.length > 0 && (
								<DropdownMenuItem
									textValue={importLabel}
									onClick={() => annotationCommands.addShortcuts(shortcutBlocks)}
								>
									<Keyboard
										className="size-4 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
									{importLabel} ({shortcutBlocks.length})
								</DropdownMenuItem>
							)}
							<DropdownMenuItem
								textValue={audioLabel}
								onClick={() => {
									const nextTrack =
										timeline.audioRegions.length > 0
											? Math.max(
													...timeline.audioRegions.map(
														(region) => region.trackIndex ?? 0,
													),
												) + 1
											: 0;
									timelineRef.current?.addAudio(nextTrack);
								}}
							>
								<MusicNotes
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								{audioLabel}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					<Button
						onClick={() => timelineRef.current?.addZoom()}
						variant="ghost"
						size="icon"
						className="h-9 w-9"
						title={t("timeline.zoom.addZoom")}
					>
						<MagnifyingGlassPlus className="h-4 w-4" />
					</Button>
					<Button
						onClick={() => timelineRef.current?.splitClip()}
						variant="ghost"
						size="icon"
						className="h-9 w-9"
						title={splitClipLabel}
					>
						<Scissors className="h-4 w-4" />
					</Button>
					<Button
						onClick={() => timelineRef.current?.suggestZooms()}
						variant="ghost"
						size="icon"
						className="h-9 w-9"
						aria-label={t("timeline.zoom.suggestZooms")}
						title={t("timeline.zoom.suggestZooms")}
					>
						<MagicWand className="h-4 w-4" />
					</Button>
					{isMac && typeof window.electronAPI?.scanMaskRegions === "function" && (
						<Button
							variant="ghost"
							size="sm"
							className="editor-playback-redact h-9 shrink-0 whitespace-nowrap px-3 aria-expanded:bg-default/50"
							aria-haspopup="dialog"
							aria-expanded={Boolean(showRedactDialog)}
							disabled={
								!isPreviewReady || !screenPath || !timeline.clipRegions.length
							}
							onClick={() => {
								const player = videoPlaybackRef.current;
								const video = player?.video;
								if (!video || !screenPath) return;
								player.pause();
								setIsPlaying(false);
								setScan({
									video,
									clips: timeline.clipRegions,
									path: screenPath,
									crop: appearance.cropRegion,
								});
							}}
						>
							{redactLabel}
						</Button>
					)}
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon"
								className="h-9 w-9"
								disabled={!props.onIdleClipEdit}
								aria-busy={!props.onIdleClipEdit}
								aria-label={idlePartsLabel}
								title={idlePartsLabel}
							>
								<Gauge className="h-4 w-4" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							<DropdownMenuItem
								disabled={!props.onIdleClipEdit}
								onClick={() => props.onIdleClipEdit?.("speed")}
								textValue={speedUpIdleLabel}
							>
								{speedUpIdleLabel}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={!props.onIdleClipEdit}
								onClick={() => props.onIdleClipEdit?.("cut")}
								textValue={cutIdleLabel}
							>
								{cutIdleLabel}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>

				<div className="editor-playback-center z-10 flex items-center justify-center">
					<div className="sliding-highlight-group pointer-events-auto flex items-center gap-1.5">
						<SlidingHighlight items=":scope > button" />
						<span
							role="timer"
							aria-label={currentTimestamp}
							className="mr-1 shrink-0 whitespace-nowrap text-right text-xs font-medium tabular-nums text-foreground"
							style={{ width: timestampWidth }}
						>
							<TimestampDigits value={currentTimestamp} />
						</span>
						<Button
							variant="ghost"
							size="icon"
							className="h-9 w-9"
							title={`${t("editor.playback.skipBack")} (Home)`}
							aria-label={t("editor.playback.skipBack")}
							aria-keyshortcuts="Home"
							onClick={(event) => {
								if (event.shiftKey) playback.handleSeek(0);
								else playback.handlePreviewSkip("backward");
							}}
							onKeyDown={(event) => {
								if (event.key !== "Home") return;
								event.preventDefault();
								playback.handleSeek(0);
							}}
						>
							<SkipBack className="size-4" weight="fill" />
						</Button>
						<Button
							variant="ghost"
							size="icon"
							data-playback-toggle
							className="h-9 w-9"
							onClick={playback.togglePlayPause}
							title={
								isPlaying ? t("editor.playback.pause") : t("editor.playback.play")
							}
						>
							{isPlaying ? (
								<Pause className="size-[18px]" weight="fill" />
							) : (
								<Play className="size-[18px] translate-x-px" weight="fill" />
							)}
						</Button>
						<Button
							variant="ghost"
							size="icon"
							className="h-9 w-9"
							title={t("editor.playback.skipForward")}
							onClick={() => playback.handlePreviewSkip("forward")}
						>
							<SkipForward className="size-4" weight="fill" />
						</Button>
						<span
							role="timer"
							aria-label={durationTimestamp}
							className="ml-1 shrink-0 whitespace-nowrap text-xs font-medium tabular-nums text-foreground/70"
							style={{ width: timestampWidth }}
						>
							<TimestampDigits value={durationTimestamp} />
						</span>
					</div>
				</div>

				<div className="editor-playback-volume sliding-highlight-group z-10 ml-auto flex items-center gap-1">
					<SlidingHighlight items="button.button--ghost" />
					<TimelineZoomSlider
						zoomPosition={timelineZoomPosition}
						onChange={(position) =>
							timelineRef.current?.setTimelineZoomPosition(position)
						}
					/>
					<Button
						onClick={() => timelineRef.current?.clearAllZooms()}
						disabled={timeline.zoomRegions.length === 0}
						variant="ghost"
						size="icon"
						className="h-9 w-9"
						aria-label={clearZoomsLabel}
						title={clearZoomsTitle}
					>
						<Trash className="h-4 w-4" aria-hidden="true" />
					</Button>
				</div>
			</div>
		</>
	);
}
