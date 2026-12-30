import { mapWithinClip } from "./clipSequence";
import {
	type ClipFreezeFrame,
	type ClipRegion,
	DEFAULT_FREEZE_FRAME_DURATION_MS,
	getClipFreezeTimelineSpans,
	getClipFreezeTotalMs,
	getClipSourceEndMs,
	getClipSourceStartMs,
	getSafeClipSpeed,
	getSortedClipFreezeFrames,
	MAX_FREEZE_FRAME_DURATION_MS,
	MIN_FREEZE_FRAME_DURATION_MS,
	mapTimelineTimeToSourceTime,
	sortClipRegions,
	type ZoomRegion,
} from "./types";

export type ClipFreezeFrameBlockReason = "no-clip" | "clip-overlap" | "zoom-overlap";

export interface ClipFreezeFramePlan {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	clipId: string;
	freezeFrameId: string;
}

export interface AddClipFreezeFramePlan extends ClipFreezeFramePlan {
	/** False when the playhead already sat on a hold, which is returned instead of a new one. */
	created: boolean;
}

export interface BlockedClipFreezeFrameChange {
	blockedReason: ClipFreezeFrameBlockReason;
}

/**
 * A freeze requested at a clip's exact end holds a frame this far before the clip's source end,
 * so that both preview playback and export reach the held frame before the clip ends.
 */
const LAST_HOLDABLE_FRAME_MARGIN_MS = 100;

interface TimeSpan {
	startMs: number;
	endMs: number;
}

export function clampFreezeFrameDurationMs(durationMs: number): number {
	if (!Number.isFinite(durationMs)) {
		return DEFAULT_FREEZE_FRAME_DURATION_MS;
	}

	return Math.min(
		MAX_FREEZE_FRAME_DURATION_MS,
		Math.max(MIN_FREEZE_FRAME_DURATION_MS, Math.round(durationMs)),
	);
}

function withFreezeFrames(clip: ClipRegion, freezeFrames: ClipFreezeFrame[]): ClipRegion {
	const { freezeFrames: _previousFreezeFrames, ...clipWithoutFreezeFrames } = clip;
	return freezeFrames.length > 0
		? { ...clipWithoutFreezeFrames, freezeFrames }
		: clipWithoutFreezeFrames;
}

function spansOverlap(left: TimeSpan, right: TimeSpan): boolean {
	return left.startMs < right.endMs && left.endMs > right.startMs;
}

function findClipAtPlayhead(clips: ClipRegion[], timelineMs: number): ClipRegion | null {
	const sortedClips = sortClipRegions(clips);
	return (
		sortedClips.find((clip) => timelineMs >= clip.startMs && timelineMs < clip.endMs) ??
		sortedClips.find((clip) => timelineMs === clip.endMs) ??
		null
	);
}

function remapTimelineTimeForClipChange(
	timeMs: number,
	previousClip: ClipRegion,
	nextClip: ClipRegion,
): number {
	if (timeMs < previousClip.startMs) {
		return timeMs;
	}
	if (timeMs > previousClip.endMs) {
		return timeMs + (nextClip.endMs - previousClip.endMs);
	}

	return mapWithinClip(timeMs, previousClip, nextClip);
}

/**
 * Map endpoints attached to the edited clip or its contiguous successors.
 * Independent gap anchors stay put. A removed hold can collapse a zoom.
 */
export function remapZoomRegionsForClipChange(
	zoomRegions: ZoomRegion[],
	previousClip: ClipRegion,
	nextClip: ClipRegion,
	runEndMs = previousClip.endMs,
): { zoomRegions: ZoomRegion[]; hasOverlap: boolean } {
	const changedZoomIds = new Set<string>();
	const remappedZoomRegions: ZoomRegion[] = [];

	for (const zoom of zoomRegions) {
		if (zoom.endMs <= previousClip.startMs || zoom.startMs >= runEndMs) {
			remappedZoomRegions.push(zoom);
			continue;
		}

		const startMs = remapTimelineTimeForClipChange(zoom.startMs, previousClip, nextClip);
		// A zoom that reaches into the following gap still covers the entire
		// run when a longer hold consumes the end of that gap.
		const endMs =
			zoom.endMs > runEndMs
				? Math.max(zoom.endMs, runEndMs + (nextClip.endMs - previousClip.endMs))
				: remapTimelineTimeForClipChange(zoom.endMs, previousClip, nextClip);
		if (startMs === zoom.startMs && endMs === zoom.endMs) {
			remappedZoomRegions.push(zoom);
			continue;
		}
		if (endMs - startMs < 1) {
			continue;
		}

		changedZoomIds.add(zoom.id);
		remappedZoomRegions.push({ ...zoom, startMs, endMs });
	}

	const hasOverlap = remappedZoomRegions.some(
		(zoom, index) =>
			changedZoomIds.has(zoom.id) &&
			remappedZoomRegions.some(
				(other, otherIndex) => otherIndex !== index && spansOverlap(zoom, other),
			),
	);

	return { zoomRegions: remappedZoomRegions, hasOverlap };
}

function planFreezeChange(params: {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	previousClip: ClipRegion;
	nextClip: ClipRegion;
	freezeFrameId: string;
}): ClipFreezeFramePlan | BlockedClipFreezeFrameChange {
	const { clipRegions, zoomRegions, previousClip, nextClip, freezeFrameId } = params;
	// A hold pushes only directly connected successors. Earlier gaps and
	// independently positioned clips beyond the next gap keep their anchors.
	const delta = nextClip.endMs - previousClip.endMs;
	let runEndMs = previousClip.endMs;
	for (const clip of sortClipRegions(clipRegions)) {
		if (clip.startMs < runEndMs) continue;
		if (clip.startMs > runEndMs) {
			if (runEndMs + delta > clip.startMs) return { blockedReason: "clip-overlap" };
			break;
		}
		runEndMs = clip.endMs;
	}

	const zoomPlan = remapZoomRegionsForClipChange(zoomRegions, previousClip, nextClip, runEndMs);
	if (nextClip.endMs > previousClip.endMs && zoomPlan.hasOverlap) {
		return { blockedReason: "zoom-overlap" };
	}

	return {
		clipRegions: clipRegions.map((clip) => {
			if (clip.id === previousClip.id) return nextClip;
			if (clip.startMs < previousClip.endMs || clip.startMs >= runEndMs) return clip;
			return {
				...clip,
				sourceStartMs: getClipSourceStartMs(clip),
				startMs: clip.startMs + delta,
				endMs: clip.endMs + delta,
			};
		}),
		zoomRegions: zoomPlan.zoomRegions,
		clipId: previousClip.id,
		freezeFrameId,
	};
}

/** Adds a hold of the frame under the playhead, lengthening its clip by the hold duration. */
export function planAddClipFreezeFrame(params: {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	timelineMs: number;
	durationMs: number;
	freezeFrameId: string;
}): AddClipFreezeFramePlan | BlockedClipFreezeFrameChange {
	const { clipRegions, zoomRegions, freezeFrameId } = params;
	const timelineMs = Math.round(params.timelineMs);
	const clip = findClipAtPlayhead(clipRegions, timelineMs);
	if (!clip) {
		return { blockedReason: "no-clip" };
	}

	const existingHold = getClipFreezeTimelineSpans(clip).find(
		(span) =>
			timelineMs >= span.startMs &&
			(timelineMs < span.endMs || (timelineMs === clip.endMs && span.endMs === clip.endMs)),
	);
	if (existingHold) {
		return {
			clipRegions,
			zoomRegions,
			clipId: clip.id,
			freezeFrameId: existingHold.id,
			created: false,
		};
	}

	const sourceDurationMs = getClipSourceEndMs(clip) - getClipSourceStartMs(clip);
	if (sourceDurationMs < 1) {
		return { blockedReason: "no-clip" };
	}

	const requestedOffsetMs =
		mapTimelineTimeToSourceTime(timelineMs, [clip]) - getClipSourceStartMs(clip);
	// An interior playhead already identifies a frame. Only guard against rounding
	// up to the exclusive source out-point when playback is slowed down.
	const marginMs = timelineMs === clip.endMs ? LAST_HOLDABLE_FRAME_MARGIN_MS : 1;
	const offsetMs = Math.max(0, Math.min(sourceDurationMs - marginMs, requestedOffsetMs));
	// Prefer the exact frame over a clamped fallback when reusing an existing hold.
	const sameFrameHold =
		clip.freezeFrames?.find((frame) => frame.offsetMs === requestedOffsetMs) ??
		clip.freezeFrames?.find((frame) => frame.offsetMs === offsetMs);
	if (sameFrameHold) {
		return {
			clipRegions,
			zoomRegions,
			clipId: clip.id,
			freezeFrameId: sameFrameHold.id,
			created: false,
		};
	}

	const durationMs = clampFreezeFrameDurationMs(params.durationMs);
	const nextClip = withFreezeFrames({ ...clip, endMs: clip.endMs + durationMs }, [
		...(clip.freezeFrames ?? []),
		{ id: freezeFrameId, offsetMs, durationMs },
	]);
	const plan = planFreezeChange({
		clipRegions,
		zoomRegions,
		previousClip: clip,
		nextClip,
		freezeFrameId,
	});

	return "blockedReason" in plan ? plan : { ...plan, created: true };
}

export function planClipFreezeFrameDurationChange(params: {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	clipId: string;
	freezeFrameId: string;
	durationMs: number;
}): ClipFreezeFramePlan | BlockedClipFreezeFrameChange | null {
	const { clipRegions, zoomRegions, clipId, freezeFrameId } = params;
	const clip = clipRegions.find((candidate) => candidate.id === clipId);
	const freezeFrame = clip?.freezeFrames?.find((candidate) => candidate.id === freezeFrameId);
	if (!clip || !freezeFrame) {
		return null;
	}

	const durationMs = clampFreezeFrameDurationMs(params.durationMs);
	if (durationMs === freezeFrame.durationMs) {
		return { clipRegions, zoomRegions, clipId, freezeFrameId };
	}

	const nextClip = withFreezeFrames(
		{ ...clip, endMs: clip.endMs + durationMs - freezeFrame.durationMs },
		getSortedClipFreezeFrames(clip).map((candidate) =>
			candidate.id === freezeFrameId ? { ...candidate, durationMs } : candidate,
		),
	);

	return planFreezeChange({
		clipRegions,
		zoomRegions,
		previousClip: clip,
		nextClip,
		freezeFrameId,
	});
}

/**
 * Removes a hold and shortens its clip. Shrinking only moves zooms earlier within the clip,
 * so it can never create an overlap.
 */
export function planRemoveClipFreezeFrame(params: {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	clipId: string;
	freezeFrameId: string;
}): ClipFreezeFramePlan | null {
	const { clipRegions, zoomRegions, clipId, freezeFrameId } = params;
	const clip = clipRegions.find((candidate) => candidate.id === clipId);
	const freezeFrame = clip?.freezeFrames?.find((candidate) => candidate.id === freezeFrameId);
	if (!clip || !freezeFrame) {
		return null;
	}

	const nextClip = withFreezeFrames(
		{ ...clip, endMs: clip.endMs - freezeFrame.durationMs },
		getSortedClipFreezeFrames(clip).filter((candidate) => candidate.id !== freezeFrameId),
	);

	const plan = planFreezeChange({
		clipRegions,
		zoomRegions,
		previousClip: clip,
		nextClip,
		freezeFrameId,
	});
	return "blockedReason" in plan ? null : plan;
}

/** Repair saved holds without turning removed or shortened holds into moving footage. */
export function fitClipFreezeFrames(
	clip: ClipRegion,
	storedHoldMs = getClipFreezeTotalMs(clip),
): ClipRegion {
	if (!clip.freezeFrames?.length && !storedHoldMs) return clip;

	const duration = clip.endMs - clip.startMs;
	// A malformed hold list can exceed the entire clip. In that case use the
	// sanitized durations if possible, retaining at least one moving millisecond.
	const heldMs = storedHoldMs < duration ? storedHoldMs : getClipFreezeTotalMs(clip);
	const movingMs = Math.max(1, duration - heldMs);
	const moving = withFreezeFrames({ ...clip, endMs: clip.startMs + movingMs }, []);
	const sourceDuration = getClipSourceEndMs(moving) - getClipSourceStartMs(moving);
	const speed = getSafeClipSpeed(clip);
	// Trimming immediately after a hold leaves it exactly at the moving out-point.
	const kept = getSortedClipFreezeFrames(clip).filter(
		({ offsetMs }) =>
			offsetMs >= 0 && offsetMs <= sourceDuration && Math.round(offsetMs / speed) <= movingMs,
	);
	const repaired = withFreezeFrames(moving, kept);
	return { ...repaired, endMs: moving.endMs + getClipFreezeTotalMs(repaired) };
}

/**
 * Returns the holds the right-hand clip keeps when `clip` is split at `splitMs`, or null when
 * a hold starts before the split point. Clip start times are shared between the timeline and
 * the source, so a right-hand clip after a hold would silently skip the held duration.
 */
export function getRightClipFreezeFramesAfterSplit(
	clip: ClipRegion,
	splitMs: number,
): ClipFreezeFrame[] | null {
	if (getClipFreezeTimelineSpans(clip).some((span) => span.startMs < splitMs)) {
		return null;
	}

	const splitOffsetMs = Math.round((splitMs - clip.startMs) * getSafeClipSpeed(clip));
	const frames = getSortedClipFreezeFrames(clip);
	// The rounded timeline boundary can still be past a hold in source time.
	if (frames.some((frame) => frame.offsetMs < splitOffsetMs)) return null;
	return frames.map((freezeFrame) => ({
		...freezeFrame,
		offsetMs: freezeFrame.offsetMs - splitOffsetMs,
	}));
}
