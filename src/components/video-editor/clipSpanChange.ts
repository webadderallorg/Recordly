import {
	type ClipRegion,
	getClipFreezeTimelineSpans,
	getClipFreezeTotalMs,
	getClipSourceEndMs,
	getClipSourceStartMs,
	getSafeClipSpeed,
} from "./types";

export function changeClipSpan(
	clip: ClipRegion,
	startMs: number,
	endMs: number,
	sourceDurationMs: number,
): ClipRegion {
	const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
	const sourceStart = getClipSourceStartMs(clip);
	const isMove = startMs - clip.startMs === endMs - clip.endMs;
	if (isMove) return { ...clip, startMs, endMs, sourceStartMs: sourceStart };

	if (clip.freezeFrames?.length) {
		// Trim in moving footage time, then put the surviving holds back on the output clock.
		const holds = getClipFreezeTimelineSpans(clip);
		// Partial holds are not footage trims. Signal an unsupported cut without
		// moving either edge, so interactive and batch edits can decline it.
		if (
			holds.some(
				(h) =>
					(h.startMs < startMs && startMs < h.endMs) ||
					(h.startMs < endMs && endMs < h.endMs),
			)
		)
			return clip;
		const withoutHolds = (time: number) =>
			time -
			holds.reduce(
				(ms, span) => ms + Math.max(0, Math.min(span.durationMs, time - span.startMs)),
				0,
			);
		const { freezeFrames: _frames, ...plain } = clip;
		const moving = changeClipSpan(
			{ ...plain, sourceStartMs: sourceStart, endMs: withoutHolds(clip.endMs) },
			withoutHolds(startMs),
			withoutHolds(endMs),
			sourceDurationMs,
		);
		// A rounded hold boundary can project past the exact source frame.
		// Pin both source edges before rebasing, and round the retained footage once.
		const leading = holds.find((h) => h.startMs === startMs);
		const terminal = holds.find((h) => h.endMs === endMs);
		const sourceIn = leading?.sourceMs ?? getClipSourceStartMs(moving);
		const sourceOut = terminal?.sourceMs ?? getClipSourceEndMs(moving);
		if (sourceOut <= sourceIn) return clip;
		// A left trim rounds sourceIn even without a leading hold. Recompute the
		// duration so a terminal hold cannot overrun the clip and be dropped on load.
		let trimmed = moving;
		if (terminal || sourceIn !== getClipSourceStartMs(moving)) {
			trimmed = withSourceEnd(
				{
					...moving,
					sourceStartMs: sourceIn,
					endMs: moving.startMs + Math.max(1, Math.round((sourceOut - sourceIn) / speed)),
				},
				sourceOut,
			);
		}
		const kept = holds.filter(
			(span) =>
				span.startMs >= startMs &&
				span.endMs <= endMs &&
				span.sourceMs >= sourceIn &&
				span.sourceMs <= getClipSourceEndMs(trimmed),
		);
		const start = trimmed.startMs + (startMs - withoutHolds(startMs));
		const end =
			start +
			(trimmed.endMs - trimmed.startMs) +
			kept.reduce((sum, hold) => sum + hold.durationMs, 0);
		return {
			...trimmed,
			sourceStartMs: sourceIn,
			startMs: start,
			endMs: end,
			...(kept.length
				? {
						freezeFrames: kept.map(({ id, durationMs, sourceMs }) => ({
							id,
							durationMs,
							offsetMs: sourceMs - sourceIn,
						})),
					}
				: {}),
		};
	}
	// Resizing reveals/hides footage; it cannot manufacture source before 0 or after EOF.
	const start = Math.max(
		startMs,
		Math.ceil(clip.startMs - (sourceStart - (clip.sourceMinMs ?? 0)) / speed),
	);
	// A left trim keeps the source out-point. Round the retained duration
	// once, so a half-millisecond tail cannot round up to the exclusive end.
	const out = getClipSourceEndMs(clip);
	const sourceStartMs = Math.round(sourceStart + (start - clip.startMs) * speed);
	if (
		start > clip.startMs &&
		start < endMs &&
		endMs === clip.endMs &&
		out <=
			Math.min(
				clip.sourceMaxMs ?? Infinity,
				sourceDurationMs > 0 ? sourceDurationMs : Infinity,
			)
	) {
		const trimmed = { ...clip, startMs: start, sourceStartMs };
		if (sourceStartMs < out && getClipSourceEndMs(trimmed) === out)
			return withSourceEnd(trimmed, out);
		const retained = Math.round((endMs - start) * speed);
		if (retained > 0 && out - retained >= sourceStart)
			return withSourceEnd({ ...trimmed, sourceStartMs: out - retained }, out);
	}
	// A loaded project can be edited before the media reports its duration.
	// Keep the existing source window as the limit until metadata is available.
	const limit = sourceDurationMs > 0 ? sourceDurationMs : out;
	const end = Math.min(
		sourceDurationMs > 0 ? endMs : Math.min(endMs, clip.endMs),
		Math.floor(start + (Math.min(limit, clip.sourceMaxMs ?? limit) - sourceStartMs) / speed),
	);
	const resized = { ...clip, startMs: start, endMs: end, sourceStartMs };
	return withSourceEnd(resized, getClipSourceEndMs(resized));
}

// Avoid upgrading ordinary projects when duration and speed already
// describe the source window exactly. Discard stale out-points after cuts.
export function withSourceEnd(clip: ClipRegion, sourceEndMs: number): ClipRegion {
	const { sourceEndMs: _old, ...implicit } = clip;
	return getClipSourceEndMs(implicit) === sourceEndMs ? implicit : { ...implicit, sourceEndMs };
}
export function changeClipSpeed(clip: ClipRegion, speed: number): ClipRegion {
	const sourceStartMs = getClipSourceStartMs(clip);
	const sourceEndMs = getClipSourceEndMs(clip);
	return withSourceEnd(
		{
			...clip,
			sourceStartMs,
			speed,
			endMs:
				clip.startMs +
				getClipFreezeTotalMs(clip) +
				Math.max(1, Math.round((sourceEndMs - sourceStartMs) / speed)),
		},
		sourceEndMs,
	);
}

export function hasSourceFootage(clip: ClipRegion) {
	const start = getClipSourceStartMs(clip);
	const end = getClipSourceEndMs(clip);
	return (
		clip.endMs > clip.startMs &&
		start >= (clip.sourceMinMs ?? 0) &&
		start < end &&
		end <= (clip.sourceMaxMs ?? Infinity)
	);
}

// Splits and retakes must preserve the source out-point without moving the
// timeline boundary. Some rounded cuts cannot satisfy both constraints.
export function retainedTail(clip: ClipRegion, startMs: number, sourceStartMs: number) {
	const end = getClipSourceEndMs(clip);
	const tail = withSourceEnd({ ...clip, startMs, sourceStartMs }, end);
	return sourceStartMs >= getClipSourceStartMs(clip) &&
		hasSourceFootage(tail) &&
		getClipSourceEndMs(tail) === end
		? tail
		: null;
}

export function clipResizeEndMs(clip: ClipRegion, sourceDurationMs: number) {
	const remaining =
		Math.min(sourceDurationMs, clip.sourceMaxMs ?? Infinity) - getClipSourceStartMs(clip);
	return Math.max(
		clip.endMs,
		Math.floor(clip.startMs + remaining / getSafeClipSpeed(clip) + getClipFreezeTotalMs(clip)),
	);
}
