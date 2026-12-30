import { describe, expect, it } from "vitest";
import { rippleRegions } from "./clipSequence";
import {
	detectIdleRanges,
	mergeRanges,
	planIdleClipEdit,
	subtractRanges,
	type TimeRange,
} from "./idleClipEdit";
import {
	type ClipRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
} from "./types";

const SAMPLE_MS = 33;

/** 30 Hz samples; `positionAt` returns the cursor position for a time. */
function track(
	durationMs: number,
	positionAt: (timeMs: number) => [number, number],
	extra: CursorTelemetryPoint[] = [],
): CursorTelemetryPoint[] {
	const samples: CursorTelemetryPoint[] = [];
	for (let timeMs = SAMPLE_MS; timeMs <= durationMs; timeMs += SAMPLE_MS) {
		const [cx, cy] = positionAt(timeMs);
		samples.push({ timeMs, cx, cy, interactionType: "move" });
	}
	return [...samples, ...extra].sort((left, right) => left.timeMs - right.timeMs);
}

/** Moves continuously except inside the given still windows. */
function movingExcept(still: TimeRange[]) {
	return (timeMs: number): [number, number] => {
		const window = still.find((range) => timeMs >= range.startMs && timeMs <= range.endMs);
		const at = window ? window.startMs : timeMs;
		return [(at % 2000) / 2000, 0.5];
	};
}

function createIdFactory() {
	let next = 100;
	return () => `clip-${next++}`;
}

describe("detectIdleRanges", () => {
	it("returns nothing without usable telemetry", () => {
		expect(detectIdleRanges([])).toEqual([]);
		expect(detectIdleRanges([{ timeMs: 0, cx: 0.5, cy: 0.5 }])).toEqual([]);
	});

	it("finds a still stretch longer than the threshold and keeps a margin at each edge", () => {
		const samples = track(12_000, movingExcept([{ startMs: 4000, endMs: 9000 }]));
		const [range, ...rest] = detectIdleRanges(samples, { durationMs: 12_000 });
		expect(rest).toEqual([]);
		// Activity resumes on the first sample after 9000 ms.
		expect(range.startMs).toBeGreaterThanOrEqual(4500);
		expect(range.startMs).toBeLessThanOrEqual(4500 + SAMPLE_MS);
		expect(range.endMs).toBeGreaterThanOrEqual(9000 - 500);
		expect(range.endMs).toBeLessThanOrEqual(9000 - 500 + SAMPLE_MS);
	});

	it("ignores still stretches shorter than the threshold", () => {
		const samples = track(10_000, movingExcept([{ startMs: 3000, endMs: 5500 }]));
		expect(detectIdleRanges(samples, { durationMs: 10_000 })).toEqual([]);
		expect(detectIdleRanges(samples, { durationMs: 10_000, minIdleMs: 2000 })).toHaveLength(1);
	});

	it("treats clicks and visibility changes as activity even without movement", () => {
		const still = () => [0.5, 0.5] as [number, number];
		const click: CursorTelemetryPoint = {
			timeMs: 5000,
			cx: 0.5,
			cy: 0.5,
			interactionType: "click",
		};
		const hidden: CursorTelemetryPoint = {
			timeMs: 5000,
			cx: 0.5,
			cy: 0.5,
			cursorVisible: false,
		};
		const visible: CursorTelemetryPoint = { timeMs: 10, cx: 0.5, cy: 0.5, cursorVisible: true };
		for (const extra of [[click], [visible, hidden]]) {
			const ranges = detectIdleRanges(track(10_000, still, extra), {
				durationMs: 10_000,
				minIdleMs: 3000,
			});
			// Head runs from the recording start, tail to its end: no margin at those edges.
			expect(ranges).toEqual([
				{ startMs: 0, endMs: 4500 },
				{ startMs: 5500, endMs: 10_000 },
			]);
		}
	});

	it("ignores jitter below the movement threshold", () => {
		const samples = track(8000, (timeMs) => [0.5 + (timeMs % 2) * 0.0005, 0.5]);
		expect(detectIdleRanges(samples, { durationMs: 8000 })).toEqual([
			{ startMs: 0, endMs: 8000 },
		]);
	});

	it("recognizes a still portal cursor up to a visibility change only with coverage", () => {
		const position = { cx: 0.25, cy: 0.75 };
		const start = { ...position, timeMs: 0, cursorVisible: true };
		const end = { ...position, timeMs: 10_000, cursorVisible: false };
		const coverage = Array.from({ length: 19 }, (_, i) => ({
			...position,
			timeMs: (i + 1) * 500,
		}));
		expect(detectIdleRanges([start, ...coverage, end])).toEqual([{ startMs: 0, endMs: 9500 }]);
		expect(detectIdleRanges([start, end])).toEqual([]);
	});

	it("does not treat telemetry gaps or missing tails as idle", () => {
		const still = () => [0.5, 0.5] as [number, number];
		const before = track(4000, still);
		const after = track(4000, still).map((sample) => ({
			...sample,
			timeMs: sample.timeMs + 9000,
		}));
		const ranges = detectIdleRanges([...before, ...after], { durationMs: 30_000 });
		// Both sides of the gap are idle, but the gap itself and the untracked tail are not.
		expect(ranges).toEqual([
			{ startMs: 0, endMs: 3493 },
			{ startMs: 9533, endMs: 12_493 },
		]);
	});
});

describe("range helpers", () => {
	it("merges overlapping and touching ranges", () => {
		expect(
			mergeRanges([
				{ startMs: 5000, endMs: 6000 },
				{ startMs: 0, endMs: 1000 },
				{ startMs: 900, endMs: 2000 },
				{ startMs: 2000, endMs: 2500 },
				{ startMs: 3000, endMs: 3000 },
			]),
		).toEqual([
			{ startMs: 0, endMs: 2500 },
			{ startMs: 5000, endMs: 6000 },
		]);
	});

	it("subtracts excluded spans and drops tiny leftovers", () => {
		expect(
			subtractRanges(
				[{ startMs: 0, endMs: 10_000 }],
				[
					{ startMs: 2000, endMs: 3000 },
					{ startMs: 9900, endMs: 12_000 },
				],
			),
		).toEqual([
			{ startMs: 0, endMs: 2000 },
			{ startMs: 3000, endMs: 9900 },
		]);
		expect(
			subtractRanges([{ startMs: 0, endMs: 1000 }], [{ startMs: 100, endMs: 1000 }]),
		).toEqual([]);
	});
});

describe("planIdleClipEdit", () => {
	const clip: ClipRegion = { id: "clip-1", startMs: 0, endMs: 20_000, speed: 1 };

	it("speeds up idle pieces and keeps every source frame in order", () => {
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: [{ startMs: 5000, endMs: 13_000 }],
			mode: "speed",
			speed: 4,
			createId: createIdFactory(),
		});
		expect(plan?.idleCount).toBe(1);
		expect(plan?.clipRegions).toEqual([
			{ id: "clip-1", startMs: 0, endMs: 5000, sourceStartMs: 0, speed: 1 },
			{ id: "clip-100", startMs: 5000, endMs: 7000, sourceStartMs: 5000, speed: 4 },
			{ id: "clip-101", startMs: 7000, endMs: 14_000, sourceStartMs: 13_000, speed: 1 },
		]);
		const clips = plan?.clipRegions ?? [];
		for (let index = 1; index < clips.length; index++) {
			expect(getClipSourceStartMs(clips[index])).toBe(getClipSourceEndMs(clips[index - 1]));
		}
		expect(plan?.parentIds).toEqual({
			"clip-1": "clip-1",
			"clip-100": "clip-1",
			"clip-101": "clip-1",
		});
	});

	it.each([13_001, 13_002])("preserves the exact source boundary at %i ms", (endMs) => {
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: [{ startMs: 5000, endMs }],
			mode: "speed",
			speed: 4,
			createId: createIdFactory(),
		});
		const clips = plan?.clipRegions ?? [];
		expect(clips).toHaveLength(3);
		expect(getClipSourceEndMs(clips[1])).toBe(endMs);
		expect(getClipSourceStartMs(clips[2])).toBe(endMs);
		expect(getClipSourceEndMs(clips[2])).toBe(clip.endMs);
	});

	it("cuts idle pieces and ripples later footage", () => {
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: [
				{ startMs: 0, endMs: 4000 },
				{ startMs: 10_000, endMs: 12_000 },
			],
			mode: "cut",
			createId: createIdFactory(),
		});
		expect(plan?.idleCount).toBe(2);
		expect(plan?.clipRegions).toEqual([
			{ id: "clip-100", startMs: 0, endMs: 6000, sourceStartMs: 4000, speed: 1 },
			{ id: "clip-102", startMs: 6000, endMs: 14_000, sourceStartMs: 12_000, speed: 1 },
		]);
	});

	it("leaves clips the user already retimed untouched", () => {
		const clips: ClipRegion[] = [
			{ id: "a", startMs: 0, endMs: 5000, speed: 1 },
			{ id: "b", startMs: 5000, endMs: 7500, sourceStartMs: 5000, speed: 2 },
		];
		const plan = planIdleClipEdit({
			clipRegions: clips,
			idleRanges: [{ startMs: 6000, endMs: 9000 }],
			mode: "speed",
			createId: createIdFactory(),
		});
		expect(plan).toBeNull();
	});

	it("only touches the parts of trimmed clips that are still on the timeline", () => {
		const trimmed: ClipRegion = {
			id: "a",
			startMs: 0,
			endMs: 6000,
			sourceStartMs: 4000,
			speed: 1,
		};
		const plan = planIdleClipEdit({
			clipRegions: [trimmed],
			idleRanges: [{ startMs: 0, endMs: 7000 }],
			mode: "speed",
			speed: 4,
			createId: createIdFactory(),
		});
		expect(plan?.clipRegions).toEqual([
			{ id: "a", startMs: 0, endMs: 750, sourceStartMs: 4000, speed: 4 },
			{ id: "clip-100", startMs: 750, endMs: 3750, sourceStartMs: 7000, speed: 1 },
		]);
	});

	it("snaps idle pieces to clip edges instead of leaving slivers", () => {
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: [{ startMs: 100, endMs: 19_900 }],
			mode: "speed",
			speed: 4,
			createId: createIdFactory(),
		});
		expect(plan?.clipRegions).toEqual([
			{ id: "clip-1", startMs: 0, endMs: 5000, sourceStartMs: 0, speed: 4 },
		]);
	});

	it("never snaps an idle piece over excluded footage", () => {
		const excludedRanges = [
			{ startMs: 0, endMs: 100 },
			{ startMs: 19_900, endMs: 20_000 },
		];
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: subtractRanges([{ startMs: 0, endMs: 20_000 }], excludedRanges),
			mode: "cut",
			excludedRanges,
			createId: createIdFactory(),
		});
		expect(plan?.clipRegions).toEqual([
			{ id: "clip-1", startMs: 0, endMs: 100, sourceStartMs: 0, speed: 1 },
			{ id: "clip-101", startMs: 100, endMs: 200, sourceStartMs: 19_900, speed: 1 },
		]);
	});

	it("distinguishes no detected idle time from a cut that would remove all footage", () => {
		const createId = createIdFactory();
		expect(
			planIdleClipEdit({ clipRegions: [clip], idleRanges: [], mode: "speed", createId }),
		).toBeNull();
		expect(
			planIdleClipEdit({
				clipRegions: [clip],
				idleRanges: [{ startMs: 0, endMs: 20_000 }],
				mode: "cut",
				createId,
			}),
		).toMatchObject({ clipRegions: [], idleCount: 1 });
	});

	it("produces split clips that let existing effects ripple with the footage", () => {
		const plan = planIdleClipEdit({
			clipRegions: [clip],
			idleRanges: [{ startMs: 5000, endMs: 13_000 }],
			mode: "speed",
			speed: 4,
			createId: createIdFactory(),
		});
		if (!plan) throw new Error("expected a plan");
		const zooms = [{ id: "zoom-1", startMs: 14_000, endMs: 16_000 }];
		expect(rippleRegions(zooms, plan.splitClips, plan.clipRegions)).toEqual([
			{ id: "zoom-1", startMs: 8000, endMs: 10_000 },
		]);
	});
});
