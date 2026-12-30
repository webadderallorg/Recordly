import {
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	type TypingTelemetryPoint,
} from "../types";

export type { TypingTelemetryPoint };
export interface TypingZoomCandidate {
	start: number;
	end: number;
	focus: { cx: number; cy: number };
	activeSeconds: number;
}
export type TypingZoomSuggestionStatus = "ok" | "no-telemetry" | "no-slots";

export interface TypingZoomSuggestionResult {
	status: TypingZoomSuggestionStatus;
	suggestions: TypingZoomCandidate[];
}

export const TYPING_PAD_BEFORE_MS = 320;
export const TYPING_PAD_AFTER_MS = 620;
export const TYPING_MIN_DURATION_MS = 900;
export const TYPING_MERGE_GAP_MS = 600;

export function resolveTypingZoomDepth(activeSeconds: number): 1 | 2 | 3 {
	return activeSeconds >= 6 ? 3 : activeSeconds >= 2 ? 2 : 1;
}

export function normalizeTypingTelemetry(
	samples: TypingTelemetryPoint[],
	totalMs: number,
): TypingTelemetryPoint[] {
	if (totalMs <= 0) {
		return [];
	}

	return samples
		.filter(
			(sample) =>
				Number.isFinite(sample.timeMs) &&
				sample.timeMs >= 0 &&
				sample.timeMs <= totalMs &&
				Number.isFinite(sample.cx) &&
				Number.isFinite(sample.cy),
		)
		.map((sample) => ({
			...sample,
			cx: clamp01(sample.cx),
			cy: clamp01(sample.cy),
		}))
		.sort((a, b) => a.timeMs - b.timeMs);
}

function clamp01(v: number) {
	return Math.min(1, Math.max(0, v));
}

/** Each approved activity point represents one second. Merge padded windows below. */
export function detectTypingZoomCandidates(
	samples: TypingTelemetryPoint[],
	windowMs = 1000,
): TypingZoomCandidate[] {
	return samples.map(({ timeMs, cx, cy }) => ({
		start: timeMs,
		end: timeMs + windowMs,
		focus: { cx, cy },
		activeSeconds: 1,
	}));
}

function overlaps(
	a: { start: number; end: number },
	b: { start: number; end: number },
	gapMs: number,
) {
	return a.start < b.end + gapMs && b.start < a.end + gapMs;
}

/**
 * Build typing-driven zoom regions.
 *
 * `reservedSpans` lets the caller exclude time already claimed by other zoom
 * regions, so enabling both click-zoom and typing-zoom does not stack two
 * zooms on the same second of footage.
 */
export function buildTypingZoomSuggestions(params: {
	typingTelemetry: TypingTelemetryPoint[];
	windowMs?: number;
	clipRegions?: ClipRegion[];
	totalMs: number;
	reservedSpans?: Array<{ start: number; end: number }>;
	padBeforeMs?: number;
	padAfterMs?: number;
	minDurationMs?: number;
	mergeGapMs?: number;
	reserveGapMs?: number;
}): TypingZoomSuggestionResult {
	const {
		typingTelemetry,
		totalMs,
		reservedSpans = [],
		padBeforeMs = TYPING_PAD_BEFORE_MS,
		padAfterMs = TYPING_PAD_AFTER_MS,
		minDurationMs = TYPING_MIN_DURATION_MS,
		mergeGapMs = TYPING_MERGE_GAP_MS,
		reserveGapMs = 250,
	} = params;

	if (totalMs <= 0) {
		return { status: "no-slots", suggestions: [] };
	}

	// Keep detection, padding and merging local to each retained clip, including duplicates.
	if (params.clipRegions?.length) {
		const buckets = detectTypingZoomCandidates(
			normalizeTypingTelemetry(typingTelemetry, Number.POSITIVE_INFINITY),
			params.windowMs,
		);
		const suggestions: TypingZoomCandidate[] = [];
		let status: TypingZoomSuggestionStatus = "no-telemetry";
		for (const clip of [...params.clipRegions].sort((a, b) => a.startMs - b.startMs)) {
			const start = getClipSourceStartMs(clip);
			const end = getClipSourceEndMs(clip);
			const offset = clip.startMs;
			const duration = Math.min(clip.endMs, totalMs) - offset;
			if (duration <= 0) continue;
			const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
			const windows = buckets
				.filter((bucket) => bucket.end > start && bucket.start < end)
				.map((bucket) => ({
					...bucket,
					start: Math.max(0, bucket.start - start) / speed,
					end: (Math.min(end, bucket.end) - start) / speed,
				}))
				.filter((bucket) => bucket.start < duration);
			const local = placeWindows(
				windows,
				duration,
				reservedSpans.map((span) => ({
					start: span.start - offset,
					end: span.end - offset,
				})),
			);
			if (local.status === "no-slots") status = local.status;
			for (const item of local.suggestions)
				suggestions.push({ ...item, start: offset + item.start, end: offset + item.end });
		}
		return { status: suggestions.length ? "ok" : status, suggestions };
	}
	const normalized = normalizeTypingTelemetry(typingTelemetry, totalMs);
	return placeWindows(
		detectTypingZoomCandidates(normalized, params.windowMs),
		totalMs,
		reservedSpans,
	);

	function placeWindows(
		candidates: TypingZoomCandidate[],
		totalMs: number,
		reservedSpans: Array<{ start: number; end: number }>,
	): TypingZoomSuggestionResult {
		if (!candidates.length) return { status: "no-telemetry", suggestions: [] };
		const spans = candidates.map((candidate) => {
			let start = Math.max(0, candidate.start - padBeforeMs);
			let end = Math.min(totalMs, candidate.end + padAfterMs);
			if (end - start < minDurationMs) {
				const grow = (minDurationMs - (end - start)) / 2;
				const duration = Math.min(totalMs, minDurationMs);
				start = Math.max(0, Math.min(start - grow, totalMs - duration));
				end = start + duration;
			}
			return { start, end, candidate };
		});

		// Merge bursts separated by a short gap into one continuous zoom, so a
		// pause between words does not make the camera pump in and out.
		spans.sort((a, b) => a.start - b.start);
		const merged: Array<{ start: number; end: number; candidates: TypingZoomCandidate[] }> = [];
		for (const span of spans) {
			const last = merged[merged.length - 1];
			if (last && span.start - last.end <= mergeGapMs) {
				last.end = Math.max(last.end, span.end);
				last.candidates.push(span.candidate);
				continue;
			}
			merged.push({ start: span.start, end: span.end, candidates: [span.candidate] });
		}

		const reserved = [...reservedSpans].sort((a, b) => a.start - b.start);
		const suggestions: TypingZoomCandidate[] = [];

		for (const span of merged) {
			if (span.end <= span.start) {
				continue;
			}
			if (reserved.some((other) => overlaps(span, other, reserveGapMs))) {
				continue;
			}

			let sumCx = 0,
				sumCy = 0;
			for (const candidate of span.candidates) {
				sumCx += candidate.focus.cx;
				sumCy += candidate.focus.cy;
			}
			const activeSeconds = span.candidates.length;
			const suggestion: TypingZoomCandidate = {
				start: span.start,
				end: span.end,
				focus: { cx: clamp01(sumCx / activeSeconds), cy: clamp01(sumCy / activeSeconds) },
				activeSeconds,
			};

			reserved.push({ start: suggestion.start, end: suggestion.end });
			suggestions.push(suggestion);
		}

		if (suggestions.length === 0) {
			return { status: "no-slots", suggestions: [] };
		}

		return { status: "ok", suggestions };
	}
}
