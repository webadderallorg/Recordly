import type { Span } from "dnd-timeline";

/** Sample the visible edit in source coordinates, including source trims and speed. */
export function filmstripSampleTimes(span: Span, source: Span, visible: Span, count: number) {
	const start = Math.max(span.start, visible.start);
	const end = Math.min(span.end, visible.end);
	if (end <= start || span.end <= span.start || count < 1) return [];
	return Array.from({ length: count }, (_, index) => {
		const timelineMs = start + ((index + 0.5) / count) * (end - start);
		return (
			source.start +
			((timelineMs - span.start) / (span.end - span.start)) * (source.end - source.start)
		);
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
