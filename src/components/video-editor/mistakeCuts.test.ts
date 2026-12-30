import { describe, expect, it } from "vitest";
import { packClipSequence, rippleRegions } from "./clipSequence";
import {
	buildMistakeCutRanges,
	clampRegionsToEnd,
	getMistakeCutTimelineSpans,
	normalizeMistakeMarkers,
	planMistakeCuts,
} from "./mistakeCuts";
import { type ClipRegion, getClipSourceEndMs } from "./types";

const fullClip = (endMs: number): ClipRegion => ({ id: "clip-1", startMs: 0, endMs, speed: 1 });

function idFactory() {
	let next = 10;
	return () => `clip-${next++}`;
}

describe("normalizeMistakeMarkers", () => {
	it("keeps finite, non-negative, rounded, sorted and unique times", () => {
		expect(
			normalizeMistakeMarkers([
				{ timeMs: 9000.4 },
				{ timeMs: -20 },
				{ timeMs: Number.NaN },
				null,
				"x",
				4000,
				{ timeMs: 9000 },
			]),
		).toEqual([0, 4000, 9000]);
		expect(normalizeMistakeMarkers(undefined)).toEqual([]);
	});
});

describe("buildMistakeCutRanges", () => {
	it("suggests the lead before each marker, clamped to the clip start and merged", () => {
		expect(buildMistakeCutRanges([3000, 20000, 23000], [fullClip(60000)], 5000)).toEqual([
			{ startMs: 0, endMs: 3000 },
			{ startMs: 15000, endMs: 23000 },
		]);
	});

	it("clamps to the start of the clip that plays the marker", () => {
		const clips: ClipRegion[] = [
			{ id: "a", startMs: 0, endMs: 10000, speed: 1 },
			{ id: "b", startMs: 10000, endMs: 20000, sourceStartMs: 12000, speed: 1 },
		];
		expect(buildMistakeCutRanges([14000], clips, 5000)).toEqual([
			{ startMs: 12000, endMs: 14000 },
		]);
	});

	it("drops markers outside kept footage and markers whose cut was already applied", () => {
		const clip = fullClip(10000);
		expect(buildMistakeCutRanges([15000, 0], [clip])).toEqual([]);
		const plan = planMistakeCuts({
			clips: [clip],
			ranges: buildMistakeCutRanges([8000], [clip], 5000),
			createId: idFactory(),
		});
		expect(buildMistakeCutRanges([8000], packClipSequence(plan!.kept), 5000)).toEqual([]);
	});
});

describe("getMistakeCutTimelineSpans", () => {
	it("shows the short gap that will be dropped between nearby cuts", () => {
		const clips = [fullClip(20000)];
		const ranges = buildMistakeCutRanges([10000, 15050], clips);
		expect(getMistakeCutTimelineSpans(ranges, clips)).toEqual([
			{ startMs: 5000, endMs: 10000 },
			{ startMs: 10000, endMs: 10050 },
			{ startMs: 10050, endMs: 15050 },
		]);
	});

	it("maps source ranges through clip position and speed", () => {
		const clips: ClipRegion[] = [
			{ id: "a", startMs: 0, endMs: 4000, speed: 1 },
			{ id: "b", startMs: 4000, endMs: 9000, sourceStartMs: 10000, speed: 2 },
		];
		expect(
			getMistakeCutTimelineSpans(
				[
					{ startMs: 1000, endMs: 2000 },
					{ startMs: 14000, endMs: 18000 },
				],
				clips,
			),
		).toEqual([
			{ startMs: 1000, endMs: 2000 },
			{ startMs: 6000, endMs: 8000 },
		]);
	});
});

describe("planMistakeCuts", () => {
	it("removes ranges, keeps the original id on the first kept piece and repacks cleanly", () => {
		const plan = planMistakeCuts({
			clips: [{ ...fullClip(30000), muted: true }],
			ranges: [
				{ startMs: 5000, endMs: 10000 },
				{ startMs: 20000, endMs: 22000 },
			],
			createId: idFactory(),
		});
		expect(plan).not.toBeNull();
		const packed = packClipSequence(plan!.kept);
		expect(
			packed.map(({ id, startMs, endMs, sourceStartMs, muted }) => ({
				id,
				startMs,
				endMs,
				sourceStartMs,
				muted,
			})),
		).toEqual([
			{ id: "clip-1", startMs: 0, endMs: 5000, sourceStartMs: 0, muted: true },
			{ id: "clip-11", startMs: 5000, endMs: 15000, sourceStartMs: 10000, muted: true },
			{ id: "clip-13", startMs: 15000, endMs: 23000, sourceStartMs: 22000, muted: true },
		]);
		expect(plan!.inheritedIds).toEqual({ "clip-11": "clip-1", "clip-13": "clip-1" });
		// The in-place split covers the original timeline without gaps.
		expect(plan!.split.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
			[0, 5000],
			[5000, 10000],
			[10000, 20000],
			[20000, 22000],
			[22000, 30000],
		]);
	});

	it("lets effects follow their footage when rippled from the split", () => {
		const plan = planMistakeCuts({
			clips: [fullClip(30000)],
			ranges: [{ startMs: 5000, endMs: 10000 }],
			createId: idFactory(),
		})!;
		const next = packClipSequence(plan.kept);
		expect(
			rippleRegions([{ id: "zoom-1", startMs: 12000, endMs: 14000 }], plan.split, next),
		).toEqual([{ id: "zoom-1", startMs: 7000, endMs: 9000 }]);
	});

	it("respects clip speed and drops slivers shorter than the minimum", () => {
		const plan = planMistakeCuts({
			clips: [{ id: "fast", startMs: 0, endMs: 10000, speed: 2 }],
			ranges: [{ startMs: 50, endMs: 6000 }],
			createId: idFactory(),
		})!;
		expect(packClipSequence(plan.kept)).toEqual([
			{ id: "fast", startMs: 0, endMs: 7000, sourceStartMs: 6000, speed: 2 },
		]);
	});

	it("preserves the source out-point after a fractional-speed split", () => {
		const clips = [{ ...fullClip(10000), speed: 1.5 }];
		const markers = [8000, 15001];
		const ranges = buildMistakeCutRanges(markers, clips);
		const plan = planMistakeCuts({ clips, ranges, createId: idFactory() })!;
		const packed = packClipSequence(plan.kept);
		expect(packed.map(getClipSourceEndMs)).toEqual([3000, 15000]);
		expect(buildMistakeCutRanges(markers, packed)).toEqual([]);
	});

	it("returns null when nothing changes or nothing would remain", () => {
		const clip = fullClip(10000);
		expect(
			planMistakeCuts({
				clips: [clip],
				ranges: [{ startMs: 20000, endMs: 25000 }],
				createId: idFactory(),
			}),
		).toBeNull();
		expect(
			planMistakeCuts({
				clips: [clip],
				ranges: [{ startMs: 0, endMs: 10000 }],
				createId: idFactory(),
			}),
		).toBeNull();
	});
});

describe("clampRegionsToEnd", () => {
	it("trims audio that would run past the new timeline end in the same edit", () => {
		// 30 s clip, audio 0-30 s, mistake at 28 s: the cut removes 23-28 s.
		const plan = planMistakeCuts({
			clips: [fullClip(30_000)],
			ranges: [{ startMs: 23_000, endMs: 28_000 }],
			createId: idFactory(),
		});
		expect(plan).not.toBeNull();
		const next = packClipSequence(plan?.kept ?? []);
		const endMs = Math.max(...next.map((clip) => clip.endMs));
		expect(endMs).toBe(25_000);
		const audio = [
			{ id: "audio-1", startMs: 0, endMs: 30_000 },
			{ id: "audio-2", startMs: 2_000, endMs: 4_000 },
		];
		expect(clampRegionsToEnd(audio, endMs)).toEqual([
			{ id: "audio-1", startMs: 0, endMs: 25_000 },
			audio[1],
		]);
	});

	it("removes fully cut audio and normalizes a partial tail in the same edit", () => {
		expect(
			clampRegionsToEnd(
				[
					{ startMs: 24950, endMs: 27000 },
					{ startMs: 25000, endMs: 26000 },
					{ startMs: 26000, endMs: 27000 },
				],
				25000,
			),
		).toEqual([{ startMs: 24900, endMs: 25000 }]);
	});
});
