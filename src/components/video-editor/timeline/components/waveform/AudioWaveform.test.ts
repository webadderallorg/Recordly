import { describe, expect, it } from "vitest";
import { findSilentRuns, findSilentSourceRanges } from "./AudioWaveform";

describe("findSilentRuns", () => {
	it("returns runs at least as long as the minimum", () => {
		const silent = [false, true, true, true, false, true, false, true, true, true, true];
		expect(findSilentRuns(silent, 3)).toEqual([
			[1, 4],
			[7, 11],
		]);
	});

	it("ignores short gaps between words", () => {
		expect(findSilentRuns([false, true, false, true, true, false], 3)).toEqual([]);
	});

	it("treats a fully silent track as one run", () => {
		expect(findSilentRuns(new Array(10).fill(true), 2)).toEqual([[0, 10]]);
	});
});

describe("findSilentSourceRanges", () => {
	it("finds silences in source time, independent of zoom", () => {
		// 10 buckets of 250 ms: 1.5 s of silence from 0.5 s, then a 0.5 s gap.
		const peaks = [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0.5, 0];
		expect(findSilentSourceRanges(peaks, 2500, 1000)).toEqual([[500, 2000]]);
	});

	it("keeps silences shorter than the minimum unshaded", () => {
		expect(findSilentSourceRanges([0.5, 0, 0, 0.5], 1000, 1000)).toEqual([]);
	});
});
