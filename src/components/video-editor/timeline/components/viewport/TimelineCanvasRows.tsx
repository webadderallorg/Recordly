import { useTimelineContext } from "dnd-timeline";
import {
	memo,
	type PointerEvent,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { MagicWand, MinusIcon, Plus } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { formatBinding } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { getEmbeddedCaptionSpan, getRegionDisplaySpan } from "../../core/clipPresentation";
import {
	CAPTION_ROW_ID,
	CLIP_ROW_ID,
	SHORTCUT_ROW_ID,
	SOURCE_AUDIO_ROW_ID,
	ZOOM_ROW_ID,
} from "../../core/constants";
import {
	getAnnotationTrackIndex,
	getAnnotationTrackRowId,
	getAudioTrackIndex,
	getAudioTrackRowId,
	isAnnotationTrackRowId,
	isAudioTrackRowId,
} from "../../core/rows";
import { useTimelinePresentation } from "../../core/TimelinePresentation";
import type { TimelineRenderItem } from "../../core/timelineTypes";
import { getZoomDisplaySpan } from "../../core/zoomPresentation";
import { getZoomIdsInRange } from "../../hooks/utils/timelineSelectionUtils";
import Item from "../../Item";
import glassStyles from "../../ItemGlass.module.css";
import Row from "../../Row";
import { AutoZoomNudgeContext } from "../../useAutoZoomNudge";
import { AudioItemWithWaveform } from "./AudioItemWithWaveform";
import nudgeStyles from "./AutoZoomNudge.module.css";
import type { TimelineCanvasRowsProps } from "./TimelineCanvasTypes";

export const TimelineCanvasRows = memo(function TimelineCanvasRows({
	videoPath,
	items,
	videoDurationMs,
	playheadMsRef,
	selectAllBlocksActive,
	selectedZoomIds,
	onSelectZoomIds,
	selectedZoomId,
	selectedClipId,
	selectedClipIds,
	selectedAnnotationId,
	selectedAudioId,
	selectedCaptionId,
	onApplyAutoZooms,
	onDismissAutoZooms,
	onSelectZoom,
	onSelectClip,
	onSelectAnnotation,
	onSelectAudio,
	onSelectCaption,
	sourceAudioTracks = [],
	getSourceAudioTrackSettingsForClip,
	showSourceAudioTrack = false,
	liveSpanPreviewById,
	liveHiddenItemIds,
	direction,
	canShowGhostZoom,
	ghostStartMs,
	ghostWidthPx,
	onZoomRowMouseEnter,
	onZoomRowMouseMove,
	onZoomRowMouseLeave,
	onZoomRowMouseDown,
	onZoomRowClick,
	captionsEnabled = false,
	canShowGhostCaption,
	captionGhostStartMs,
	captionGhostWidthPx,
	onCaptionRowMouseEnter,
	onCaptionRowMouseMove,
	onCaptionRowMouseLeave,
	onCaptionRowMouseDown,
	onCaptionRowClick,
}: TimelineCanvasRowsProps) {
	const t = useScopedT("timeline");
	const { shortcuts, isMac } = useShortcuts();
	const hintClip = t("hints.splitClip", "Press {{binding}} to split clip", {
		binding: formatBinding(shortcuts.splitClip, isMac),
	});
	const hintAnnotation = t("hints.addAnnotation", "Press {{binding}} to add annotation", {
		binding: formatBinding(shortcuts.addAnnotation, isMac),
	});
	const hintAudio = t("hints.addAudio", "Click music icon to add audio");
	const commonT = useScopedT("common");
	const shouldNudgeAutoZooms = useContext(AutoZoomNudgeContext);
	const {
		pixelsToValue,
		valueToPixels,
		range: { start: rangeStart },
	} = useTimelineContext();
	const hiddenIds = useMemo(() => new Set(liveHiddenItemIds ?? []), [liveHiddenItemIds]);
	const { clipItems, zoomItems, captionItems, annotationRows, audioRows } = useMemo(() => {
		const nextClipItems: TimelineRenderItem[] = [];
		const nextZoomItems: TimelineRenderItem[] = [];
		const nextCaptionItems: TimelineRenderItem[] = [];
		const shortcutItems: TimelineRenderItem[] = [];
		const annotationBuckets = new Map<number, TimelineRenderItem[]>();
		const audioBuckets = new Map<number, TimelineRenderItem[]>();

		for (const item of items) {
			if (item.rowId === CLIP_ROW_ID) {
				nextClipItems.push(item);
				continue;
			}
			if (item.rowId === ZOOM_ROW_ID) {
				nextZoomItems.push(item);
				continue;
			}
			if (item.rowId === CAPTION_ROW_ID) {
				nextCaptionItems.push(item);
				continue;
			}
			if (item.rowId === SHORTCUT_ROW_ID) {
				shortcutItems.push(item);
				continue;
			}
			if (isAnnotationTrackRowId(item.rowId)) {
				const trackIndex = getAnnotationTrackIndex(item.rowId);
				const bucket = annotationBuckets.get(trackIndex);
				if (bucket) bucket.push(item);
				else annotationBuckets.set(trackIndex, [item]);
				continue;
			}
			if (isAudioTrackRowId(item.rowId)) {
				const trackIndex = getAudioTrackIndex(item.rowId);
				const bucket = audioBuckets.get(trackIndex);
				if (bucket) bucket.push(item);
				else audioBuckets.set(trackIndex, [item]);
			}
		}

		const annotationRowsSorted = Array.from(annotationBuckets.entries())
			.sort(([left], [right]) => left - right)
			.map(([trackIndex, rowItems]) => ({
				rowId: getAnnotationTrackRowId(trackIndex),
				items: rowItems,
			}));
		if (shortcutItems.length)
			annotationRowsSorted.push({ rowId: SHORTCUT_ROW_ID, items: shortcutItems });
		const audioRowsSorted = Array.from(audioBuckets.entries())
			.sort(([left], [right]) => left - right)
			.map(([trackIndex, rowItems]) => ({
				rowId: getAudioTrackRowId(trackIndex),
				items: rowItems,
			}));

		return {
			clipItems: nextClipItems,
			zoomItems: nextZoomItems,
			captionItems: nextCaptionItems,
			annotationRows: annotationRowsSorted,
			audioRows: audioRowsSorted,
		};
	}, [items]);

	const sourceRows = showSourceAudioTrack ? sourceAudioTracks : [];
	const hasExtraTracks = annotationRows.length + audioRows.length + sourceRows.length > 0;
	// Keep the last hovered block's row open across gaps and selection changes.
	const [hoveredRow, setHoveredRow] = useState<string>(CLIP_ROW_ID);
	// Adding a block acts like hovering it once. Selecting or moving an existing
	// block must not steal the row back from the pointer.
	const previousItems = useRef(items);
	useLayoutEffect(() => {
		const previous = previousItems.current;
		previousItems.current = items;
		if (previous === items) return;
		const added = items.find(
			({ id }) =>
				(id === selectedZoomId ||
					id === selectedAnnotationId ||
					id === selectedAudioId ||
					id === selectedCaptionId ||
					id === selectedClipId) &&
				!previous.some((item) => item.id === id),
		);
		if (added) setHoveredRow(added.rowId === CAPTION_ROW_ID ? CLIP_ROW_ID : added.rowId);
	}, [
		items,
		selectedZoomId,
		selectedAnnotationId,
		selectedAudioId,
		selectedCaptionId,
		selectedClipId,
	]);
	const expandedRow =
		hoveredRow === CLIP_ROW_ID ||
		hoveredRow === ZOOM_ROW_ID ||
		annotationRows.some((row) => row.rowId === hoveredRow) ||
		audioRows.some((row) => row.rowId === hoveredRow) ||
		sourceRows.some((track) => `${SOURCE_AUDIO_ROW_ID}-${track.id}` === hoveredRow)
			? hoveredRow
			: CLIP_ROW_ID;
	useEffect(() => {
		if (expandedRow !== hoveredRow) setHoveredRow(expandedRow);
	}, [expandedRow, hoveredRow]);
	const compactClip = hasExtraTracks && expandedRow !== CLIP_ROW_ID;

	const presentation = useTimelinePresentation();
	const { clips } = presentation;
	const clipPresentation = useMemo(
		() =>
			clipItems.map((item) => ({
				...item,
				displaySpan: getRegionDisplaySpan(item.span, clips),
			})),
		[clipItems, clips],
	);

	const zoomGhostSpan =
		ghostStartMs === null
			? null
			: { start: ghostStartMs, end: ghostStartMs + pixelsToValue(ghostWidthPx) };
	const zoomGhostVisibleSpan =
		zoomGhostSpan && getZoomDisplaySpan(zoomGhostSpan, presentation.zoomTiming);
	const zoomGhost =
		zoomGhostVisibleSpan === null
			? null
			: getRegionDisplaySpan(
					{ ...zoomGhostVisibleSpan, end: Math.round(zoomGhostVisibleSpan.end) },
					clipPresentation,
				);
	const zoomGhostOffsetPx = zoomGhost ? valueToPixels(zoomGhost.start - rangeStart) : 0;
	const [zoomSelection, setZoomSelection] = useState<{ from: number; to: number } | null>(null);
	const zoomDrag = useRef<AbortController | null>(null);
	const suppressZoomClick = useRef(false);
	useEffect(() => () => zoomDrag.current?.abort(), []);

	const visibleZoomItems = zoomItems.filter((item) => !hiddenIds.has(item.id));
	const selectedZoomSet = new Set(
		zoomSelection
			? getZoomIdsInRange(visibleZoomItems, zoomSelection.from, zoomSelection.to)
			: selectedZoomIds,
	);
	const startZoomSelection = (event: PointerEvent<HTMLDivElement>) => {
		suppressZoomClick.current = false;
		if (
			!event.isPrimary ||
			event.button !== 0 ||
			!onSelectZoomIds ||
			visibleZoomItems.length === 0 ||
			(event.target as Element).closest("[data-timeline-item]")
		)
			return;
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) return;
		const pointerId = event.pointerId;
		event.currentTarget.setPointerCapture(pointerId);
		const edgeTime = (clientX: number) => {
			const x = direction === "rtl" ? rect.right - clientX : clientX - rect.left;
			const elapsed = rangeStart + pixelsToValue(Math.max(0, Math.min(x, rect.width)));
			return Math.max(0, Math.min(elapsed, videoDurationMs));
		};
		const startX = event.clientX;
		const from = edgeTime(startX);
		zoomDrag.current?.abort();
		const drag = new AbortController();
		zoomDrag.current = drag;
		const cancel = () => {
			drag.abort();
			zoomDrag.current = null;
			setZoomSelection(null);
		};
		window.addEventListener(
			"pointermove",
			(move) => {
				if (move.pointerId !== pointerId) return;
				if (!suppressZoomClick.current) {
					if (Math.abs(move.clientX - startX) < 4) return;
					suppressZoomClick.current = true;
					onSelectZoomIds([]);
				}
				setZoomSelection({ from, to: edgeTime(move.clientX) });
			},
			{ signal: drag.signal },
		);
		window.addEventListener(
			"pointerup",
			(up) => {
				if (up.pointerId !== pointerId) return;
				if (suppressZoomClick.current) {
					onSelectZoomIds(
						getZoomIdsInRange(visibleZoomItems, from, edgeTime(up.clientX)),
					);
				}
				cancel();
			},
			{ signal: drag.signal },
		);
		window.addEventListener(
			"pointercancel",
			(event) => {
				if (event.pointerId === pointerId) cancel();
			},
			{ signal: drag.signal },
		);
		window.addEventListener("blur", cancel, { signal: drag.signal, once: true });
	};
	const zoomGhostWidthPx = zoomGhost ? valueToPixels(zoomGhost.end - zoomGhost.start) : 0;
	const embeddedGhost =
		captionGhostStartMs === null
			? null
			: getEmbeddedCaptionSpan(
					{
						start: captionGhostStartMs,
						end: captionGhostStartMs + pixelsToValue(captionGhostWidthPx),
					},
					clipPresentation,
				);
	const embeddedGhostOffset = embeddedGhost ? valueToPixels(embeddedGhost.start - rangeStart) : 0;
	const embeddedGhostWidth = embeddedGhost
		? valueToPixels(embeddedGhost.end - embeddedGhost.start)
		: 0;

	return (
		<>
			{(captionsEnabled || captionItems.length > 0) && (
				<Row
					id={CAPTION_ROW_ID}
					onBlockHover={() => setHoveredRow(CLIP_ROW_ID)}
					compact={compactClip}
					caption
					isEmpty={captionItems.length === 0}
					onMouseEnter={onCaptionRowMouseEnter}
					onMouseMove={onCaptionRowMouseMove}
					onMouseLeave={onCaptionRowMouseLeave}
					onMouseDown={onCaptionRowMouseDown}
					onClick={onCaptionRowClick}
				>
					{clipPresentation.map((clip) => (
						<div
							key={clip.id}
							data-caption-add-target
							className="absolute inset-y-0 pointer-events-auto"
							style={{
								[direction === "rtl" ? "right" : "left"]: valueToPixels(
									clip.displaySpan.start - rangeStart,
								),
								width: valueToPixels(clip.displaySpan.end - clip.displaySpan.start),
							}}
						/>
					))}

					{canShowGhostCaption && embeddedGhost && (
						<div
							data-testid="timeline-add-preview"
							className="absolute inset-0 z-[3] pointer-events-none"
						>
							<div
								className="absolute top-1/2 -translate-y-1/2 h-[85%] min-h-[18px]"
								style={
									direction === "rtl"
										? {
												right: `${embeddedGhostOffset}px`,
												width: `${embeddedGhostWidth}px`,
											}
										: {
												left: `${embeddedGhostOffset}px`,
												width: `${embeddedGhostWidth}px`,
											}
								}
							>
								<div
									className={cn(
										glassStyles.glassCaption,
										glassStyles.embeddedCaption,
										"w-full h-full overflow-hidden flex items-center justify-center cursor-default relative opacity-80",
									)}
								>
									<div className="relative z-10 inline-flex h-4 w-4 items-center justify-center rounded-full border border-white/45 bg-white/15 text-white">
										<Plus className="h-2.5 w-2.5" />
									</div>
								</div>
							</div>
						</div>
					)}
					{captionItems.map((item) => {
						const displaySpan = getEmbeddedCaptionSpan(item.span, clipPresentation);
						if (!displaySpan) return null;
						return (
							<Item
								id={item.id}
								key={item.id}
								rowId={item.rowId}
								span={item.span}
								isSelected={item.id === selectedCaptionId}
								onSelectId={onSelectCaption}
								onDoubleClick={() => {
									const editor = document.querySelector<HTMLTextAreaElement>(
										"[data-caption-text-editor]",
									);
									editor?.focus();
									editor?.select();
								}}
								variant="caption"
								clipPresentation={clipPresentation}
								embedded
								displaySpan={displaySpan}
							>
								{item.label}
							</Item>
						);
					})}
				</Row>
			)}
			<Row
				compact={compactClip}
				id={CLIP_ROW_ID}
				onBlockHover={setHoveredRow}
				isEmpty={clipItems.length === 0}
				hint={hintClip}
			>
				{clipPresentation.map((item) => (
					<Item
						id={item.id}
						key={item.id}
						rowId={item.rowId}
						span={item.span}
						isSelected={
							selectedClipIds?.includes(item.id) ?? item.id === selectedClipId
						}
						onSelectId={onSelectClip}
						variant="clip"
						playheadMsRef={playheadMsRef}
						displaySpan={item.displaySpan}
						sharedLeftGrip={clipPresentation.some(
							(other) => other.span.end === item.span.start,
						)}
						sharedRightGrip={clipPresentation.some(
							(other) => other.span.start === item.span.end,
						)}
						videoPath={videoPath}
						sourceSpan={item.sourceSpan ?? item.span}
						speedValue={item.speedValue}
					>
						{item.label}
					</Item>
				))}
			</Row>
			{sourceRows.map((track) => (
				<Row
					enteringTrack
					onBlockHover={setHoveredRow}
					compact={expandedRow !== `${SOURCE_AUDIO_ROW_ID}-${track.id}`}
					key={track.id}
					id={`${SOURCE_AUDIO_ROW_ID}-${track.id}`}
				>
					{clipItems
						.filter((item) => item.showSourceAudio)
						.map((item) => {
							const settings = getSourceAudioTrackSettingsForClip?.(item.id)?.[
								track.id
							] ?? { volume: 1, normalize: false };
							return (
								<Item
									key={`source-audio-${track.id}-${item.id}`}
									id={`source-audio-${track.id}-${item.id}`}
									rowId={`${SOURCE_AUDIO_ROW_ID}-${track.id}`}
									span={liveSpanPreviewById?.[item.id] ?? item.span}
									disabled
									isSelected={
										selectedClipIds?.includes(item.id) ??
										item.id === selectedClipId
									}
									onSelect={() => onSelectClip?.(item.id)}
									variant="audio"
									waveformPeaks={track.peaks}
									waveformSegmentSpan={item.sourceSpan ?? item.span}
									waveformGain={Math.max(0, Math.min(1, settings.volume))}
									waveformNormalize={Boolean(settings.normalize)}
									muted={item.muted}
								>
									{track.label}
								</Item>
							);
						})}
				</Row>
			))}

			<Row
				id={ZOOM_ROW_ID}
				onBlockHover={setHoveredRow}
				compact={hasExtraTracks && expandedRow !== ZOOM_ROW_ID}
				isEmpty={zoomItems.length === 0}
				onMouseEnter={onZoomRowMouseEnter}
				onMouseMove={onZoomRowMouseMove}
				onMouseLeave={onZoomRowMouseLeave}
				onMouseDown={onZoomRowMouseDown}
				onPointerDown={startZoomSelection}
				onClick={(event) => {
					if (suppressZoomClick.current) {
						event.stopPropagation();
						return;
					}
					onZoomRowClick?.(event);
				}}
			>
				{zoomSelection && (
					<div
						data-testid="zoom-selection-box"
						aria-hidden="true"
						className="pointer-events-none absolute inset-y-0 z-20 rounded border border-accent bg-accent/20"
						style={{
							insetInlineStart: valueToPixels(
								Math.min(zoomSelection.from, zoomSelection.to) - rangeStart,
							),
							width: valueToPixels(Math.abs(zoomSelection.to - zoomSelection.from)),
						}}
					/>
				)}
				{zoomItems.length === 0 && onApplyAutoZooms && (
					<div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
						<div
							className={cn(
								"relative inline-flex",
								shouldNudgeAutoZooms && nudgeStyles.nudge,
							)}
						>
							<Button
								variant="default"
								size="sm"
								className="pointer-events-auto h-7 gap-1.5 ps-3 pe-8 text-xs"
								onMouseEnter={() => onZoomRowMouseLeave()}
								onMouseMove={(event) => event.stopPropagation()}
								onMouseDown={(event) => event.stopPropagation()}
								onClick={(event) => {
									event.stopPropagation();
									onApplyAutoZooms();
								}}
							>
								<MagicWand className="h-3.5 w-3.5" />
								{t("zoom.applyAutoZooms", "Apply auto zooms")}
							</Button>
							<Button
								variant="ghost"
								size="icon"
								className="pointer-events-auto absolute end-0 top-0 h-7 w-7 min-w-0 bg-transparent p-0 text-primary-foreground hover:text-primary-foreground"
								aria-label={commonT("announcements.dismiss", "Dismiss")}
								onMouseEnter={() => onZoomRowMouseLeave()}
								onMouseMove={(event) => event.stopPropagation()}
								onMouseDown={(event) => event.stopPropagation()}
								onClick={(event) => {
									event.stopPropagation();
									onDismissAutoZooms();
								}}
							>
								<MinusIcon className="size-3.5" />
							</Button>
						</div>
					</div>
				)}
				{canShowGhostZoom && ghostStartMs !== null && (
					<div
						data-testid="timeline-add-preview"
						className="absolute inset-0 z-[3] pointer-events-none"
					>
						<div
							className="absolute top-1/2 -translate-y-1/2 h-[85%] min-h-[22px]"
							style={
								direction === "rtl"
									? {
											right: `${zoomGhostOffsetPx}px`,
											width: `${zoomGhostWidthPx}px`,
										}
									: {
											left: `${zoomGhostOffsetPx}px`,
											width: `${zoomGhostWidthPx}px`,
										}
							}
						>
							<div
								className={cn(
									glassStyles.glassBlue,
									"w-full h-full overflow-hidden flex items-center justify-center cursor-default relative opacity-80",
								)}
							>
								<div className={cn(glassStyles.zoomEndCap, glassStyles.left)} />
								<div className={cn(glassStyles.zoomEndCap, glassStyles.right)} />
								<Plus className="relative z-10 size-4 text-white" weight="bold" />
							</div>
						</div>
					</div>
				)}
				{visibleZoomItems.map((item) => (
					<Item
						id={item.id}
						key={item.id}
						rowId={item.rowId}
						span={item.span}
						isSelected={
							selectedZoomSet.has(item.id) ||
							(!zoomSelection &&
								(selectAllBlocksActive || item.id === selectedZoomId))
						}
						onSelectId={onSelectZoom}
						zoomDepth={item.zoomDepth}
						zoomMode={item.zoomMode}
						variant="zoom"
					>
						{item.label}
					</Item>
				))}
			</Row>

			{annotationRows.map(({ rowId, items: rowItems }, index) => (
				<Row
					key={rowId}
					enteringTrack
					compact={expandedRow !== rowId}
					id={rowId}
					onBlockHover={setHoveredRow}
					isEmpty={rowItems.length === 0}
					hint={
						rowId === SHORTCUT_ROW_ID
							? "Shortcuts"
							: index === 0
								? hintAnnotation
								: undefined
					}
				>
					{rowItems.map((item) => (
						<Item
							id={item.id}
							key={item.id}
							rowId={item.rowId}
							span={item.span}
							isSelected={item.id === selectedAnnotationId}
							onSelectId={onSelectAnnotation}
							variant="annotation"
							annotationType={item.annotationType}
						>
							{item.label}
						</Item>
					))}
				</Row>
			))}

			{audioRows.map(({ rowId, items: rowItems }, index) => (
				<Row
					key={rowId}
					enteringTrack
					compact={expandedRow !== rowId}
					id={rowId}
					onBlockHover={setHoveredRow}
					isEmpty={rowItems.length === 0}
					hint={index === 0 ? hintAudio : undefined}
				>
					{rowItems.map((item) => (
						<AudioItemWithWaveform
							key={item.id}
							item={item}
							span={item.span}
							waveformSpan={liveSpanPreviewById?.[item.id] ?? item.span}
							isSelected={item.id === selectedAudioId}
							onSelectAudio={onSelectAudio}
						/>
					))}
				</Row>
			))}
		</>
	);
});
