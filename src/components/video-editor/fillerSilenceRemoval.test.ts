import { describe, expect, it } from "vitest";
import { packClipSequence } from "./clipSequence";
import {
	DEFAULT_REMOVAL_OPTIONS,
	findRemovalRanges,
	isFillerWord,
	planSourceRangeRemoval,
	summarizeRemovalRanges,
} from "./fillerSilenceRemoval";
import type { CaptionCue, ClipRegion } from "./types";

function cue(words: Array<[string, number, number]>): CaptionCue {
	return {
		id: "cue",
		startMs: words[0][1],
		endMs: words[words.length - 1][2],
		text: words.map(([text]) => text).join(" "),
		words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })),
	};
}

function clip(overrides: Partial<ClipRegion> = {}): ClipRegion {
	return { id: "clip-1", startMs: 0, endMs: 10000, speed: 1, ...overrides };
}

function createIds() {
	let next = 2;
	return () => `clip-${next++}`;
}

describe("isFillerWord", () => {
	it("matches hesitation sounds and ignores real words", () => {
		for (const word of ["um", "Umm,", "uh", "UHH.", "erm", "hmm", "mm"]) {
			expect(isFillerWord(word, "en")).toBe(true);
		}
		for (const word of ["umbrella", "the", "hello", "mother", "error", "er", "ah", ""]) {
			expect(isFillerWord(word, "en")).toBe(false);
		}
	});
});

describe("findRemovalRanges", () => {
	it.each([
		["fr-CA", "Euh…"],
		["de", "Ähm,"],
		["ja", "えーと"],
		["en-US", "Umm,"],
	])("recognizes only the chosen speech language (%s)", (language, text) => {
		const words = cue([[text, 50, 200]]);
		expect(findRemovalRanges([words], { ...DEFAULT_REMOVAL_OPTIONS, language })).toEqual([
			{ startMs: 50, endMs: 200, kind: "filler" },
		]);
		expect(findRemovalRanges([words], { ...DEFAULT_REMOVAL_OPTIONS, language: "es" })).toEqual(
			[],
		);
	});

	it.each([
		"auto",
		"xx",
		"pt-BR",
		"de",
	])("keeps um as speech for %s while finding pauses", (language) => {
		const words = cue([
			["um", 0, 100],
			["go", 1100, 1300],
		]);
		expect(findRemovalRanges([words], { ...DEFAULT_REMOVAL_OPTIONS, language })).toEqual([
			{ startMs: 250, endMs: 950, kind: "silence" },
		]);
	});

	it("uses the original speech timings even while a translation is visible", () => {
		const active = cue([
			["um", 0, 100],
			["now", 200, 400],
		]);
		const translated = {
			...active,
			language: "en",
			alternates: [
				{
					language: "original",
					text: "euh",
					words: [{ text: "euh", startMs: 200, endMs: 400 }],
				},
			],
		};
		expect(
			findRemovalRanges([translated], { ...DEFAULT_REMOVAL_OPTIONS, language: "fr" }),
		).toEqual([{ startMs: 200, endMs: 400, kind: "filler" }]);
	});

	it("includes pauses at the threshold and keeps shorter pauses", () => {
		const words = cue([
			["a", 0, 100],
			["b", 1100, 1200],
			["c", 3200, 3500],
		]);
		expect(findRemovalRanges([words])).toHaveLength(2);
		expect(
			findRemovalRanges([words], { ...DEFAULT_REMOVAL_OPTIONS, minSilenceMs: 2000 }),
		).toEqual([{ startMs: 1350, endMs: 3050, kind: "silence" }]);
	});

	it("finds filler words between spoken words", () => {
		const ranges = findRemovalRanges(
			[
				cue([
					["so", 0, 200],
					["um", 250, 500],
					["this", 550, 800],
				]),
			],
			{ ...DEFAULT_REMOVAL_OPTIONS, language: "en" },
		);
		expect(ranges).toEqual([{ startMs: 250, endMs: 500, kind: "filler" }]);
	});

	it("cuts long pauses but leaves a short pause behind", () => {
		const ranges = findRemovalRanges([
			cue([
				["hello", 0, 500],
				["world", 3500, 4000],
			]),
		]);
		expect(ranges).toEqual([{ startMs: 650, endMs: 3350, kind: "silence" }]);
	});

	it("keeps pauses shorter than the threshold", () => {
		const ranges = findRemovalRanges([
			cue([
				["hello", 0, 500],
				["world", 1200, 1700],
			]),
		]);
		expect(ranges).toEqual([]);
	});

	it("reports a filler inside a long pause as its own detection", () => {
		const ranges = findRemovalRanges(
			[
				cue([
					["hello", 0, 500],
					["um", 1500, 1800],
					["world", 4000, 4500],
				]),
			],
			{ ...DEFAULT_REMOVAL_OPTIONS, language: "en" },
		);
		expect(ranges).toEqual([
			{ startMs: 650, endMs: 3850, kind: "silence" },
			{ startMs: 1500, endMs: 1800, kind: "filler" },
		]);
	});

	it("never cuts through a cue that has no word timings", () => {
		const untimed: CaptionCue = {
			id: "manual",
			startMs: 1000,
			endMs: 2000,
			text: "added by hand",
		};
		const ranges = findRemovalRanges([
			cue([
				["hello", 0, 500],
				["world", 3500, 4000],
			]),
			untimed,
		]);
		expect(ranges).toEqual([{ startMs: 2150, endMs: 3350, kind: "silence" }]);
	});

	it("keeps a retained filler out of the pause when fillers are not removed", () => {
		const ranges = findRemovalRanges(
			[
				cue([
					["a", 0, 100],
					["uh", 150, 300],
					["b", 5000, 5100],
				]),
			],
			{ ...DEFAULT_REMOVAL_OPTIONS, language: "en", removeFillers: false },
		);
		expect(ranges).toEqual([{ startMs: 450, endMs: 4850, kind: "silence" }]);
	});

	it("respects disabled categories and ignores cues without word timing", () => {
		const words = cue([
			["a", 0, 100],
			["uh", 150, 300],
			["b", 5000, 5100],
		]);
		const noFillers = findRemovalRanges([words], {
			...DEFAULT_REMOVAL_OPTIONS,
			language: "en",
			removeFillers: false,
		});
		expect(noFillers).toEqual([{ startMs: 450, endMs: 4850, kind: "silence" }]);
		const noSilences = findRemovalRanges([words], {
			...DEFAULT_REMOVAL_OPTIONS,
			language: "en",
			removeSilences: false,
		});
		expect(noSilences).toEqual([{ startMs: 150, endMs: 300, kind: "filler" }]);
		expect(findRemovalRanges([{ id: "x", startMs: 0, endMs: 1, text: "um" }])).toEqual([]);
	});
});

describe("summarizeRemovalRanges", () => {
	const ranges = [
		{ startMs: 500, endMs: 1500, kind: "silence" as const },
		{ startMs: 800, endMs: 900, kind: "filler" as const },
		{ startMs: 50000, endMs: 51000, kind: "silence" as const },
	];

	it("counts each detection once and ignores ranges outside the footage", () => {
		expect(summarizeRemovalRanges(ranges, [clip()])).toEqual({
			fillerCount: 1,
			silenceCount: 1,
			removedMs: 1000,
		});
	});

	it("reports timeline time for sped-up clips", () => {
		const summary = summarizeRemovalRanges(
			[{ startMs: 4000, endMs: 6000, kind: "silence" }],
			[clip({ endMs: 5000, speed: 2, sourceStartMs: 0 })],
		);
		expect(summary.removedMs).toBe(1000);
	});

	it("reports nothing once the footage is gone", () => {
		expect(summarizeRemovalRanges(ranges, [])).toEqual({
			fillerCount: 0,
			silenceCount: 0,
			removedMs: 0,
		});
	});
});

describe("repeated removal at 2x speed", () => {
	it("reports nothing left to cut after a cut that rounded at the boundary", () => {
		const clips = [clip({ endMs: 5000, speed: 2, sourceStartMs: 0 })];
		const ranges = [{ startMs: 4001, endMs: 6001, kind: "silence" as const }];
		const plan = planSourceRangeRemoval({ clipRegions: clips, ranges, createId: createIds() });
		expect(plan).not.toBeNull();
		const packed = packClipSequence(plan?.pieces ?? []);
		expect(summarizeRemovalRanges(ranges, packed)).toEqual({
			fillerCount: 0,
			silenceCount: 0,
			removedMs: 0,
		});
		expect(
			planSourceRangeRemoval({ clipRegions: packed, ranges, createId: createIds() }),
		).toBeNull();
	});
});

describe("findRemovalRanges overlap handling", () => {
	it("measures a pause from the latest word end when words overlap", () => {
		const ranges = findRemovalRanges([
			cue([
				["hi", 0, 3000],
				["a", 500, 600],
				["yo", 4100, 4500],
			]),
		]);
		expect(ranges).toEqual([{ startMs: 3150, endMs: 3950, kind: "silence" }]);
	});
});

describe("planSourceRangeRemoval", () => {
	it("returns null when nothing overlaps a clip", () => {
		expect(
			planSourceRangeRemoval({
				clipRegions: [clip({ endMs: 1000 })],
				ranges: [{ startMs: 5000, endMs: 6000, kind: "silence" }],
				createId: createIds(),
			}),
		).toBeNull();
		expect(
			planSourceRangeRemoval({ clipRegions: [clip()], ranges: [], createId: createIds() }),
		).toBeNull();
	});

	it("returns an empty sequence when every clip is cut out", () => {
		const plan = planSourceRangeRemoval({
			clipRegions: [clip({ startMs: 0, endMs: 250, sourceStartMs: 250 })],
			ranges: [{ startMs: 250, endMs: 500, kind: "filler" }],
			createId: createIds(),
		});
		expect(plan).toEqual({
			pieces: [],
			inheritedFrom: {},
			cuts: [{ startMs: 250, endMs: 500, kind: "filler" }],
		});
	});

	it("splits a clip around a removed range and packs without a gap", () => {
		const plan = planSourceRangeRemoval({
			clipRegions: [clip()],
			ranges: [{ startMs: 2000, endMs: 3000, kind: "silence" }],
			createId: createIds(),
		});
		expect(plan?.pieces).toMatchObject([
			{ id: "clip-1", startMs: 0, endMs: 2000, sourceStartMs: 0 },
			{ id: "clip-2", startMs: 3000, endMs: 10000, sourceStartMs: 3000 },
		]);
		expect(plan?.inheritedFrom).toEqual({ "clip-2": "clip-1" });
		const packed = packClipSequence(plan!.pieces);
		expect(packed[1]).toMatchObject({ startMs: 2000, endMs: 9000, sourceStartMs: 3000 });
	});

	it("trims clip edges and drops fully removed clips", () => {
		const plan = planSourceRangeRemoval({
			clipRegions: [
				clip({ endMs: 4000 }),
				clip({ id: "clip-9", startMs: 4000, endMs: 6000, sourceStartMs: 4000 }),
			],
			ranges: [
				{ startMs: 0, endMs: 500, kind: "filler" },
				{ startMs: 3500, endMs: 6000, kind: "silence" },
			],
			createId: createIds(),
		});
		expect(plan?.pieces).toMatchObject([
			{ id: "clip-1", startMs: 500, endMs: 3500, sourceStartMs: 500 },
		]);
	});

	it("maps source ranges through clip speed", () => {
		const plan = planSourceRangeRemoval({
			clipRegions: [clip({ endMs: 5000, speed: 2, sourceStartMs: 0 })],
			ranges: [{ startMs: 4000, endMs: 6000, kind: "silence" }],
			createId: createIds(),
		});
		expect(plan?.pieces).toMatchObject([
			{ id: "clip-1", startMs: 0, endMs: 2000, sourceStartMs: 0, speed: 2 },
			{ id: "clip-2", startMs: 3000, endMs: 5000, sourceStartMs: 6000, speed: 2 },
		]);
	});
});
