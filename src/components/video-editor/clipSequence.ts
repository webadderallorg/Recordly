import type { AnnotationMotion } from "./annotationMotion";
import {
	advanceMaskClock,
	type MaskClock,
	type MaskGroup,
	type MaskTrack,
} from "./annotations/tracking";
import { type ClipRegion, getClipSourceStartMs, sortClipRegions } from "./types";

/** Primary footage is a sequence. Source in-points survive every ripple edit. */
export function closeClipGaps(clips: ClipRegion[]): ClipRegion[] {
	return packClipSequence(sortClipRegions(clips));
}

/** Repack authored sequence order; trim positions must never determine clip order. */
export function packClipSequence(clips: ClipRegion[]): ClipRegion[] {
	let cursor = 0;
	return clips.map((clip) => {
		const duration = clip.endMs - clip.startMs;
		const next =
			clip.startMs === cursor
				? clip
				: {
						...clip,
						sourceStartMs: getClipSourceStartMs(clip),
						startMs: cursor,
						endMs: cursor + duration,
					};
		cursor += duration;
		return next;
	});
}

/** Insert by sequence index, independent of temporarily overlapping drag positions. */
export function reorderClipSequence(
	clips: ClipRegion[],
	id: string,
	sequenceIndex: number,
): ClipRegion[] {
	const ordered = sortClipRegions(clips);
	const activeIndex = ordered.findIndex((clip) => clip.id === id);
	if (activeIndex < 0 || !Number.isFinite(sequenceIndex)) return closeClipGaps(clips);
	const [active] = ordered.splice(activeIndex, 1);
	ordered.splice(Math.max(0, Math.min(ordered.length, Math.round(sequenceIndex))), 0, active);
	return packClipSequence(ordered);
}

function safeSpeed(clip: ClipRegion): number {
	return Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
}

function mapWithinClip(time: number, before: ClipRegion, after: ClipRegion): number {
	const source = getClipSourceStartMs(before) + (time - before.startMs) * safeSpeed(before);
	return Math.round(
		Math.max(
			after.startMs,
			Math.min(
				after.endMs,
				after.startMs + (source - getClipSourceStartMs(after)) / safeSpeed(after),
			),
		),
	);
}

/** Map an anchor directly: rounding a tiny synthetic span can erase valid anchors. */
export function mapClipSequenceTime(
	time: number,
	before: ClipRegion[],
	after: ClipRegion[],
	originalEndMs?: number,
): number {
	if (before.length === 0 && originalEndMs === undefined) return time;
	const sorted = sortClipRegions(before);
	const owner = sorted.find((clip) => time >= clip.startMs && time < clip.endMs);
	const next = owner && after.find((clip) => clip.id === owner.id);
	if (owner && next) return mapWithinClip(time, owner, next);

	const beforeEnd = originalEndMs ?? Math.max(...before.map((clip) => clip.endMs));
	const afterEnd = Math.max(0, ...after.map((clip) => clip.endMs));
	// Independently timed content beyond footage keeps its distance from the end.
	if (time >= beforeEnd) return Math.round(afterEnd + time - beforeEnd);
	const following = sorted.find(
		(clip) => clip.startMs >= time && after.some((nextClip) => nextClip.id === clip.id),
	);
	return following ? after.find((clip) => clip.id === following.id)!.startMs : afterEnd;
}

/** Imported audio keeps its duration while its timeline anchor follows the edit. */
export function rippleRegionAnchors<T extends { startMs: number; endMs: number }>(
	regions: T[],
	before: ClipRegion[],
	after: ClipRegion[],
	originalEndMs?: number,
): T[] {
	return regions.map((region) => {
		const startMs = mapClipSequenceTime(region.startMs, before, after, originalEndMs);
		return { ...region, startMs, endMs: startMs + region.endMs - region.startMs };
	});
}

/** A cut must not move an audio cue from a deleted tail back onto the last frame.
 * Preserve independently timed regions that already lay beyond the footage. */
export function audioAfterCut<T extends { startMs: number; endMs: number }>(
	original: T[],
	rippled: T[],
	originalEndMs: number,
	endMs: number,
): T[] {
	return rippled.flatMap((region, index) => {
		if (original[index].startMs >= originalEndMs) return [region];
		if (region.startMs >= endMs) return [];
		return [region.endMs > endMs ? { ...region, endMs } : region];
	});
}

// Keep easing intact when a cut lands between two keys. Clipping and
// resampling the keys themselves would restart a nonlinear transition.
export function retainedMotion(motion: AnnotationMotion | undefined, elapsed: number, rate = 1) {
	if (!motion || motion.trigger !== "start" || (elapsed === 0 && rate === 1)) return motion;
	const speed = motion.playbackRate ?? 1;
	return {
		...motion,
		offsetMs: Math.min(
			motion.keys[motion.keys.length - 1].atMs,
			(motion.offsetMs ?? 0) + elapsed * speed,
		),
		playbackRate: speed * rate,
	};
}

export type EffectClocks = {
	motion?: AnnotationMotion;
	maskTrack?: MaskTrack;
	maskGroup?: MaskGroup;
};

export function retainedClocks(
	{ motion, maskTrack, maskGroup }: EffectClocks,
	elapsed: number,
	rate = 1,
	elapsedForMasks = elapsed,
) {
	return {
		...(motion && { motion: retainedMotion(motion, elapsed, rate) }),
		...(maskTrack && { maskTrack: advanceMaskClock(maskTrack, elapsedForMasks, rate) }),
		...(maskGroup && { maskGroup: advanceMaskClock(maskGroup, elapsedForMasks, rate) }),
	};
}

function clockContinues(
	previous: MaskClock | undefined,
	next: MaskClock | undefined,
	elapsed: number,
) {
	return (
		!next ||
		(previous &&
			previous.rate === next.rate &&
			Math.abs(previous.offsetMs + elapsed * previous.rate - next.offsetMs) < 1e-7)
	);
}

/** Map the retained footage covered by each connected effect through a sequence edit. */
export function rippleRegions<
	T extends { id?: string; startMs: number; endMs: number } & EffectClocks,
>(regions: T[], before: ClipRegion[], after: ClipRegion[]): T[] {
	const byId = new Map(after.map((clip) => [clip.id, clip]));
	const usedIds = new Set(regions.flatMap((region) => (region.id ? [region.id] : [])));
	return regions.flatMap((region) => {
		const retainedSpans = before.flatMap((clip) => {
			const next = byId.get(clip.id);
			if (!next) return [];
			const retainedStart =
				clip.startMs +
				(getClipSourceStartMs(next) - getClipSourceStartMs(clip)) / safeSpeed(clip);
			const start = Math.max(region.startMs, clip.startMs, retainedStart);
			const end = Math.min(region.endMs, clip.endMs);
			if (end <= start) return [];
			const startMs = mapWithinClip(start, clip, next);
			const endMs = mapWithinClip(end, clip, next);
			// Anchor masks to the source frame at the rounded timeline in-point.
			const oldSpeed = safeSpeed(clip);
			const newSpeed = safeSpeed(next);
			const elapsedForMasks =
				clip.startMs -
				region.startMs +
				(getClipSourceStartMs(next) -
					getClipSourceStartMs(clip) +
					(startMs - next.startMs) * newSpeed) /
					oldSpeed;
			const clocks = retainedClocks(
				region,
				start - region.startMs,
				newSpeed / oldSpeed,
				elapsedForMasks,
			);
			return endMs > startMs ? [{ startMs, endMs, ...clocks }] : [];
		});
		if (retainedSpans.length === 0) return [];
		// Keep disconnected footage disconnected: a bounding span would apply the
		// effect to clips inserted between its original pieces after a reorder.
		const merged: typeof retainedSpans = [];
		for (const span of retainedSpans.sort((left, right) => left.startMs - right.startMs)) {
			const previous = merged[merged.length - 1];
			// Only merge animated spans if the next part continues the same clock.
			const rate = previous?.motion?.playbackRate ?? 1;
			const continuous =
				region.motion?.trigger !== "start" ||
				(previous &&
					rate === (span.motion?.playbackRate ?? 1) &&
					Math.min(
						region.motion.keys[region.motion.keys.length - 1].atMs,
						(previous.motion?.offsetMs ?? 0) + (span.startMs - previous.startMs) * rate,
					) === (span.motion?.offsetMs ?? 0));
			const elapsed = previous ? span.startMs - previous.startMs : 0;
			if (
				previous &&
				span.startMs <= previous.endMs &&
				continuous &&
				clockContinues(previous.maskTrack, span.maskTrack, elapsed) &&
				clockContinues(previous.maskGroup, span.maskGroup, elapsed)
			) {
				previous.endMs = Math.max(previous.endMs, span.endMs);
			} else {
				merged.push({ ...span });
			}
		}
		let part = 1;
		return merged
			.filter(({ maskGroup, startMs, endMs }) => {
				if (!maskGroup) return true;
				const { offsetMs, rate, areas } = maskGroup;
				const end = offsetMs + (endMs - startMs) * rate;
				return areas.some((area) => area.endMs >= offsetMs && area.startMs <= end);
			})
			.map((span, index) => {
				if (index === 0 || !region.id) return { ...region, ...span };
				let id: string;
				do {
					id = `${region.id}-part-${part++}`;
				} while (usedIds.has(id));
				usedIds.add(id);
				return { ...region, ...span, id };
			});
	});
}
