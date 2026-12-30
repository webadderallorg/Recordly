import { describe, expect, it } from "vitest";
import { CURSOR_MOTION_PRESETS } from "../cursorMotionPresets";
import type { ClipRegion, CursorTelemetryPoint } from "../types";
import {
	computeCursorFollowFocus,
	createCursorFollowCameraState,
} from "../videoPlayback/cursorFollowCamera";
import {
	computeRegionStrength,
	findDominantRegion,
	getZoomRegionTiming,
} from "../videoPlayback/zoomRegionUtils";
import { buildInteractionZoomSuggestions, CLICK_CLUSTER_MERGE_GAP_MS } from "./zoomSuggestionUtils";

function makeClick(
	timeMs: number,
	cx = 0.5,
	cy = 0.5,
	interactionType: CursorTelemetryPoint["interactionType"] = "click",
): CursorTelemetryPoint {
	return { timeMs, cx, cy, interactionType };
}

function makeMove(timeMs: number, cx = 0.5, cy = 0.5): CursorTelemetryPoint {
	return { timeMs, cx, cy, interactionType: "move" };
}

/** Wraps click samples with surrounding move events to mimic real mixed telemetry. */
function withMoves(clicks: CursorTelemetryPoint[], totalMs: number): CursorTelemetryPoint[] {
	return [makeMove(0), ...clicks, makeMove(totalMs)];
}

const TOTAL_MS = 30_000;
const motion = CURSOR_MOTION_PRESETS.focused;
const { zoomInEnd, zoomOutStart } = getZoomRegionTiming({ startMs: 0, endMs: 0 }, motion);
const exitMs = Math.ceil(-zoomOutStart);
const holdMs = motion.zoomInDurationMs + 500;
const leadInMs = Math.ceil(zoomInEnd) - 500;

function playbackRegion(
	suggestion: ReturnType<typeof buildInteractionZoomSuggestions>["suggestions"][number],
) {
	return {
		id: "auto-zoom",
		startMs: suggestion.start,
		endMs: suggestion.end,
		depth: 2 as const,
		focus: suggestion.focus,
	};
}

describe("auto zooms on edited clips", () => {
	function suggest(presses: CursorTelemetryPoint[], clips: ClipRegion[], totalMs: number) {
		return buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves(presses, 14018),
			clipRegions: clips,
			totalMs,
			motion,
		});
	}

	it("places retained recording clicks on a left-trimmed timeline instead of its end", () => {
		const clip = { id: "clip", startMs: 0, endMs: 3712, sourceStartMs: 5988, speed: 1 };
		const result = suggest(
			[
				makeClick(2000),
				makeClick(2050, 0.5, 0.5, "mouseup"),
				makeClick(8000, 0.6, 0.4),
				makeClick(8080, 0.6, 0.4, "mouseup"),
				makeClick(12000),
				makeClick(12050, 0.5, 0.5, "mouseup"),
			],
			[clip],
			3712,
		);
		expect(result).toEqual({
			status: "ok",
			suggestions: [
				expect.objectContaining({
					start: clip.endMs - (leadInMs + holdMs + exitMs),
					end: clip.endMs,
					focus: { cx: 0.6, cy: 0.4 },
				}),
			],
		});
	});

	it("recognizes a press at the final held source frame but excludes removed clicks", () => {
		const clip = {
			id: "a",
			startMs: 0,
			endMs: 7000,
			speed: 1,
			freezeFrames: [{ id: "hold", offsetMs: 4000, durationMs: 3000 }],
		};
		const clicks = (at: number) => [makeClick(at), makeClick(at + 100, 0.5, 0.5, "mouseup")];
		expect(suggest(clicks(4000), [clip], 7000).suggestions).toMatchObject([
			{ end: clip.endMs },
		]);
		const releasedAtHold = [makeClick(3900), makeClick(4000, 0.5, 0.5, "mouseup")];
		expect(suggest(releasedAtHold, [clip], 7000).suggestions[0].end).toBeLessThan(clip.endMs);
		const stillDown = buildInteractionZoomSuggestions({
			cursorTelemetry: [{ ...makeClick(4000), mouseButton: 1 }],
			clipRegions: [clip],
			totalMs: clip.endMs,
			motion,
		});
		expect(stillDown.suggestions).toMatchObject([{ end: clip.endMs }]);
		expect(suggest(clicks(4001), [clip], 7000).suggestions).toEqual([]);
		expect(
			suggest(clicks(4000), [{ ...clip, endMs: 4000, freezeFrames: [] }], 4000).suggestions,
		).toEqual([]);
	});

	it("excludes presses after a hold rounded to the clip end at high speed", () => {
		const clip = {
			id: "fast",
			startMs: 0,
			endMs: 4000,
			speed: 4,
			freezeFrames: [{ id: "hold", offsetMs: 11998, durationMs: 1000 }],
		};
		const presses = (at: number) => [makeClick(at), makeClick(at + 100, 0.5, 0.5, "mouseup")];
		expect(suggest(presses(11998), [clip], clip.endMs).suggestions).toMatchObject([
			{ end: clip.endMs },
		]);
		expect(suggest(presses(11999), [clip], clip.endMs).suggestions).toEqual([]);
	});

	it("projects presses after holds before adding zoom padding", () => {
		const result = suggest(
			[makeClick(8000), makeClick(8160, 0.5, 0.5, "mouseup")],
			[
				{
					id: "fast",
					startMs: 1000,
					endMs: 7000,
					sourceStartMs: 4000,
					speed: 2,
					freezeFrames: [{ id: "hold", offsetMs: 1000, durationMs: 2000 }],
				},
			],
			7000,
		);
		expect(result.suggestions).toMatchObject([
			{ start: 5000 - leadInMs, end: 5000 + holdMs + exitMs },
		]);
	});
	it("scales click and release times by clip speed before padding the timeline block", () => {
		const result = suggest(
			[makeClick(8000), makeClick(8160, 0.5, 0.5, "mouseup")],
			[{ id: "fast", startMs: 1000, endMs: 5000, sourceStartMs: 4000, speed: 2 }],
			5000,
		);
		expect(result.suggestions).toMatchObject([
			{ start: 3000 - leadInMs, end: 3000 + holdMs + exitMs },
		]);
	});

	it("projects reordered and duplicated source independently in timeline order", () => {
		const result = suggest(
			[
				makeClick(3000, 0.3),
				makeClick(3020, 0.3, 0.5, "mouseup"),
				makeClick(9000, 0.7),
				makeClick(9020, 0.7, 0.5, "mouseup"),
			],
			[
				{ id: "repeat", startMs: 4000, endMs: 6000, sourceStartMs: 8000, speed: 1 },
				{ id: "early", startMs: 2000, endMs: 4000, sourceStartMs: 2000, speed: 1 },
				{ id: "late", startMs: 0, endMs: 2000, sourceStartMs: 8000, speed: 1 },
			],
			6000,
		);
		expect(result.suggestions).toMatchObject([
			{ start: 0, end: 2000, focus: { cx: 0.7, cy: 0.5 } },
			{ start: 2000, end: 4000, focus: { cx: 0.3, cy: 0.5 } },
			{ start: 4000, end: 6000, focus: { cx: 0.7, cy: 0.5 } },
		]);
	});

	it("clips an ongoing hold to the kept source interval and keeps padding inside its clip", () => {
		const result = suggest(
			[
				{ ...makeClick(1000, 0.3), mouseButton: 1 },
				{ ...makeClick(7000, 0.8, 0.5, "mouseup"), mouseButton: 1 },
			],
			[{ id: "held", startMs: 2000, endMs: 5000, sourceStartMs: 3000, speed: 1 }],
			5000,
		);
		expect(result.suggestions).toMatchObject([
			{ start: 2000, end: 5000, focus: { cx: 0.3, cy: 0.5 } },
		]);
	});

	it("does not manufacture zooms from clicks or releases entirely outside the kept interval", () => {
		const result = suggest(
			[
				makeClick(1000),
				makeClick(3000, 0.5, 0.5, "mouseup"),
				makeClick(6000),
				makeClick(6050, 0.5, 0.5, "mouseup"),
			],
			[{ id: "kept", startMs: 0, endMs: 3000, sourceStartMs: 3000, speed: 1 }],
			3000,
		);
		expect(result).toEqual({ status: "no-interactions", suggestions: [] });
	});
});

describe("buildInteractionZoomSuggestions (click-cluster logic)", () => {
	function suggest(presses: CursorTelemetryPoint[], totalMs = TOTAL_MS) {
		return buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves(presses, totalMs),
			totalMs,
			motion,
		});
	}

	it("keeps one auto zoom active from down through a long drag and release", () => {
		const telemetry = [
			{ ...makeClick(2000, 0.2, 0.3), mouseButton: 1 as const },
			makeMove(8000, 0.5, 0.5),
			{ ...makeClick(14000, 0.8, 0.7, "mouseup"), mouseButton: 1 as const },
		];
		const [suggestion] = suggest(telemetry).suggestions;
		expect(suggestion).toMatchObject({
			start: 2000 - leadInMs,
			end: 14500 + exitMs,
			focus: { cx: 0.2, cy: 0.3 },
		});
		const region = playbackRegion(suggestion);
		expect(computeRegionStrength(region, 2000, motion)).toBeGreaterThan(0.95);
		for (const time of [2500, 5000, 8000, 12000, 14000, 14500]) {
			expect(computeRegionStrength(region, time, motion)).toBe(1);
		}
		expect(computeRegionStrength(region, 18000, motion)).toBe(0);
		const camera = createCursorFollowCameraState();
		computeCursorFollowFocus(
			camera,
			telemetry,
			5000,
			2,
			computeRegionStrength(region, 5000, motion),
			region.focus,
		);
		const focus = computeCursorFollowFocus(
			camera,
			telemetry,
			12000,
			2,
			computeRegionStrength(region, 12000, motion),
			region.focus,
		);
		expect(focus.cx).toBeGreaterThan(region.focus.cx);
		expect(focus.cy).toBeGreaterThan(region.focus.cy);
	});

	it.each(
		Object.values(CURSOR_MOTION_PRESETS),
	)("shifts both edges of a $label zoom 500 ms later without changing its length", (preset) => {
		const telemetry = withMoves(
			[
				makeClick(5000, 0.2, 0.3, "double-click"),
				makeClick(7300, 0.8, 0.7),
				makeClick(7380, 0.8, 0.7, "mouseup"),
			],
			TOTAL_MS,
		);
		const original = structuredClone(telemetry);
		const [suggestion] = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion: preset,
		}).suggestions;
		const region = playbackRegion(suggestion);
		const timing = getZoomRegionTiming(region, preset);
		const baseline = getZoomRegionTiming({ startMs: 0, endMs: 0 }, preset);
		const oldStart = Math.floor(5000 - baseline.zoomInEnd);
		const oldEnd = Math.ceil(7300 + preset.zoomInDurationMs - baseline.zoomOutStart);
		expect(region.startMs).toBe(oldStart + 500);
		expect(region.endMs - region.startMs).toBe(oldEnd - oldStart);
		expect(computeRegionStrength(region, 5000, preset)).toBeGreaterThan(0.95);
		const holdUntil = 7300 + preset.zoomInDurationMs + 500;
		expect(timing.zoomOutStart).toBeGreaterThanOrEqual(holdUntil);
		expect(timing.zoomOutStart).toBeLessThan(holdUntil + 1);
		for (const time of [5500, 7300, holdUntil]) {
			expect(computeRegionStrength(region, time, preset)).toBe(1);
		}
		expect(computeRegionStrength(region, holdUntil + 50, preset)).toBeLessThan(1);
		expect(suggestion.focus).toEqual({ cx: 0.2, cy: 0.3 });
		expect(telemetry).toEqual(original);
	});

	it.each([28700, 29800])("finishes the normal exit at the cut for a click at %i ms", (click) => {
		const [suggestion] = suggest([makeClick(click)]).suggestions;
		const region = playbackRegion(suggestion);
		const timing = getZoomRegionTiming(region, motion);
		expect(region.endMs).toBe(TOTAL_MS);
		expect(timing.zoomOutStart).toBeCloseTo(TOTAL_MS + zoomOutStart);
		expect(computeRegionStrength(region, TOTAL_MS - 100, motion)).toBeLessThan(0.1);
		expect(computeRegionStrength(region, TOTAL_MS, motion)).toBe(0);
	});

	it("moves only as far as the cut permits without shortening the zoom", () => {
		const oldEnd = 5000 + motion.zoomInDurationMs + exitMs;
		const [s] = suggest([makeClick(5000)], oldEnd + 120).suggestions;
		expect(s.start).toBe(5000 - Math.ceil(zoomInEnd) + 120);
		expect(s.end).toBe(oldEnd + 120);
	});

	it("keeps existing blocks intact when they occupy part of the lead-in or exit", () => {
		const reservedSpans = [
			{ start: 4000, end: 4500 },
			{ start: 6250, end: 6500 },
		];
		const [suggestion] = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves([makeClick(5000)], TOTAL_MS),
			totalMs: TOTAL_MS,
			motion,
			reservedSpans,
		}).suggestions;
		expect(suggestion).toMatchObject({ start: 4500, end: 6250 });
	});

	it("keeps neighboring click blocks separate and connects them after the hold", () => {
		const suggestions = suggest([
			makeClick(3000),
			makeClick(5600),
			makeClick(7600),
		]).suggestions;
		expect(suggestions).toHaveLength(2);
		const [first, second] = suggestions.map(playbackRegion);
		second.id = "next";
		expect(first.endMs).toBeLessThanOrEqual(second.startMs);
		const options = { ...motion, connectZooms: true };
		for (const time of [3500, 3000 + holdMs - 1]) {
			expect(findDominantRegion([first, second], time, options)).toMatchObject({
				strength: 1,
				zoomingOut: false,
				transition: null,
			});
		}
	});

	it("keeps stationary holds active too", () => {
		const result = suggest([makeClick(2000), makeClick(14000, 0.5, 0.5, "mouseup")]);
		expect(result.suggestions).toMatchObject([{ start: 2000 - leadInMs, end: 14500 + exitMs }]);
	});

	it("merges a click near the release of a long hold into the same interaction cluster", () => {
		const result = suggest([
			makeClick(2000),
			makeClick(12000, 0.5, 0.5, "mouseup"),
			makeClick(14000),
		]);
		expect(result.suggestions).toMatchObject([
			{ start: 2000 - leadInMs, end: 14000 + holdMs + exitMs },
		]);
	});

	it("does not let an unrelated button release shorten the hold", () => {
		const result = suggest([
			{ ...makeClick(2000), mouseButton: 1 },
			{ ...makeClick(4000, 0.5, 0.5, "right-click"), mouseButton: 2 },
			{ ...makeClick(4100, 0.5, 0.5, "mouseup"), mouseButton: 2 },
			{ ...makeClick(14000, 0.5, 0.5, "mouseup"), mouseButton: 1 },
		]);
		expect(result.suggestions).toMatchObject([{ start: 2000 - leadInMs, end: 14500 + exitMs }]);
	});

	it("extends a known held button without a release to the end of the recording", () => {
		expect(suggest([{ ...makeClick(2000), mouseButton: 1 }]).suggestions).toMatchObject([
			{ start: 2000 - Math.ceil(zoomInEnd), end: TOTAL_MS },
		]);
	});

	it("pairs each repeated click with its own release", () => {
		const result = suggest([
			makeClick(2000),
			makeClick(2050, 0.5, 0.5, "mouseup"),
			makeClick(10000),
			makeClick(18000, 0.5, 0.5, "mouseup"),
		]);
		expect(result.suggestions).toMatchObject([
			{ start: 2000 - leadInMs, end: 2000 + holdMs + exitMs },
			{ start: 10000 - leadInMs, end: 18500 + exitMs },
		]);
	});

	it("checks reserved spans against the whole hold, including its later portion", () => {
		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves(
				[makeClick(2000), makeClick(14000, 0.5, 0.5, "mouseup")],
				TOTAL_MS,
			),
			totalMs: TOTAL_MS,
			motion,
			reservedSpans: [{ start: 10000, end: 11000 }],
		});
		expect(result.status).toBe("no-slots");
	});
	it("uses both sides of an isolated click for the lead-in and delayed exit", () => {
		const telemetry = withMoves([makeClick(5_000)], TOTAL_MS);

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(1);

		const [s] = result.suggestions;
		expect(s.start).toBe(5000 - leadInMs);
		expect(s.end).toBe(5000 + holdMs + exitMs);
	});

	it("accepts a single explicit click sample without needing surrounding moves", () => {
		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: [makeClick(5_000)],
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(1);
	});

	it.each([
		"right-click",
		"middle-click",
	] as const)("accepts %s telemetry like a standard click", (interactionType) => {
		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves([makeClick(5_000, 0.5, 0.5, interactionType)], TOTAL_MS),
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(1);

		const [suggestion] = result.suggestions;
		expect(suggestion.start).toBe(5000 - leadInMs);
		expect(suggestion.end).toBe(5000 + holdMs + exitMs);
	});

	it("merges two clicks within 2500ms into one zoom track", () => {
		const telemetry = withMoves(
			[makeClick(4_000), makeClick(4_000 + CLICK_CLUSTER_MERGE_GAP_MS - 1)],
			TOTAL_MS,
		);

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(1);

		const [s] = result.suggestions;
		const lastClickMs = 4_000 + CLICK_CLUSTER_MERGE_GAP_MS - 1;
		expect(s.start).toBe(4000 - leadInMs);
		expect(s.end).toBe(lastClickMs + holdMs + exitMs);
	});

	it("splits two clicks more than 2500ms apart into separate zoom tracks", () => {
		const click1 = 3_000;
		const click2 = 3_000 + CLICK_CLUSTER_MERGE_GAP_MS + 1; // just outside the merge gap

		const telemetry = withMoves([makeClick(click1), makeClick(click2)], TOTAL_MS);

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(2);

		const [a, b] = result.suggestions;
		expect(a.start).toBe(click1 - leadInMs);
		expect(a.end).toBe(click1 + holdMs + exitMs);
		expect(b.start).toBeGreaterThanOrEqual(a.end);
		expect(b.end).toBe(click2 + holdMs + exitMs);
	});

	it("keeps adjacent cinematic zooms separate and shifts both together", () => {
		const preset = CURSOR_MOTION_PRESETS.smooth;
		const first = 5000;
		const next = first + CLICK_CLUSTER_MERGE_GAP_MS + 1;
		const { suggestions } = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves([makeClick(first), makeClick(next)], TOTAL_MS),
			totalMs: TOTAL_MS,
			motion: preset,
		});
		expect(suggestions).toHaveLength(2);
		expect(suggestions[0].end).toBe(suggestions[1].start);
		const timing = getZoomRegionTiming(playbackRegion(suggestions[1]), preset);
		expect(timing.zoomInEnd).toBeGreaterThan(next + 499);
		expect(timing.zoomInEnd).toBeLessThanOrEqual(next + 500);
	});

	it("chains multiple clicks: 3 in a row within 2500ms each become one track", () => {
		// click at 0, 2000, 4000 — each gap is 2000ms < 2500ms
		const telemetry = withMoves([makeClick(0), makeClick(2_000), makeClick(4_000)], TOTAL_MS);

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("ok");
		expect(result.suggestions).toHaveLength(1);

		const [s] = result.suggestions;
		expect(s.start).toBe(0);
		expect(s.end).toBe(4000 + motion.zoomInDurationMs + exitMs);
	});

	it("returns no-interactions when there are no click telemetry points", () => {
		// Move events only — no clicks
		const telemetry: CursorTelemetryPoint[] = [
			{ timeMs: 0, cx: 0.5, cy: 0.5, interactionType: "move" },
			{ timeMs: 1_000, cx: 0.5, cy: 0.5, interactionType: "move" },
			{ timeMs: 2_000, cx: 0.6, cy: 0.6, interactionType: "move" },
			{ timeMs: TOTAL_MS, cx: 0.6, cy: 0.6, interactionType: "move" },
		];

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("no-interactions");
		expect(result.suggestions).toHaveLength(0);
	});

	it("ignores dwell-derived click-like heuristics when there are no explicit clicks", () => {
		const telemetry: CursorTelemetryPoint[] = [
			makeMove(0, 0.5, 0.5),
			makeMove(200, 0.5005, 0.5005),
			makeMove(400, 0.5008, 0.5008),
			makeMove(600, 0.501, 0.501),
		];

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: telemetry,
			totalMs: TOTAL_MS,
			motion,
		});

		expect(result.status).toBe("no-interactions");
		expect(result.suggestions).toHaveLength(0);
	});

	it("skips clusters that overlap reserved spans", () => {
		const click = 5_000;

		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves([makeClick(click)], TOTAL_MS),
			totalMs: TOTAL_MS,
			motion,
			reservedSpans: [{ start: 4_000, end: 6_000 }], // overlaps the cluster window
		});

		expect(result.status).toBe("no-slots");
		expect(result.suggestions).toHaveLength(0);
	});

	it("clamps start to 0 and end to totalMs at video boundaries", () => {
		const result = buildInteractionZoomSuggestions({
			cursorTelemetry: withMoves([makeClick(200)], 1_000),
			totalMs: 1_000,
			motion,
		});

		expect(result.status).toBe("ok");
		const [s] = result.suggestions;
		expect(s.start).toBeGreaterThanOrEqual(0);
		expect(s.end).toBeLessThanOrEqual(1_000);
	});
});
