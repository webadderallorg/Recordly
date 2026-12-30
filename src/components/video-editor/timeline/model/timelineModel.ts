import { shortcutKeys } from "../../annotations/shortcuts";
import { formatClipSpeedLabel } from "../../clipSpeedChange";
import {
	type AnnotationRegion,
	type AudioRegion,
	type CaptionCue,
	type ClipRegion,
	getAudioRegionEarliestStartMs,
	getClipFreezeTimelineSpans,
	getClipSourceEndMs,
	getClipSourceStartMs,
	getSafeClipSpeed,
	type ZoomRegion,
} from "../../types";
import { CAPTION_ROW_ID, CLIP_ROW_ID, SHORTCUT_ROW_ID, ZOOM_ROW_ID } from "../core/constants";
import {
	getAnnotationTrackIndex,
	getAnnotationTrackRowId,
	getAudioTrackIndex,
	getAudioTrackRowId,
	isAnnotationTrackRowId,
	isAudioTrackRowId,
} from "../core/rows";
import type { TimelineRegionSpan, TimelineRenderItem } from "../core/timelineTypes";

export function getAnnotationLabel(region: AnnotationRegion): string {
	if (region.type === "shortcut") return shortcutKeys(region.content).join(" + ") || "Shortcut";
	if (region.type === "text") {
		return region.content.trim() || "Empty text";
	}
	if (region.type === "image") {
		return "Image";
	}
	if (region.type === "blur") return "Mask";
	return "Arrow";
}

export function getAudioLabel(region: AudioRegion): string {
	return (
		region.audioPath
			.split(/[\\/]/)
			.pop()
			?.replace(/\.[^.]+$/, "") || "Audio"
	);
}

function getCaptionLabel(cue: CaptionCue): string {
	// Keep the full cue so CSS ellipsis follows the block's available width.
	return cue.text.trim() || "Caption";
}

// Timeline edits rebuild every row. Keep immutable clips' hold arrays stable so
// unrelated edits don't cancel filmstrip extraction or redraw their waveforms.
const freezeSpansByClip = new WeakMap<ClipRegion, NonNullable<TimelineRenderItem["freezeSpans"]>>();
function getTimelineFreezeSpans(region: ClipRegion) {
	if (!region.freezeFrames?.length) return undefined;
	const cached = freezeSpansByClip.get(region);
	if (cached) return cached;
	const freezeSpans = getClipFreezeTimelineSpans(region).map(({ startMs, endMs, sourceMs }) => ({
		sourceMs,
		start: startMs - region.startMs,
		end: endMs - region.startMs,
	}));
	freezeSpansByClip.set(region, freezeSpans);
	return freezeSpans;
}

export function buildTimelineItems(params: {
	zoomRegions: ZoomRegion[];
	clipRegions: ClipRegion[];
	annotationRegions: AnnotationRegion[];
	audioRegions: AudioRegion[];
	captionCues?: CaptionCue[];
}): TimelineRenderItem[] {
	const { zoomRegions, clipRegions, annotationRegions, audioRegions, captionCues = [] } = params;
	const zooms: TimelineRenderItem[] = zoomRegions.map((region, index) => ({
		id: region.id,
		rowId: ZOOM_ROW_ID,
		span: { start: region.startMs, end: region.endMs },
		label: `Zoom ${index + 1}`,
		zoomDepth: region.depth,
		zoomMode: region.mode ?? "auto",
		variant: "zoom",
	}));

	const clips: TimelineRenderItem[] = clipRegions.map((region, index) => {
		const speed = getSafeClipSpeed(region);
		const sourceEndMs = getClipSourceEndMs(region);
		const speedLabel = formatClipSpeedLabel(speed);
		const freezeSpans = getTimelineFreezeSpans(region);

		return {
			id: region.id,
			rowId: CLIP_ROW_ID,
			span: { start: region.startMs, end: region.endMs },
			sourceSpan: { start: getClipSourceStartMs(region), end: sourceEndMs },
			label: speedLabel ? `Clip ${index + 1} ${speedLabel}` : `Clip ${index + 1}`,
			speedValue: speedLabel ? speed : undefined,
			showSourceAudio: region.showSourceAudio,
			muted: Boolean(region.muted),
			...(freezeSpans ? { freezeSpans } : {}),
			variant: "clip",
		};
	});

	const annotations: TimelineRenderItem[] = annotationRegions.map((region) => ({
		id: region.id,
		rowId:
			region.type === "shortcut"
				? SHORTCUT_ROW_ID
				: getAnnotationTrackRowId(region.trackIndex ?? 0),
		span: { start: region.startMs, end: region.endMs },
		label: getAnnotationLabel(region),
		annotationType: region.type,
		variant: "annotation",
	}));

	const audios: TimelineRenderItem[] = audioRegions.map((region) => {
		const sourceStartMs = region.sourceStartMs ?? 0;
		return {
			id: region.id,
			rowId: getAudioTrackRowId(region.trackIndex ?? 0),
			span: { start: region.startMs, end: region.endMs },
			sourceSpan: {
				start: sourceStartMs,
				end: sourceStartMs + region.endMs - region.startMs,
			},
			label: getAudioLabel(region),
			audioPath: region.audioPath,
			audioGain: region.volume,
			audioNormalize: Boolean(region.normalize),
			variant: "audio",
		};
	});

	const captions: TimelineRenderItem[] = captionCues.map((cue) => ({
		id: cue.id,
		rowId: CAPTION_ROW_ID,
		span: { start: cue.startMs, end: cue.endMs },
		label: getCaptionLabel(cue),
		variant: "caption",
	}));

	return [...zooms, ...clips, ...annotations, ...audios, ...captions];
}

export function buildAllRegionSpans(params: {
	annotationRegions?: AnnotationRegion[];
	captionCues?: CaptionCue[];
	zoomRegions: ZoomRegion[];
	clipRegions: ClipRegion[];
	audioRegions: AudioRegion[];
}): TimelineRegionSpan[] {
	const { zoomRegions, clipRegions, audioRegions } = params;
	const zooms = zoomRegions.map((r) => ({
		id: r.id,
		start: r.startMs,
		end: r.endMs,
		rowId: ZOOM_ROW_ID,
	}));
	const clips = clipRegions.map((r) => ({
		id: r.id,
		start: r.startMs,
		end: r.endMs,
		rowId: CLIP_ROW_ID,
	}));
	const audios = audioRegions.map((r) => ({
		id: r.id,
		start: r.startMs,
		end: r.endMs,
		rowId: getAudioTrackRowId(r.trackIndex ?? 0),
		minResizeStartMs: getAudioRegionEarliestStartMs(r),
	}));
	return [
		...zooms,
		...clips,
		...audios,
		...(params.annotationRegions ?? []).map((r) => ({
			id: r.id,
			start: r.startMs,
			end: r.endMs,
			rowId:
				r.type === "shortcut"
					? SHORTCUT_ROW_ID
					: getAnnotationTrackRowId(r.trackIndex ?? 0),
		})),
		...(params.captionCues ?? []).map((r) => ({
			id: r.id,
			start: r.startMs,
			end: r.endMs,
			rowId: CAPTION_ROW_ID,
		})),
	];
}

export function resolveDropRowId(
	id: string,
	proposedRowId: string,
	timelineItems: TimelineRenderItem[],
) {
	const currentRowId = timelineItems.find((item) => item.id === id)?.rowId;
	if (!currentRowId) {
		return proposedRowId;
	}

	if (isAnnotationTrackRowId(currentRowId)) {
		return isAnnotationTrackRowId(proposedRowId)
			? getAnnotationTrackRowId(getAnnotationTrackIndex(proposedRowId))
			: currentRowId;
	}

	if (isAudioTrackRowId(currentRowId)) {
		return isAudioTrackRowId(proposedRowId)
			? getAudioTrackRowId(getAudioTrackIndex(proposedRowId))
			: currentRowId;
	}

	return currentRowId;
}
