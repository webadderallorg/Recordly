import { describe, expect, it } from "vitest";
import type { TypingTelemetryPoint } from "../types";
import {
	buildTypingZoomSuggestions,
	normalizeTypingTelemetry,
	resolveTypingZoomDepth,
} from "./typingZoomSuggestionUtils";

function activity(timeMs: number, cx = 0.5, cy = 0.5): TypingTelemetryPoint {
	return { timeMs, cx, cy };
}

describe("normalizeTypingTelemetry", () => {
	it("drops samples outside the recording and sorts by time", () => {
		const result = normalizeTypingTelemetry(
			[activity(500), activity(-10), activity(9000), activity(100)],
			1000,
		);
		expect(result.map((s) => s.timeMs)).toEqual([100, 500]);
	});

	it("clamps coordinates into 0..1", () => {
		const result = normalizeTypingTelemetry([activity(0, -3, 9)], 1000);
		expect(result[0].cx).toBe(0);
		expect(result[0].cy).toBe(1);
	});

	it("returns nothing for a zero-length recording", () => {
		expect(normalizeTypingTelemetry([activity(0)], 0)).toEqual([]);
	});
});

it("chooses depth from the duration of activity", () => {
	expect([1, 2, 6].map(resolveTypingZoomDepth)).toEqual([1, 2, 3]);
});
describe("buildTypingZoomSuggestions", () => {
	it("reports no-telemetry for an empty stream", () => {
		const result = buildTypingZoomSuggestions({ typingTelemetry: [], totalMs: 5000 });
		expect(result.status).toBe("no-telemetry");
	});

	it("averages the focus of consecutive active seconds", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000, 0.2), activity(2000, 0.6)],
			totalMs: 5000,
		});
		expect(result.suggestions).toMatchObject([
			{ start: 680, end: 3620, focus: { cx: 0.4, cy: 0.5 }, activeSeconds: 2 },
		]);
	});
	it("pads around the burst and enforces a minimum duration", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000)],
			totalMs: 10000,
		});
		expect(result.status).toBe("ok");
		const [zoom] = result.suggestions;

		expect(zoom.end - zoom.start).toBeGreaterThanOrEqual(900);
		expect(zoom.start).toBeLessThan(1000);
		expect(zoom.end).toBeGreaterThan(1200);
	});

	it("keeps disjoint later reservations from suppressing earlier typing", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000)],
			totalMs: 10000,
			reservedSpans: [{ start: 6000, end: 7000 }],
		});
		expect(result.suggestions[0]).toMatchObject({ start: 680, end: 2620 });
	});
	it.each([
		2000, 500,
	])("redistributes clipped padding at the end of a %i ms recording", (totalMs) => {
		const first = totalMs - 210;
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(first)],
			totalMs,
		});
		const zoom = result.suggestions[0];
		expect(zoom.end - zoom.start).toBe(Math.min(900, totalMs));
	});
	it("projects only the surviving fraction of a trimmed activity second", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(0), activity(1000), activity(4000)],
			clipRegions: [{ id: "clip", startMs: 500, endMs: 1750, sourceStartMs: 1500, speed: 2 }],
			totalMs: 1750,
			padBeforeMs: 0,
			padAfterMs: 0,
			minDurationMs: 0,
		});
		expect(result.suggestions).toMatchObject([{ start: 500, end: 750, activeSeconds: 1 }]);
	});
	it("separates bursts at cuts and scales activity to the clip speed", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000), activity(8000)],
			totalMs: 4000,
			clipRegions: [
				{ id: "a", startMs: 0, endMs: 2000, speed: 1 },
				{ id: "b", startMs: 2000, endMs: 4000, sourceStartMs: 8000, speed: 2 },
			],
		});
		expect(result.suggestions).toMatchObject([
			{ start: 680, end: 2000, activeSeconds: 1 },
			{ start: 2000, end: 3120, activeSeconds: 1 },
		]);
	});
	it("never exceeds the recording bounds", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(10)],
			totalMs: 2000,
		});
		const [zoom] = result.suggestions;
		expect(zoom.start).toBeGreaterThanOrEqual(0);
		expect(zoom.end).toBeLessThanOrEqual(2000);
	});

	it("merges nearby bursts into one continuous zoom", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000), activity(2200)],
			totalMs: 10000,
			mergeGapMs: 600,
		});
		expect(result.suggestions).toHaveLength(1);
		expect(result.suggestions[0].activeSeconds).toBe(2);
	});

	it("keeps bursts apart when the gap is large", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000), activity(6000)],
			totalMs: 10000,
			mergeGapMs: 600,
		});
		expect(result.suggestions).toHaveLength(2);
	});

	it("skips bursts that collide with reserved spans", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000)],
			totalMs: 10000,
			reservedSpans: [{ start: 500, end: 2500 }],
		});
		expect(result.status).toBe("no-slots");
	});

	it("returns suggestions in chronological order", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(6000), activity(1000)],
			totalMs: 10000,
		});
		const starts = result.suggestions.map((s) => s.start);
		expect([...starts].sort((a, b) => a - b)).toEqual(starts);
	});

	it("does not emit two zooms that overlap each other", () => {
		const result = buildTypingZoomSuggestions({
			typingTelemetry: [activity(1000), activity(3000)],
			totalMs: 10000,
		});
		for (let i = 1; i < result.suggestions.length; i += 1) {
			expect(result.suggestions[i].start).toBeGreaterThanOrEqual(
				result.suggestions[i - 1].end,
			);
		}
	});
});
