import { describe, expect, it } from "vitest";
import { requiresClipTimelineRendering } from "./clipTimeline";
import {
	buildClipDecodeRuns,
	computeVideoSegments,
	describeDecodeReads,
	segmentFrameCount,
	segmentSourceTime,
	sliceVideoSegmentsToFrameWindow,
	splitClipRunAtSourceGaps,
	splitVideoSegmentsBySpeed,
} from "./videoTimelineSegments";

describe("explicit clip export timeline", () => {
	it("preserves gaps and source in-points without starting another decode pass", () => {
		const runs = buildClipDecodeRuns([
			{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 3 },
			{ id: "b", startMs: 2000, endMs: 4000, sourceStartMs: 6000, speed: 3 },
		]);
		expect(runs).toEqual([
			[
				{ startSec: 0, endSec: 3, speed: 3, outputStartSec: 0, outputEndSec: 1 },
				{ startSec: 6, endSec: 12, speed: 3, outputStartSec: 2, outputEndSec: 4 },
			],
		]);
	});
	it("starts a new read where the source skips ahead instead of decoding the gap", () => {
		const [run] = buildClipDecodeRuns([
			{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1 },
			{ id: "b", startMs: 1000, endMs: 2000, sourceStartMs: 4000, speed: 1 },
			{ id: "c", startMs: 2000, endMs: 3000, sourceStartMs: 600_000, speed: 1 },
		]);
		expect(
			splitClipRunAtSourceGaps(run, 5).map((read) => read.map((segment) => segment.startSec)),
		).toEqual([[0, 4], [600]]);
		expect(describeDecodeReads(splitClipRunAtSourceGaps(run, 5), 5)).toEqual({
			segments: 3,
			reads: 2,
			seekedReads: 1,
			firstSourceStartSec: 0,
			furthestSourceEndSec: 601,
		});
	});
	it("starts a new source pass for reordered footage", () => {
		const runs = buildClipDecodeRuns([
			{ id: "b", startMs: 2000, endMs: 3000, sourceStartMs: 0, speed: 1 },
			{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 5000, speed: 1 },
		]);
		expect(runs.map((run) => run[0].startSec)).toEqual([5, 0]);
	});
	it.each([
		24, 30, 60, 59.94,
	])("uses a single %s fps grid across fractional-frame cuts", (fps) => {
		const clips = Array.from({ length: 100 }, (_, i) => ({
			id: `${i}`,
			startMs: i * 137,
			endMs: (i + 1) * 137,
			sourceStartMs: i * 411,
			speed: 3,
		}));
		const [segments] = buildClipDecodeRuns(clips);
		expect(segments.reduce((n, s) => n + segmentFrameCount(s, fps), 0)).toBe(
			Math.ceil(13.7 * fps),
		);
		for (const segment of segments) {
			for (let i = 0; i < segmentFrameCount(segment, fps); i++) {
				const source = segmentSourceTime(segment, i, fps);
				expect(source).toBeGreaterThanOrEqual(segment.startSec);
				expect(source).toBeLessThan(segment.endSec);
			}
		}
	});
	it("does not route positioned clips through a concatenating native path", () => {
		expect(requiresClipTimelineRendering(undefined)).toBe(false);
		expect(
			requiresClipTimelineRendering([{ id: "full", startMs: 0, endMs: 1000, speed: 1 }]),
		).toBe(false);
		expect(requiresClipTimelineRendering([])).toBe(true);
		expect(
			requiresClipTimelineRendering([{ id: "gap", startMs: 1000, endMs: 2000, speed: 1 }]),
		).toBe(true);
	});
});

describe("sample frame windows", () => {
	it("retains source timestamps across removed ranges and speed changes", () => {
		const segments = splitVideoSegmentsBySpeed(
			computeVideoSegments(60, [{ id: "cut", startMs: 10000, endMs: 20000 }]),
			[{ id: "fast", startMs: 20000, endMs: 40000, speed: 2 }],
		);
		const samples = sliceVideoSegmentsToFrameWindow(segments, 30, 285, 60);
		expect(samples.map((s) => segmentFrameCount(s, 30))).toEqual([15, 45]);
		expect(samples.map((s) => s.outputFrameStart)).toEqual([285, 300]);
		expect(segmentSourceTime(samples[0], 0, 30)).toBeCloseTo(9.5);
		expect(segmentSourceTime(samples[1], 0, 30)).toBeCloseTo(20);
		expect(segmentSourceTime(samples[1], 44, 30)).toBeCloseTo(20 + (44 * 2) / 30);
	});

	it.each([30, 59.94])("preserves fractional clip cuts at %s fps", (fps) => {
		const segments = buildClipDecodeRuns([
			{ id: "a", startMs: 0, endMs: 1370, sourceStartMs: 30000, speed: 3 },
			{ id: "b", startMs: 1370, endMs: 4000, sourceStartMs: 5000, speed: 0.5 },
		]).flat();
		const start = Math.floor(1.2 * fps);
		const count = Math.floor(1.5 * fps);
		const samples = sliceVideoSegmentsToFrameWindow(segments, fps, start, count);
		expect(samples.reduce((n, s) => n + segmentFrameCount(s, fps), 0)).toBe(count);
		for (const sample of samples) {
			const original = segments.find(
				(s) =>
					sample.outputStartSec! >= s.outputStartSec! &&
					sample.outputStartSec! < s.outputEndSec!,
			)!;
			const offset = sample.outputFrameStart! - Math.ceil(original.outputStartSec! * fps);
			for (let i = 0; i < segmentFrameCount(sample, fps); i++)
				expect(segmentSourceTime(sample, i, fps)).toBeCloseTo(
					segmentSourceTime(original, offset + i, fps),
				);
		}
	});
});

it("duplicates the held frame on the output grid and resumes at its source time", () => {
	const clips = [
		{
			id: "a",
			startMs: 0,
			endMs: 2500,
			sourceStartMs: 5000,
			speed: 2,
			freezeFrames: [{ id: "hold", offsetMs: 1000, durationMs: 500 }],
		},
	];
	const runs = buildClipDecodeRuns(clips);
	expect(runs).toHaveLength(1);
	const [before, hold, after] = runs[0];
	expect(segmentFrameCount(before, 30)).toBe(15);
	expect(segmentFrameCount(hold, 30)).toBe(15);
	expect(segmentSourceTime(hold, 14, 30)).toBe(6);
	expect(segmentSourceTime(after, 0, 30)).toBe(6);
	expect(after.endSec).toBe(9);
});

it("decodes to the original out-point after a rounded fast hold", () => {
	const segments = buildClipDecodeRuns([
		{
			id: "fast",
			startMs: 0,
			endMs: 1100,
			speed: 4,
			freezeFrames: [{ id: "h", offsetMs: 2, durationMs: 100 }],
		},
	]).flat();
	const last = segments[segments.length - 1];
	expect(last).toMatchObject({
		startSec: 0.002,
		endSec: 4,
		outputStartSec: 0.101,
		outputEndSec: 1.1,
	});
	expect(last.startSec + 0.999 * last.speed).toBeCloseTo(4, 8);
});

it.each([1001, 1003])("maps both sections exactly around a rounded hold at %i ms", (offsetMs) => {
	const [before, hold, after] = buildClipDecodeRuns([
		{
			id: "fast",
			startMs: 0,
			endMs: 1100,
			speed: 4,
			freezeFrames: [{ id: "h", offsetMs, durationMs: 100 }],
		},
	]).flat();
	expect(hold.startSec).toBe(offsetMs / 1000);
	expect(after.startSec).toBe(hold.startSec);
	expect(after.endSec).toBe(4);
	for (const segment of [before, after]) {
		if (segment.outputStartSec === undefined || segment.outputEndSec === undefined)
			throw new Error("Missing timeline bounds");
		expect(
			segment.startSec + (segment.outputEndSec - segment.outputStartSec) * segment.speed,
		).toBeCloseTo(segment.endSec, 9);
	}
});
