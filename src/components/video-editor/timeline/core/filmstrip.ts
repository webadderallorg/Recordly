import type { Span } from "dnd-timeline";

export type FilmstripHold = Span & { sourceMs?: number };

/** The waveform's display span excludes clip gutters. Keep holds in that same coordinate system. */
export function displayHoldSpans(
	holds: Span[] | undefined,
	duration: number,
	displayDuration: number,
) {
	if (!holds?.length || duration <= 0) return;
	const scale = displayDuration / duration;
	return holds.map(({ start, end }) => ({ start: start * scale, end: end * scale }));
}

/** Both the filmstrip and source waveform use the same relative hold intervals. */
export function timelineSourceSampler(span: Span, source: Span, holds: FilmstripHold[] = []) {
	const movingDuration =
		span.end - span.start - holds.reduce((sum, h) => sum + h.end - h.start, 0);
	const speed = movingDuration > 0 ? (source.end - source.start) / movingDuration : 0;
	return (time: number) => {
		const elapsed = time - span.start;
		let moving = elapsed;
		for (const hold of holds) {
			if (elapsed < hold.start) break;
			if (elapsed < hold.end && hold.sourceMs !== undefined) return hold.sourceMs;
			moving -= Math.min(elapsed, hold.end) - hold.start;
		}
		return source.start + moving * speed;
	};
}

/** Sample the visible edit in source coordinates, including source trims and speed. */
export function filmstripSampleTimes(
	span: Span,
	source: Span,
	visible: Span,
	count: number,
	holds?: FilmstripHold[],
) {
	const start = Math.max(span.start, visible.start);
	const end = Math.min(span.end, visible.end);
	if (end <= start || span.end <= span.start || count < 1) return [];
	const sample = timelineSourceSampler(span, source, holds);
	return Array.from({ length: count }, (_, index) => {
		const timelineMs = start + ((index + 0.5) / count) * (end - start);
		return sample(timelineMs);
	});
}

/** Only wide, evenly spaced timeline tiles can opt in to representative keyframes. */
export function filmstripKeyframeTolerance(times: number[]) {
	if (times.length < 2) return 0;
	const spacing = times[1] - times[0];
	if (spacing < 4000) return 0;
	// Never sample outside the middle half of the source tile, even near a trim.
	return Math.min(2000, spacing / 4);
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
