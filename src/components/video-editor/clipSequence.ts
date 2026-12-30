import { motionDuration, type TimelineMotion } from "./annotationMotion";
import {
	advanceMaskClock,
	type MaskClock,
	type MaskGroup,
	type MaskTrack,
	maskElapsed,
	maskSourceTime,
	maskTimingSections,
	relativeMaskSections,
} from "./annotations/tracking";
import {
	type ClipRegion,
	getClipFreezeTimelineSpans,
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
	projectClipTimelineTime,
	sortClipRegions,
} from "./types";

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

// Moved masks can have their own relative holds. Rebuild only when the clip clock changes.
function holdTimingChanged(before: ClipRegion, after: ClipRegion) {
	const a = before.freezeFrames ?? [],
		b = after.freezeFrames ?? [];
	if (!a.length && !b.length) return false;
	return (
		a.length !== b.length ||
		safeSpeed(before) !== safeSpeed(after) ||
		getClipSourceStartMs(before) !== getClipSourceStartMs(after) ||
		a.some((h, i) => h.offsetMs !== b[i].offsetMs || h.durationMs !== b[i].durationMs)
	);
}

export function mapWithinClip(time: number, before: ClipRegion, after: ClipRegion): number {
	if (before.freezeFrames?.length || after.freezeFrames?.length) {
		// Only follow the clip edge when the edit did not reveal more source footage.
		if (time === before.endMs && getClipSourceEndMs(after) <= getClipSourceEndMs(before))
			return after.endMs;
		// A source frame alone cannot identify an anchor inside a retained hold.
		const hold = getClipFreezeTimelineSpans(before).find(
			(h) => time >= h.startMs && time <= h.endMs,
		);
		if (hold) {
			const next = getClipFreezeTimelineSpans(after).find((h) => h.id === hold.id);
			if (next)
				return time === hold.endMs
					? next.endMs
					: next.startMs + Math.min(time - hold.startMs, next.durationMs);
		}
	}
	const source = projectClipTimelineTime(time, before);
	return Math.round(
		Math.max(after.startMs, Math.min(after.endMs, projectClipSourceTime(source, after))),
	);
}

/** Map an anchor directly: rounding a tiny synthetic span can erase valid anchors. */
export function mapClipSequenceTime(
	time: number,
	before: ClipRegion[],
	after: ClipRegion[],
): number {
	if (before.length === 0) return time;
	const sorted = sortClipRegions(before);
	const owner = sorted.find((clip) => time >= clip.startMs && time < clip.endMs);
	const next = owner && after.find((clip) => clip.id === owner.id);
	if (owner && next) return mapWithinClip(time, owner, next);

	const beforeEnd = Math.max(...before.map((clip) => clip.endMs));
	const afterEnd = Math.max(0, ...after.map((clip) => clip.endMs));
	// Independently timed content beyond footage keeps its distance from the end.
	if (time >= beforeEnd) return Math.round(afterEnd + time - beforeEnd);
	const following = sorted.find(
		(clip) => clip.startMs >= time && after.some((nextClip) => nextClip.id === clip.id),
	);
	return following ? after.find((clip) => clip.id === following.id)!.startMs : afterEnd;
}

function startsInGap(time: number, clips: ClipRegion[]) {
	return (
		clips.some((clip) => clip.startMs > time) &&
		!clips.some((clip) => clip.startMs <= time && time < clip.endMs)
	);
}

/** Imported audio keeps its duration while its timeline anchor follows the edit. */
export function rippleRegionAnchors<T extends { startMs: number; endMs: number }>(
	regions: T[],
	before: ClipRegion[],
	after: ClipRegion[],
	preserveGaps = false,
): T[] {
	return regions.map((region) => {
		if (preserveGaps && startsInGap(region.startMs, before)) return region;
		const startMs = mapClipSequenceTime(region.startMs, before, after);
		return { ...region, startMs, endMs: startMs + region.endMs - region.startMs };
	});
}

// Keep easing intact when a cut lands between two keys. Clipping and
// resampling the keys themselves would restart a nonlinear transition.
export function retainedMotion(motion: TimelineMotion | undefined, elapsed: number, rate = 1) {
	if (!motion || motion.trigger !== "start" || (elapsed === 0 && rate === 1)) return motion;
	const speed = motion.playbackRate ?? 1;
	return {
		...motion,
		offsetMs: Math.min(motionDuration(motion), (motion.offsetMs ?? 0) + elapsed * speed),
		playbackRate: speed * rate,
	};
}

export type EffectClocks = {
	motion?: TimelineMotion;
	maskTrack?: MaskTrack;
	maskGroup?: MaskGroup;
};

export function retainedClocks(
	{ motion, maskTrack, maskGroup }: EffectClocks,
	elapsed: number,
	rate = 1,
) {
	return {
		...(motion && { motion: retainedMotion(motion, elapsed, rate) }),
		...(maskTrack && { maskTrack: advanceMaskClock(maskTrack, elapsed, rate) }),
		...(maskGroup && { maskGroup: advanceMaskClock(maskGroup, elapsed, rate) }),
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
			!previous.holds?.length &&
			!next.holds?.length &&
			previous.rate === next.rate &&
			Math.abs(previous.offsetMs + elapsed * previous.rate - next.offsetMs) < 1e-7)
	);
}

/** Map the retained footage covered by each connected effect through a sequence edit. */
export function rippleRegions<
	T extends { id?: string; startMs: number; endMs: number } & EffectClocks,
>(regions: T[], before: ClipRegion[], after: ClipRegion[], preserveGaps = false): T[] {
	const byId = new Map(after.map((clip) => [clip.id, clip]));
	const ordered = preserveGaps ? sortClipRegions(before) : before;
	const usedIds = new Set(regions.flatMap((region) => (region.id ? [region.id] : [])));
	return regions.flatMap((region) => {
		// A gap anchors the start, but the rest of the annotation can still cover
		// footage. Keep the gap prefix on the first covered clip's clock.
		const firstAfterGap =
			preserveGaps && startsInGap(region.startMs, before)
				? ordered.find((clip) => clip.startMs > region.startMs)
				: undefined;
		if (firstAfterGap && region.endMs <= firstAfterGap.startMs) return [region];
		const retainedSpans = ordered.flatMap((clip, index) => {
			const next = byId.get(clip.id);
			if (!next) return [];
			const retainedStart = projectClipSourceTime(getClipSourceStartMs(next), clip);
			const start = Math.max(region.startMs, clip.startMs, retainedStart);
			const end = Math.min(region.endMs, clip.endMs);
			if (end <= start) return [];
			const footageStartMs = mapWithinClip(start, clip, next);
			const startMs = clip === firstAfterGap ? region.startMs : footageStartMs;
			let endMs = mapWithinClip(end, clip, next);
			// Keep the gap tail on the same motion clock as the attached footage.
			// A longer hold may consume some or all of that tail.
			const following = ordered[index + 1];
			if (
				preserveGaps &&
				following &&
				following.startMs > clip.endMs &&
				region.endMs > clip.endMs
			) {
				endMs = Math.max(endMs, Math.min(region.endMs, following.startMs));
			}
			// Anchor masks to the source frame at the rounded timeline in-point.
			const oldSpeed = safeSpeed(clip);
			const newSpeed = safeSpeed(next);
			const elapsed = clip === firstAfterGap ? 0 : start - region.startMs;
			const clocks = retainedClocks(region, elapsed, newSpeed / oldSpeed);
			if (clocks.maskTrack || clocks.maskGroup) {
				// Apply rounding in source time. Advancing the old timeline by this
				// amount could apply its fitted speed twice or land inside a hold.
				const shift =
					(maskSourceTime(next, footageStartMs) - maskSourceTime(clip, start)) / newSpeed;
				if (clocks.maskTrack) clocks.maskTrack.offsetMs += shift * clocks.maskTrack.rate;
				if (clocks.maskGroup) clocks.maskGroup.offsetMs += shift * clocks.maskGroup.rate;
			}
			if ((clocks.maskTrack || clocks.maskGroup) && holdTimingChanged(clip, next)) {
				const holds = relativeMaskSections(maskTimingSections(next), startMs, endMs);
				for (const clock of [clocks.maskTrack, clocks.maskGroup]) {
					if (!clock) continue;
					if (holds.length) clock.holds = holds;
					else delete clock.holds;
				}
			}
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
						motionDuration(region.motion),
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
				const { offsetMs, areas } = maskGroup;
				const end = maskElapsed(maskGroup, startMs, endMs);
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
