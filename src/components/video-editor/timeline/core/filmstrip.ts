import type { Span } from "dnd-timeline";

export type FilmstripHold = Span & { sourceMs?: number };

/** The waveform's display span excludes clip gutters. Keep holds in that same coordinate system. */
export function displayHoldSpans(
	holds: FilmstripHold[] | undefined,
	duration: number,
	displayDuration: number,
) {
	if (!holds?.length || duration <= 0) return;
	const scale = displayDuration / duration;
	return holds.map((hold) => ({ ...hold, start: hold.start * scale, end: hold.end * scale }));
}

/** Both the filmstrip and source waveform use the same relative hold intervals. */
export function timelineSourceSampler(span: Span, source: Span, holds: FilmstripHold[] = []) {
	const duration = span.end - span.start;
	const movingDuration = duration - holds.reduce((sum, h) => sum + h.end - h.start, 0);
	const nominalSpeed = movingDuration > 0 ? (source.end - source.start) / movingDuration : 0;
	if (!holds.length) return (time: number) => source.start + (time - span.start) * nominalSpeed;

	// Match getClipPlaybackSections: each rounded timeline boundary is anchored
	// to its exact source frame. Fit once per section, not once per waveform pixel.
	let start = 0;
	let sourceStart = source.start;
	const sections = holds.map((hold) => {
		const movingMs = hold.start - start;
		const sourceMs = hold.sourceMs ?? sourceStart + movingMs * nominalSpeed;
		const speed = movingMs > 0 ? (sourceMs - sourceStart) / movingMs : 0;
		const section = { hold, start, sourceStart, sourceMs, speed };
		start = hold.end;
		sourceStart = sourceMs;
		return section;
	});
	const tailSpeed = duration > start ? (source.end - sourceStart) / (duration - start) : 0;
	return (time: number) => {
		const elapsed = time - span.start;
		for (const section of sections) {
			if (elapsed < section.hold.start)
				return section.sourceStart + (elapsed - section.start) * section.speed;
			if (elapsed < section.hold.end) return section.sourceMs;
		}
		return sourceStart + (elapsed - start) * tailSpeed;
	};
}

/** Sample the visible edit in source coordinates, including source trims and speed. */
export function filmstripSamples(
	span: Span,
	source: Span,
	visible: Span,
	count: number,
	holds?: FilmstripHold[],
) {
	const start = Math.max(span.start, visible.start);
	const end = Math.min(span.end, visible.end);
	if (end <= start || span.end <= span.start || count < 1) return { times: [], toleranceMs: 0 };
	const sample = timelineSourceSampler(span, source, holds);
	const centers = Array.from(
		{ length: count },
		(_, index) => start + ((index + 0.5) / count) * (end - start),
	);
	const times = centers.map(sample);
	if (!holds?.length || count < 2)
		return { times, toleranceMs: filmstripKeyframeTolerance(times) };

	// The worker can only substitute an earlier keyframe. Limit that search to
	// the preceding quarter tile in source time, including near a resume boundary.
	const quarter = (end - start) / count / 4;
	const toleranceMs = centers.map((center, index) => {
		const relative = center - span.start;
		if (holds.some((hold) => relative >= hold.start && relative < hold.end)) return 0;
		return keyframeLookback(times[index] - sample(center - quarter));
	});
	return { times, toleranceMs };
}

/** Only wide, evenly spaced timeline tiles can opt in to representative keyframes. */
export function filmstripKeyframeTolerance(times: number[]) {
	if (times.length < 2) return 0;
	return keyframeLookback((times[1] - times[0]) / 4);
}

function keyframeLookback(quarterTileMs: number) {
	return quarterTileMs < 1000 ? 0 : Math.min(2000, quarterTileMs);
}

export function filmstripRepresentativeTime(
	centerMs: number,
	keyMs: number | undefined,
	toleranceMs: number,
) {
	return keyMs !== undefined && keyMs >= 0 && keyMs <= centerMs && centerMs - keyMs <= toleranceMs
		? keyMs
		: centerMs;
}
