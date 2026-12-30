import type { Span } from "dnd-timeline";
import {
	forwardRef,
	type KeyboardEvent,
	type MouseEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { SpeakerHigh, Trash } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
	isContextMenuKey,
	isMenuTextTarget,
	useContextDropdown,
} from "@/components/ui/use-context-dropdown";
import type {
	SourceAudioTrackMeta,
	SourceAudioTrackSettings,
} from "@/components/video-editor/audio/audioTypes";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import {
	COPY_SELECTED_SHORTCUT,
	REDO_SHORTCUT,
	UNDO_SHORTCUT,
	WINDOWS_LINUX_REDO_SHORTCUT,
} from "@/lib/shortcuts";
import { selectClipRange } from "../clipMerge";
import { planClipSplit } from "../clipSplit";
import { planClipTrimToPlayhead } from "../clipTrim";
import { TimelineLoadingSkeleton } from "../layout/TimelineLoadingSkeleton";
import { SliderControl } from "../SliderControl";
import type {
	AnnotationRegion,
	AudioRegion,
	CaptionCue,
	ClipRegion,
	CursorTelemetryPoint,
	SpeedRegion,
	TrimRegion,
	ZoomFocus,
	ZoomRegion,
} from "../types";
import { getClipSourceStartMs } from "../types";
import KeyframeMarkers from "./components/markers/KeyframeMarkers";
import MistakeCutMarkers from "./components/markers/MistakeCutMarkers";
import TimelineCanvas from "./components/viewport/TimelineCanvas";
import TimelineWrapper from "./components/wrapper/TimelineWrapper";
import { calculateTimelineScale } from "./core/time";
import type { ClipSequenceSpan } from "./core/timelineTypes";
import type { ZoomPresentationOptions } from "./core/zoomPresentation";
import { useTimelineEditorRuntime } from "./hooks/useTimelineEditorRuntime";
import { useTimelineRange } from "./hooks/useTimelineRange";
import { useTimelineSourceAudioTracks } from "./hooks/useTimelineSourceAudioTracks";
import {
	TimelineContextMenu,
	type TimelineMenuAction,
	type TimelineMenuHistory,
} from "./TimelineContextMenu";

export interface TimelineEditorProps {
	history?: TimelineMenuHistory;
	zoomPresentationOptions?: ZoomPresentationOptions;
	videoDuration: number;
	sourceDuration?: number;
	currentTime: number;
	playheadTime?: number;
	onSeek?: (time: number) => void;
	onHoverSeek?: (time: number | null) => void;
	cursorTelemetry?: CursorTelemetryPoint[];
	zoomRegions: ZoomRegion[];
	onZoomAdded: (span: Span) => void;
	onZoomSuggested?: (span: Span, focus: ZoomFocus) => void;
	onZoomSpanChange: (id: string, span: Span) => void;
	onZoomDelete: (target: string | readonly string[]) => void;
	onDuplicateSelectedRegion?: () => void;
	onCopySelectedRegion?: () => boolean;
	onPasteCopiedRegion?: () => boolean;
	onClearZooms?: () => void;
	selectedZoomId: string | null;
	onSelectZoom: (id: string | null) => void;
	trimRegions?: TrimRegion[];
	onTrimSpanChange?: (id: string, span: Span) => void;
	clipRegions?: ClipRegion[];
	onClipSplit?: (splitMs: number) => void;
	onClipMerge?: (ids: string[]) => void;
	canMergeClips?: (ids: string[]) => boolean;
	onClipSpanChange?: (id: string, span: ClipSequenceSpan) => void;
	onClipDelete?: (id: string) => void;
	selectedClipId?: string | null;
	onSelectClip?: (id: string | null) => void;
	annotationRegions?: AnnotationRegion[];
	onAnnotationAdded?: (
		span: Span,
		trackIndex?: number,
		type?: AnnotationRegion["type"],
		placement?: Pick<AnnotationRegion, "position" | "size">,
	) => void;
	onAnnotationSpanChange?: (id: string, span: Span, trackIndex?: number) => void;
	onAnnotationDelete?: (id: string) => void;
	selectedAnnotationId?: string | null;
	onSelectAnnotation?: (id: string | null) => void;
	speedRegions?: SpeedRegion[];
	onSpeedSpanChange?: (id: string, span: Span) => void;
	audioRegions?: AudioRegion[];
	onAudioAdded?: (span: Span, audioPath: string, trackIndex?: number) => void;
	onAudioSpanChange?: (id: string, span: Span, trackIndex?: number) => void;
	onAudioDelete?: (id: string) => void;
	selectedAudioId?: string | null;
	onSelectAudio?: (id: string | null) => void;
	captionRegions?: CaptionCue[];
	onCaptionSpanChange?: (id: string, span: Span) => void;
	onCaptionDelete?: (id: string) => void;
	onCaptionAdded?: (span: Span) => void;
	captionsEnabled?: boolean;
	captionQuickAddEnabled?: boolean;
	selectedCaptionId?: string | null;
	onSelectCaption?: (id: string | null) => void;
	videoPath?: string | null;
	videoSourcePath?: string | null;
	cursorTelemetrySourcePath?: string | null;
	showSourceAudioTrack?: boolean;
	onTrackCountChange?: (count: number) => void;
	onTimelineZoomPositionChange?: (position: number | null) => void;
	sourceAudioResourceVersion?: number;
	onSourceAudioAvailabilityChange?: (available: boolean) => void;
	sourceAudioTrackSettings?: SourceAudioTrackSettings;
	getSourceAudioTrackSettingsForClip?: (clipId: string | null) => SourceAudioTrackSettings;
	onSelectedClipSourceAudioTrackVolumeChange?: (trackId: string, volume: number) => void;
	onSourceAudioTracksMetaChange?: (tracks: SourceAudioTrackMeta) => void;
	/** Timeline spans suggested for removal by mistake markers. */
	mistakeCutSpans?: { startMs: number; endMs: number }[];
	mistakeCutCount?: number;
	/** False when cutting would remove all the footage, so the cut is refused. */
	mistakeCutAvailable?: boolean;
	onCutMistakes?: () => void;
}

export interface TimelineEditorHandle {
	addZoom: () => void;
	suggestZooms: () => void;
	clearAllZooms: () => void;
	splitClip: () => void;
	trimStart: () => void;
	trimEnd: () => void;
	setTimelineZoomPosition: (position: number) => void;
	addAnnotation: (
		trackIndex?: number,
		type?: AnnotationRegion["type"],
		placement?: Pick<AnnotationRegion, "position" | "size">,
	) => void;
	addAudio: (trackIndex?: number) => Promise<void>;
	keyframes: { id: string; time: number }[];
}

const TimelineEditor = forwardRef<TimelineEditorHandle, TimelineEditorProps>(
	function TimelineEditor(
		{
			history,
			videoDuration,
			sourceDuration = videoDuration,
			currentTime,
			playheadTime,
			onSeek,
			onHoverSeek,
			cursorTelemetry = [],
			zoomRegions,
			zoomPresentationOptions,
			onZoomAdded,
			onZoomSuggested,
			onZoomSpanChange,
			onZoomDelete,
			onDuplicateSelectedRegion,
			onCopySelectedRegion,
			onPasteCopiedRegion,
			onClearZooms,
			selectedZoomId,
			onSelectZoom,
			trimRegions = [],
			onTrimSpanChange,
			clipRegions = [],
			onClipMerge,
			canMergeClips,
			onClipSplit,
			onClipSpanChange,
			onClipDelete,
			selectedClipId,
			onSelectClip,
			annotationRegions = [],
			onAnnotationAdded,
			onAnnotationSpanChange,
			onAnnotationDelete,
			selectedAnnotationId,
			onSelectAnnotation,
			speedRegions = [],
			onSpeedSpanChange,
			audioRegions = [],
			onAudioAdded,
			onAudioSpanChange,
			onAudioDelete,
			selectedAudioId,
			onSelectAudio,
			captionRegions = [],
			onCaptionSpanChange,
			onCaptionDelete,
			onCaptionAdded,
			captionsEnabled = false,
			captionQuickAddEnabled = true,
			selectedCaptionId,
			onSelectCaption,
			videoPath,
			videoSourcePath,
			cursorTelemetrySourcePath,
			showSourceAudioTrack = false,
			onTrackCountChange,
			onTimelineZoomPositionChange,
			sourceAudioResourceVersion = 0,
			onSourceAudioAvailabilityChange,
			sourceAudioTrackSettings = {},
			getSourceAudioTrackSettingsForClip,
			onSelectedClipSourceAudioTrackVolumeChange,
			onSourceAudioTracksMetaChange,
			mistakeCutSpans = [],
			mistakeCutCount = 0,
			mistakeCutAvailable = true,
			onCutMistakes,
		},
		ref,
	) {
		const te = useScopedT("editing");
		const { t } = useI18n();
		const totalMs = useMemo(
			() => Math.max(0, Math.round(videoDuration * 1000)),
			[videoDuration],
		);
		const currentTimeMs = useMemo(
			() => Math.round((playheadTime ?? currentTime) * 1000),
			[currentTime, playheadTime],
		);
		const clipResizeEndById = useMemo(
			() =>
				Object.fromEntries(
					clipRegions.map((clip) => [
						clip.id,
						Math.max(
							clip.endMs,
							Math.floor(
								clip.startMs +
									(Math.min(sourceDuration * 1000, clip.sourceMaxMs ?? Infinity) -
										getClipSourceStartMs(clip)) /
										(Number.isFinite(clip.speed) && clip.speed > 0
											? clip.speed
											: 1),
							),
						),
					]),
				),
			[clipRegions, sourceDuration],
		);
		const timelineScale = useMemo(() => calculateTimelineScale(videoDuration), [videoDuration]);
		const safeMinDurationMs = useMemo(
			() =>
				totalMs > 0
					? Math.min(timelineScale.minItemDurationMs, totalMs)
					: timelineScale.minItemDurationMs,
			[timelineScale.minItemDurationMs, totalMs],
		);

		const timelineContainerRef = useRef<HTMLDivElement>(null);
		const isTimelineFocusedRef = useRef(false);
		const { setRange, clampedRange, handleTimelineWheel, setZoomPosition } = useTimelineRange({
			totalMs,
			minimumSpanMs: timelineScale.minVisibleRangeMs,
			sourceKey: videoSourcePath ?? videoPath,
			timelineContainerRef,
			onZoomPositionChange: onTimelineZoomPositionChange,
		});

		const [liveSpanPreviewById, setLiveSpanPreviewById] = useState<Record<string, Span>>({});
		const [isDragging, setIsDragging] = useState(false);
		const liveZoomPreview = useMemo(() => {
			const previewSpans: Record<string, Span> = { ...liveSpanPreviewById };
			const hiddenZoomIds = new Set<string>();

			for (const [previewId, previewSpan] of Object.entries(liveSpanPreviewById)) {
				const oldClip = clipRegions.find((clip) => clip.id === previewId);
				if (!oldClip) continue;

				const newStart = Math.round(previewSpan.start);
				const newEnd = Math.round(previewSpan.end);
				const removedSegments = [
					...(newStart > oldClip.startMs
						? [{ startMs: oldClip.startMs, endMs: newStart }]
						: []),
					...(newEnd < oldClip.endMs ? [{ startMs: newEnd, endMs: oldClip.endMs }] : []),
				];

				const startDelta = newStart - oldClip.startMs;
				const endDelta = newEnd - oldClip.endMs;
				const isMove = Math.abs(startDelta - endDelta) < 1 && Math.abs(startDelta) > 0;

				if (isMove) {
					const delta = startDelta;
					for (const zoom of zoomRegions) {
						const overlaps =
							zoom.startMs < oldClip.endMs && zoom.endMs > oldClip.startMs;
						if (!overlaps) continue;
						previewSpans[zoom.id] = {
							start: zoom.startMs + delta,
							end: zoom.endMs + delta,
						};
					}
				}

				if (removedSegments.length > 0) {
					for (const zoom of zoomRegions) {
						const removed = removedSegments.some(
							(segment) =>
								zoom.startMs < segment.endMs && zoom.endMs > segment.startMs,
						);
						if (removed) hiddenZoomIds.add(zoom.id);
					}
				}
			}

			return { previewSpans, hiddenZoomIds };
		}, [clipRegions, liveSpanPreviewById, zoomRegions]);
		const { shortcuts: keyShortcuts, isMac } = useShortcuts();
		const { sourceAudioTracks, sourceAudioLoading, micSidecarLoading, systemSidecarLoading } =
			useTimelineSourceAudioTracks({
				videoPath,
				sourceAudioResourceVersion,
				onSourceAudioTracksMetaChange,
				onSourceAudioAvailabilityChange,
			});

		const isLoading = useMemo(() => {
			// If we are still actively trying to load audio peaks (main or sidecars)
			if (videoPath && (sourceAudioLoading || micSidecarLoading || systemSidecarLoading))
				return true;

			// Robust telemetry loading detection:
			// If a source path is set but telemetry hasn't arrived (or failed/retried) for it yet.
			if (videoSourcePath && cursorTelemetrySourcePath !== videoSourcePath) return true;

			return false;
		}, [
			videoPath,
			videoSourcePath,
			cursorTelemetrySourcePath,
			sourceAudioLoading,
			micSidecarLoading,
			systemSidecarLoading,
		]);
		const autoZoomSourceReady = Boolean(
			videoPath &&
				Number.isFinite(videoDuration) &&
				videoDuration > 0 &&
				(!videoSourcePath || cursorTelemetrySourcePath === videoSourcePath),
		);
		// The imperative toolbar action shares this runtime: never suggest regions
		// from telemetry that belongs to a previous source while the new one loads.
		const autoZoomTelemetry = useMemo(
			() => (autoZoomSourceReady ? cursorTelemetry : []),
			[autoZoomSourceReady, cursorTelemetry],
		);

		const {
			keyframes,
			selectedKeyframeId,
			setSelectedKeyframeId,
			selectAllBlocksActive,
			setSelectAllBlocksActive,
			selectedZoomIds,
			setSelectedZoomIds,
			selectZoomIds,
			deleteSelectedZoom,
			deleteSelectedClip,
			deleteSelectedAnnotation,
			deleteSelectedAudio,
			deleteSelectedCaption,
			handleKeyframeMove,
			clearSelectedBlocks,
			handleSelectZoom,
			handleSelectClip,
			handleSelectAnnotation,
			handleSelectAudio,
			handleSelectCaption,
			hasOverlap,
			timelineItems,
			allRegionSpans,
			getResolvedDropRowId,
			handleItemSpanChange,
			canPlaceZoomAtMs,
			addZoomAtMs,
			onApplyAutoZooms,
			handleAddZoom,
			handleAddAnnotation,
			handleSplitClip,
			handleTrimStart,
			handleTrimEnd,
			canPlaceCaptionAtMs,
			addCaptionAtMs,
			resolveCaptionSpanAtMs,
		} = useTimelineEditorRuntime({
			ref,
			videoDuration,
			totalMs,
			currentTimeMs,
			safeMinDurationMs,
			onDuplicateSelectedRegion,
			onCopySelectedRegion,
			onPasteCopiedRegion,
			cursorTelemetry: autoZoomTelemetry,
			zoomPresentationOptions,
			zoomRegions,
			onZoomAdded,
			onZoomSuggested,
			onZoomSpanChange,
			onZoomDelete,
			onClearZooms,
			selectedZoomId,
			onSelectZoom,
			trimRegions,
			onTrimSpanChange,
			clipRegions,
			onClipSplit,
			onSeek,
			onClipSpanChange,
			onClipDelete,
			selectedClipId,
			onSelectClip,
			annotationRegions,
			onAnnotationAdded,
			onAnnotationSpanChange,
			onAnnotationDelete,
			selectedAnnotationId,
			onSelectAnnotation,
			speedRegions,
			onSpeedSpanChange,
			audioRegions,
			onAudioAdded,
			onAudioSpanChange,
			onAudioDelete,
			selectedAudioId,
			onSelectAudio,
			captionCues: captionRegions,
			onCaptionSpanChange,
			onCaptionDelete,
			onCaptionAdded,
			selectedCaptionId,
			onSelectCaption,
			isMac,
			keyShortcuts,
			isTimelineFocusedRef,
			setTimelineZoomPosition: setZoomPosition,
		});
		const [clipSelection, setClipSelection] = useState<{
			anchorId: string;
			primaryId: string;
			ids: string[];
			clips: ClipRegion[];
		} | null>(null);
		const selectedClipIds = useMemo(
			() =>
				clipSelection?.primaryId === selectedClipId && clipSelection?.clips === clipRegions
					? clipSelection.ids
					: selectedClipId
						? [selectedClipId]
						: [],
			[clipSelection, selectedClipId, clipRegions],
		);
		useEffect(() => {
			if (
				clipSelection &&
				(selectedClipId !== clipSelection.primaryId || clipRegions !== clipSelection.clips)
			) {
				setClipSelection(null);
			}
		}, [selectedClipId, clipRegions, clipSelection]);
		const selectClip = (id: string | null, extend = false) => {
			const anchorId =
				extend && selectedClipId
					? selectedClipIds.length > 1
						? clipSelection!.anchorId
						: selectedClipId
					: id;
			setClipSelection(
				id && anchorId
					? {
							anchorId,
							primaryId: id,
							clips: clipRegions,
							ids: extend ? selectClipRange(clipRegions, anchorId, id) : [id],
						}
					: null,
			);
			handleSelectClip(id);
		};

		const mistakeSourceKey = videoSourcePath ?? videoPath ?? null;
		const [ignoredMistakesFor, setIgnoredMistakesFor] = useState<string | null>(null);
		const showMistakeCuts =
			mistakeCutCount > 0 &&
			Boolean(onCutMistakes) &&
			ignoredMistakesFor !== mistakeSourceKey;

		const zoomIds = new Set(zoomRegions.map((region) => region.id));
		const pickedZoomCount = selectAllBlocksActive
			? zoomRegions.length
			: selectedZoomIds.filter((id) => zoomIds.has(id)).length;

		const contextMenu = useContextDropdown();
		const [menuItemId, setMenuItemId] = useState<string | null>(null);
		const openTimelineMenu = (
			event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>,
		) => {
			if (event.defaultPrevented || isDragging || isMenuTextTarget(event.target)) return;
			const target = event.target;
			if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
			const element = target.closest<HTMLElement>("[data-timeline-item-id]");
			const item = timelineItems.find(({ id }) => id === element?.dataset.timelineItemId);
			switch (item?.variant) {
				case "clip":
					if (!selectedClipIds.includes(item.id)) selectClip(item.id);
					break;
				case "zoom":
					if (!selectAllBlocksActive && !selectedZoomIds.includes(item.id)) {
						handleSelectZoom(item.id);
					}
					break;
				case "annotation":
					handleSelectAnnotation(item.id);
					break;
				case "audio":
					handleSelectAudio(item.id);
					break;
				case "caption":
					handleSelectCaption(item.id);
					break;
			}
			setMenuItemId(item?.id ?? null);
			contextMenu.openAt(event, element ?? event.currentTarget);
		};

		const menuItem = timelineItems.find(({ id }) => id === menuItemId);
		const menuActions: TimelineMenuAction[] = [];
		if (contextMenu.dropdownProps.isOpen) {
			if (!menuItem || menuItem.variant === "clip") {
				const appliesToClip = (id: string | undefined) =>
					Boolean(id && (!menuItem || menuItem.id === id));
				const split = planClipSplit({
					clipRegions,
					splitMs: currentTimeMs,
					createId: () => "",
				});
				menuActions.push(
					{
						id: "split",
						label: te("splitClip"),
						run: handleSplitClip,
						shortcuts: [keyShortcuts.splitClip],
						disabled: !onClipSplit || !appliesToClip(split?.targetId),
					},
					{
						id: "trim-start",
						label: t("shortcuts.actions.trimStart", "Trim Start to Playhead"),
						run: handleTrimStart,
						shortcuts: [keyShortcuts.trimStart],
						disabled:
							!onClipSpanChange ||
							!appliesToClip(
								planClipTrimToPlayhead(
									clipRegions,
									currentTimeMs,
									"start",
									safeMinDurationMs,
								)?.clip.id,
							),
					},
					{
						id: "trim-end",
						label: t("shortcuts.actions.trimEnd", "Trim End to Playhead"),
						run: handleTrimEnd,
						shortcuts: [keyShortcuts.trimEnd],
						disabled:
							!onClipSpanChange ||
							!appliesToClip(
								planClipTrimToPlayhead(
									clipRegions,
									currentTimeMs,
									"end",
									safeMinDurationMs,
								)?.clip.id,
							),
					},
				);
				if (menuItem && selectedClipIds.length > 1 && onClipMerge) {
					menuActions.push({
						id: "merge",
						label: te("mergeClips", "Merge clips"),
						run: () => onClipMerge(selectedClipIds),
						disabled: !canMergeClips?.(selectedClipIds),
					});
				}
			}
			if (!menuItem) {
				menuActions.push(
					{
						id: "add-zoom",
						label: t("shortcuts.actions.addZoom", "Add Zoom"),
						run: handleAddZoom,
						shortcuts: [keyShortcuts.addZoom],
						disabled: !canPlaceZoomAtMs(currentTimeMs),
					},
					{
						id: "add-annotation",
						label: t("shortcuts.actions.addAnnotation", "Add Annotation"),
						run: () => handleAddAnnotation(),
						shortcuts: [keyShortcuts.addAnnotation],
						disabled: !onAnnotationAdded,
					},
					{
						id: "add-shortcut",
						label: t("timeline.addShortcut", "Add shortcut"),
						run: () => handleAddAnnotation(0, "shortcut"),
						disabled: !onAnnotationAdded,
					},
					{
						id: "fit-timeline",
						label: t("timeline.zoom.fit", "Fit Timeline"),
						run: () => setZoomPosition(0),
					},
				);
			} else {
				const canCopy =
					(menuItem.variant === "zoom" && pickedZoomCount <= 1) ||
					menuItem.variant === "audio" ||
					menuItem.variant === "annotation";
				if (canCopy && onCopySelectedRegion) {
					menuActions.push({
						id: "copy",
						label: t("shortcuts.actions.copySelected", "Copy Selected"),
						run: onCopySelectedRegion,
						shortcuts: [COPY_SELECTED_SHORTCUT],
					});
				}
				if (canCopy && onDuplicateSelectedRegion) {
					menuActions.push({
						id: "duplicate",
						label: t("shortcuts.actions.duplicateSelected", "Duplicate Selected"),
						run: onDuplicateSelectedRegion,
						shortcuts: [keyShortcuts.duplicateSelected],
					});
				}
				const deleteAction = {
					clip:
						selectedClipIds.length <= 1 && onClipDelete
							? deleteSelectedClip
							: undefined,
					zoom: deleteSelectedZoom,
					annotation: onAnnotationDelete ? deleteSelectedAnnotation : undefined,
					audio: onAudioDelete ? deleteSelectedAudio : undefined,
					caption: onCaptionDelete ? deleteSelectedCaption : undefined,
					trim: undefined,
					speed: undefined,
				}[menuItem.variant];
				if (deleteAction) {
					menuActions.push({
						id: "delete",
						label: t("shortcuts.actions.deleteSelected", "Delete Selected"),
						run: deleteAction,
						shortcuts: [keyShortcuts.deleteSelected],
						danger: true,
					});
				}
			}
		}
		const historyActions: TimelineMenuAction[] = history
			? [
					{
						id: "undo",
						label: t("common.actions.undo", "Undo"),
						run: history.handleUndo,
						shortcuts: [UNDO_SHORTCUT],
						disabled: !history.canUndo,
					},
					{
						id: "redo",
						label: t("common.actions.redo", "Redo"),
						run: history.handleRedo,
						shortcuts: isMac
							? [REDO_SHORTCUT]
							: [REDO_SHORTCUT, WINDOWS_LINUX_REDO_SHORTCUT],
						disabled: !history.canRedo,
					},
				]
			: [];

		if (!videoDuration || videoDuration === 0) {
			return <TimelineLoadingSkeleton />;
		}

		const showSourceVolume =
			selectedClipIds.length === 1 &&
			sourceAudioTracks.length > 0 &&
			clipRegions.some((clip) => clip.id === selectedClipId && clip.showSourceAudio);
		const sourceVolumeLabel = t("settings.audio.sourceTracksTitle");
		return (
			<div className="relative flex-1 min-h-0 flex flex-col bg-transparent overflow-hidden">
				{showSourceVolume && onSelectedClipSourceAudioTrackVolumeChange && (
					<div
						data-source-track-controls
						className="ml-3 flex h-9 w-fit shrink-0 items-center"
					>
						<Popover>
							<PopoverTrigger asChild>
								<Button
									variant="ghost"
									size="sm"
									isIconOnly
									title={sourceVolumeLabel}
								>
									<SpeakerHigh aria-hidden="true" />
								</Button>
							</PopoverTrigger>
							<PopoverContent
								side="top"
								align="start"
								className="w-56"
								aria-label={sourceVolumeLabel}
							>
								{sourceAudioTracks.map(({ id, label }) => (
									<SliderControl
										key={id}
										label={label}
										min={0}
										max={100}
										step={1}
										value={Math.round(
											(sourceAudioTrackSettings[id]?.volume ?? 1) * 100,
										)}
										onChange={(value) =>
											onSelectedClipSourceAudioTrackVolumeChange(
												id,
												value / 100,
											)
										}
										formatValue={(value) => `${value}%`}
									/>
								))}
							</PopoverContent>
						</Popover>
					</div>
				)}
				{pickedZoomCount === 0 && selectedClipIds.length > 1 && onClipMerge && (
					<div className="absolute right-3 top-1 z-30 flex items-center gap-2 rounded-lg bg-editor-surface/95 px-2 py-1 text-xs text-muted-foreground">
						<span>
							{te("selectedClips", "{{count}} clips selected", {
								count: selectedClipIds.length,
							})}
						</span>
						<span
							title={
								canMergeClips?.(selectedClipIds)
									? te("mergeSelectedClips", "Merge selected clips")
									: te(
											"mergeClipsUnavailable",
											"Merge requires continuous footage with matching speed and audio settings.",
										)
							}
						>
							<Button
								size="sm"
								variant="secondary"
								disabled={!canMergeClips?.(selectedClipIds)}
								onClick={() => onClipMerge(selectedClipIds)}
							>
								{te("mergeClips", "Merge clips")}
							</Button>
						</span>
					</div>
				)}
				{showMistakeCuts && pickedZoomCount === 0 && selectedClipIds.length <= 1 && (
					<div
						data-testid="mistake-cut-bar"
						className="absolute end-3 top-1 z-30 flex items-center gap-2 rounded-lg bg-editor-surface/95 px-2 py-1 text-xs text-muted-foreground"
					>
						<span className="text-foreground/80">
							{mistakeCutAvailable
								? t("timeline.mistakeCuts.found", "Suggested cuts: {{count}}", {
										count: mistakeCutCount,
									})
								: t(
										"timeline.mistakeCuts.unavailable",
										"Can't cut: it would remove all the footage.",
									)}
						</span>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 rounded-full px-3 text-xs"
							onClick={() => setIgnoredMistakesFor(mistakeSourceKey)}
						>
							{t("timeline.mistakeCuts.ignore", "Ignore")}
						</Button>
						<Button
							variant="destructive-soft"
							size="sm"
							className="h-7 gap-1.5 rounded-full px-3 text-xs"
							title={t(
								"timeline.mistakeCuts.cutDescription",
								"Remove the few seconds before each mistake you marked while recording.",
							)}
							disabled={!mistakeCutAvailable}
							onClick={onCutMistakes}
						>
							<Trash className="h-3 w-3" aria-hidden="true" />
							{t("timeline.mistakeCuts.cut", "Cut mistakes")}
						</Button>
					</div>
				)}
				{pickedZoomCount > 0 && (
					<div
						data-testid="zoom-selection-bar"
						className="absolute end-3 top-1 z-30 flex items-center gap-2 rounded-lg bg-editor-surface/95 px-2 py-1 text-xs text-muted-foreground"
					>
						<span className="text-foreground/80">
							{pickedZoomCount === 1
								? t("timeline.zoom.selectedOne")
								: t("timeline.zoom.selectedCount", "{{count}} zooms selected", {
										count: pickedZoomCount,
									})}
						</span>
						<Button
							variant="destructive-soft"
							size="sm"
							className="h-7 gap-1.5 rounded-full px-3 text-xs"
							onClick={deleteSelectedZoom}
						>
							<Trash className="h-3 w-3" aria-hidden="true" />
							{t("common.actions.delete")}
						</Button>
					</div>
				)}
				<div
					ref={timelineContainerRef}
					data-testid="timeline-scroll"
					style={{ outline: "none", boxShadow: "none" }}
					className="timeline-scroll flex-1 min-h-0 overflow-x-hidden overflow-y-auto bg-transparent relative px-(--timeline-inline-padding) [--timeline-inline-padding:calc(var(--spacing)*3)]"
					tabIndex={0}
					onFocus={() => {
						isTimelineFocusedRef.current = true;
					}}
					onBlur={() => {
						isTimelineFocusedRef.current = false;
					}}
					onPointerDownCapture={() => {
						timelineContainerRef.current?.focus({ preventScroll: true });
						isTimelineFocusedRef.current = true;
					}}
					onClick={() => {
						setSelectedKeyframeId(null);
						setSelectAllBlocksActive(false);
						setSelectedZoomIds([]);
					}}
					onWheel={handleTimelineWheel}
					onContextMenu={openTimelineMenu}
					onKeyDown={(event) => {
						if (isContextMenuKey(event)) openTimelineMenu(event);
					}}
				>
					<TimelineWrapper
						zoomPresentationOptions={zoomPresentationOptions}
						range={clampedRange}
						videoDuration={videoDuration}
						clipResizeEndById={clipResizeEndById}
						hasOverlap={hasOverlap}
						onRangeChange={setRange}
						minItemDurationMs={timelineScale.minItemDurationMs}
						minVisibleRangeMs={timelineScale.minVisibleRangeMs}
						onItemSpanChange={handleItemSpanChange}
						resolveTargetRowId={getResolvedDropRowId}
						allRegionSpans={allRegionSpans}
						onDraggingChange={setIsDragging}
						onLiveSpanPreviewChange={(id, span) => {
							setLiveSpanPreviewById((prev) => {
								if (!span) {
									if (!(id in prev)) return prev;
									const next = { ...prev };
									delete next[id];
									return next;
								}
								const current = prev[id];
								if (
									current &&
									current.start === span.start &&
									current.end === span.end
								) {
									return prev;
								}
								return { ...prev, [id]: span };
							});
						}}
					>
						<KeyframeMarkers
							keyframes={keyframes}
							selectedKeyframeId={selectedKeyframeId}
							setSelectedKeyframeId={(id) => {
								setSelectAllBlocksActive(false);
								setSelectedZoomIds([]);
								setSelectedKeyframeId(id);
							}}
							onKeyframeMove={handleKeyframeMove}
							videoDurationMs={totalMs}
							timelineRef={timelineContainerRef}
						/>
						{showMistakeCuts && <MistakeCutMarkers spans={mistakeCutSpans} />}
						<TimelineCanvas
							videoPath={videoPath}
							items={timelineItems}
							videoDurationMs={totalMs}
							currentTimeMs={currentTimeMs}
							onSeek={onSeek}
							onHoverSeek={onHoverSeek}
							onApplyAutoZooms={onApplyAutoZooms}
							onAddZoomAtMs={addZoomAtMs}
							canPlaceZoomAtMs={canPlaceZoomAtMs}
							onAddCaptionAtMs={addCaptionAtMs}
							canPlaceCaptionAtMs={canPlaceCaptionAtMs}
							resolveCaptionSpanAtMs={resolveCaptionSpanAtMs}
							captionsEnabled={captionsEnabled}
							captionQuickAddEnabled={captionQuickAddEnabled}
							onSelectZoom={handleSelectZoom}
							onSelectClip={selectClip}
							onSelectAnnotation={handleSelectAnnotation}
							onSelectAudio={handleSelectAudio}
							onSelectCaption={handleSelectCaption}
							selectedZoomId={selectedZoomId}
							selectedClipId={selectedClipId}
							selectedClipIds={selectedClipIds}
							selectedAnnotationId={selectedAnnotationId}
							selectedAudioId={selectedAudioId}
							selectedCaptionId={selectedCaptionId}
							selectAllBlocksActive={selectAllBlocksActive}
							selectedZoomIds={selectedZoomIds}
							onSelectZoomIds={selectZoomIds}
							onClearBlockSelection={clearSelectedBlocks}
							keyframes={keyframes}
							sourceAudioTracks={sourceAudioTracks}
							getSourceAudioTrackSettingsForClip={getSourceAudioTrackSettingsForClip}
							showSourceAudioTrack={showSourceAudioTrack}
							onTrackCountChange={onTrackCountChange}
							liveSpanPreviewById={liveZoomPreview.previewSpans}
							liveHiddenItemIds={Array.from(liveZoomPreview.hiddenZoomIds)}
							isDragging={isDragging}
							isLoading={isLoading}
						/>
					</TimelineWrapper>
				</div>
				<TimelineContextMenu
					menu={contextMenu}
					label={t("timeline.actions", "Timeline actions")}
					actions={menuActions}
					historyActions={historyActions}
					isMac={isMac}
				/>
			</div>
		);
	},
);

TimelineEditor.displayName = "TimelineEditor";

export default TimelineEditor;
