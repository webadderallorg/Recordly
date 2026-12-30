import { describe, expect, it } from "vitest";
import {
	closeClipGaps,
	mapClipSequenceTime,
	packClipSequence,
	reorderClipSequence,
	rippleRegionAnchors,
	rippleRegions,
} from "./clipSequence";
import { changeClipSpan } from "./clipSpanChange";

const clips = [
	{ id: "a", startMs: 0, endMs: 2800, speed: 1 },
	{ id: "b", startMs: 2800, endMs: 6000, speed: 1 },
];
describe("contiguous clip sequence", () => {
	it("a trim keeps both sides of the cut at 2.8s while changing the source in-point", () => {
		const next = closeClipGaps([clips[0], changeClipSpan(clips[1], 3500, 6000, 6000)]);
		expect(next[0].endMs).toBe(2800);
		expect(next[1]).toMatchObject({ startMs: 2800, endMs: 5300, sourceStartMs: 3500 });
		expect(rippleRegions([{ startMs: 4000, endMs: 5000 }], clips, next)).toEqual([
			{ startMs: 3300, endMs: 4300 },
		]);
	});
	it("deleting footage ripples the remaining footage and connected effects", () => {
		const next = closeClipGaps([clips[1]]);
		expect(next[0]).toMatchObject({ startMs: 0, endMs: 3200, sourceStartMs: 2800 });
		expect(
			rippleRegions(
				[
					{ startMs: 500, endMs: 2000 },
					{ startMs: 3000, endMs: 4000 },
				],
				clips,
				next,
			),
		).toEqual([{ startMs: 200, endMs: 1200 }]);
	});
	it("slowing a clip pushes the next clip without overwriting its source", () => {
		const next = closeClipGaps([{ ...clips[0], speed: 0.5, endMs: 5600 }, clips[1]]);
		expect(next[1]).toMatchObject({ startMs: 5600, endMs: 8800, sourceStartMs: 2800 });
	});
	it("reordering preserves source in-points and closes every gap", () => {
		const next = closeClipGaps([
			clips[0],
			{ ...clips[1], sourceStartMs: 2800, startMs: -3200, endMs: 0 },
		]);
		expect(next.map((c) => [c.id, c.startMs, c.endMs, c.sourceStartMs])).toEqual([
			["b", 0, 3200, 2800],
			["a", 3200, 6000, 0],
		]);
	});
});

describe("connected sequence content", () => {
	it.each([2, 4, 8, 16])("retains imported audio at fractional %sx anchors", (speed) => {
		const before = [{ id: "a", startMs: 0, endMs: 6000, speed: 1 }];
		const after = [{ ...before[0], speed, endMs: 6000 / speed }];
		const audio = [{ id: "music", startMs: 1001, endMs: 5501, volume: 0.7 }];
		expect(rippleRegionAnchors(audio, before, after)).toEqual([
			{
				...audio[0],
				startMs: Math.round(1001 / speed),
				endMs: Math.round(1001 / speed) + 4500,
			},
		]);
	});
	it("preserves independently timed audio duration across a legacy gap", () => {
		const before = [clips[0], { ...clips[1], startMs: 3500, endMs: 6700 }];
		const after = closeClipGaps(before);
		expect(rippleRegionAnchors([{ startMs: 2000, endMs: 7000 }], before, after)).toEqual([
			{ startMs: 2000, endMs: 7000 },
		]);
		expect(mapClipSequenceTime(7200, before, after)).toBe(6500);
	});
	it("retains music anchored to deleted footage at the surviving cut", () => {
		const after = closeClipGaps([clips[1]]);
		expect(rippleRegionAnchors([{ startMs: 1000, endMs: 5000 }], clips, after)).toEqual([
			{ startMs: 0, endMs: 4000 },
		]);
	});
	it("preserves only the original footage when an effect's clips are reversed", () => {
		const after = closeClipGaps([
			{ ...clips[1], sourceStartMs: 2800, startMs: -3200, endMs: 0 },
			clips[0],
		]);
		expect(
			rippleRegions([{ id: "annotation", startMs: 2000, endMs: 4000 }], clips, after),
		).toEqual([
			{ id: "annotation", startMs: 0, endMs: 1200 },
			{ id: "annotation-part-1", startMs: 5200, endMs: 6000 },
		]);
	});
	it("keeps an inserted clip free of effects that spanned its new neighbors", () => {
		const before = [
			{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
			{ id: "b", startMs: 1000, endMs: 2000, speed: 1 },
			{ id: "c", startMs: 2000, endMs: 3000, speed: 1 },
		];
		const after = reorderClipSequence(before, "c", 1);
		const effect = { id: "zoom", startMs: 500, endMs: 1500, depth: 2 };
		expect(rippleRegions([effect], before, after)).toEqual([
			{ ...effect, endMs: 1000 },
			{ ...effect, id: "zoom-part-1", startMs: 2000, endMs: 2500 },
		]);
		expect(effect).toEqual({ id: "zoom", startMs: 500, endMs: 1500, depth: 2 });
	});
	it("merges touching pieces after deleting footage instead of duplicating the effect", () => {
		const before = [
			{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
			{ id: "b", startMs: 1000, endMs: 2000, speed: 1 },
			{ id: "c", startMs: 2000, endMs: 3000, speed: 1 },
		];
		expect(
			rippleRegions(
				[{ id: "annotation", startMs: 500, endMs: 2500, content: "Keep" }],
				before,
				closeClipGaps([before[0], before[2]]),
			),
		).toEqual([{ id: "annotation", startMs: 500, endMs: 1500, content: "Keep" }]);
	});
	it("allocates distinct fragment IDs even when a saved region already uses the suffix", () => {
		const before = [
			{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
			{ id: "b", startMs: 1000, endMs: 2000, speed: 1 },
			{ id: "c", startMs: 2000, endMs: 3000, speed: 1 },
		];
		const after = reorderClipSequence(before, "c", 1);
		const regions = [
			{ id: "annotation", startMs: 500, endMs: 1500 },
			{ id: "annotation-part-1", startMs: 2100, endMs: 2200 },
		];
		const result = rippleRegions(regions, before, after);
		expect(result.map((region) => region.id)).toEqual([
			"annotation",
			"annotation-part-2",
			"annotation-part-1",
		]);
		expect(new Set(result.map((region) => region.id)).size).toBe(result.length);
		expect(rippleRegions(regions, before, after)).toEqual(result);
	});
	it("removes effects supported solely by deleted footage", () => {
		expect(
			rippleRegions([{ startMs: 0, endMs: 2000 }], clips, closeClipGaps([clips[1]])),
		).toEqual([]);
	});
});

describe("sequence insertion", () => {
	const threeClips = [
		{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
		{ id: "b", startMs: 1000, endMs: 3000, speed: 1 },
		{ id: "c", startMs: 3000, endMs: 6000, speed: 1 },
	];
	it("moves the first clip after the middle one without skipping to the end", () => {
		expect(reorderClipSequence(threeClips, "a", 1)).toEqual([
			{ ...threeClips[1], startMs: 0, endMs: 2000, sourceStartMs: 1000 },
			{ ...threeClips[0], startMs: 2000, endMs: 3000, sourceStartMs: 0 },
			threeClips[2],
		]);
	});
	it("moves a middle clip to the start while preserving source footage", () => {
		const reordered = reorderClipSequence(threeClips, "b", 0);
		expect(reordered.map((clip) => clip.id)).toEqual(["b", "a", "c"]);
		expect(reordered[0]).toMatchObject({ startMs: 0, endMs: 2000, sourceStartMs: 1000 });
	});
});

it("reveals footage on a clip's left edge without changing sequence order", () => {
	const before = [
		{ id: "a", startMs: 0, endMs: 2000, sourceStartMs: 0, speed: 1 },
		{ id: "b", startMs: 2000, endMs: 3000, sourceStartMs: 4000, speed: 1 },
	];
	const edited = [before[0], changeClipSpan(before[1], -1000, 3000, 6000)];
	const after = packClipSequence(edited);
	expect(after).toEqual([
		before[0],
		{ ...before[1], startMs: 2000, endMs: 6000, sourceStartMs: 1000 },
	]);
	expect(rippleRegions([{ startMs: 2200, endMs: 2600 }], before, after)).toEqual([
		{ startMs: 5200, endMs: 5600 },
	]);
});

it("merges contiguous tracked spans only when mask sample time and rate agree", () => {
	const mask = {
		id: "mask",
		startMs: 0,
		endMs: 6000,
		maskTrack: {
			offsetMs: 100,
			rate: 2,
			keys: [{ atMs: 0, dx: 0, dy: 0, width: 10, height: 10 }],
		},
	};
	expect(rippleRegions([mask], clips, clips)).toEqual([mask]);
	const cut = closeClipGaps([{ ...clips[0], endMs: 2400 }, clips[1]]);
	expect(rippleRegions([mask], clips, cut)).toMatchObject([
		{ startMs: 0, endMs: 2400, maskTrack: { offsetMs: 100, rate: 2 } },
		{ startMs: 2400, endMs: 5600, maskTrack: { offsetMs: 5700, rate: 2 } },
	]);
	const fast = closeClipGaps([clips[0], { ...clips[1], speed: 2, endMs: 4400 }]);
	expect(rippleRegions([mask], clips, fast)).toMatchObject([
		{ startMs: 0, endMs: 2800, maskTrack: { offsetMs: 100, rate: 2 } },
		{ startMs: 2800, endMs: 4400, maskTrack: { offsetMs: 5700, rate: 4 } },
	]);
});

it("keeps effects and audio anchors inside a retained hold", () => {
	const clip = {
		id: "a",
		startMs: 0,
		endMs: 6000,
		speed: 1,
		freezeFrames: [{ id: "hold", offsetMs: 1000, durationMs: 2000 }],
	};
	const effect = { startMs: 1500, endMs: 2000 };
	expect(rippleRegions([effect], [clip], [clip])).toEqual([effect]);
	const moved = { ...clip, startMs: 500, endMs: 6500 };
	expect(rippleRegionAnchors([effect], [clip], [moved])).toEqual([
		{ startMs: 2000, endMs: 2500 },
	]);
	const longer = {
		...clip,
		endMs: 7000,
		freezeFrames: [{ ...clip.freezeFrames[0], durationMs: 3000 }],
	};
	expect(mapClipSequenceTime(3000, [clip], [longer])).toBe(4000);
	expect(mapClipSequenceTime(1750, [clip], [longer])).toBe(1750);
});

it("preserves fractional source anchors just after a slow hold", () => {
	const hold = { id: "hold", offsetMs: 1000, durationMs: 2000 };
	const clip = { id: "clip", startMs: 0, endMs: 18000, speed: 0.25, freezeFrames: [hold] };
	const anchors = [{ startMs: 6001, endMs: 7000 }];
	expect(rippleRegionAnchors(anchors, [clip], [clip])).toEqual(anchors);
	expect(
		rippleRegionAnchors(
			anchors,
			[clip],
			[{ ...clip, endMs: 19000, freezeFrames: [{ ...hold, durationMs: 3000 }] }],
		),
	).toEqual([{ startMs: 7001, endMs: 8000 }]);
});

it.each([
	1000, 4000,
])("keeps an effect on its original footage when extending a clip with a hold at %i", (offsetMs) => {
	const clip = {
		id: "a",
		startMs: 0,
		endMs: 5000,
		speed: 1,
		freezeFrames: [{ id: "hold", offsetMs, durationMs: 1000 }],
	};
	const extended = changeClipSpan(clip, 0, 7000, 8000);
	expect(extended.endMs).toBe(7000);
	const effect = { startMs: 3500, endMs: 5000 };
	expect(rippleRegions([effect], [clip], [extended])).toEqual([effect]);
});

it("keeps an animated annotation continuous from held footage into a gap", () => {
	const first = { id: "a", startMs: 0, endMs: 1000, speed: 1 };
	const second = { id: "b", startMs: 2000, endMs: 3000, speed: 1 };
	const held = {
		...first,
		endMs: 1500,
		freezeFrames: [{ id: "f", offsetMs: 500, durationMs: 500 }],
	};
	const key = { atMs: 0, dx: 0, dy: 0, rotation: 0, scale: 1, opacity: 1 };
	const annotation = {
		id: "title",
		startMs: 900,
		endMs: 1900,
		motion: {
			anchor: "overlay" as const,
			trigger: "start" as const,
			easing: "smooth" as const,
			keys: [key, { ...key, atMs: 1000, dx: 30 }],
		},
	};
	const before = [first, second];
	const after = [held, second];
	const updated = rippleRegions([annotation], before, after, true);
	expect(updated).toEqual([{ ...annotation, startMs: 1400 }]);
	expect(rippleRegions(updated, after, before, true)).toEqual([annotation]);
	expect(rippleRegions([{ startMs: 900, endMs: 1000 }], before, after, true)).toEqual([
		{ startMs: 1400, endMs: 1500 },
	]);
});

it("keeps a gap start fixed while the covered footage follows a hold", () => {
	const first = { id: "a", startMs: 0, endMs: 1000, speed: 1 };
	const second = { id: "b", startMs: 2000, endMs: 3000, speed: 1 };
	const held = {
		...second,
		endMs: 4000,
		freezeFrames: [{ id: "hold", offsetMs: 200, durationMs: 1000 }],
	};
	const before = [first, second];
	const after = [first, held];
	const annotation = { id: "label", startMs: 1500, endMs: 2700 };
	const gap = { id: "gap", startMs: 1100, endMs: 2000 };
	const updated = rippleRegions([gap, annotation], before, after, true);
	expect(updated).toEqual([gap, { ...annotation, endMs: 3700 }]);
	expect(rippleRegions(updated, after, before, true)).toEqual([gap, annotation]);
	expect(rippleRegionAnchors([annotation], before, after, true)).toEqual([annotation]);
});

it("anchors the mask clock to the gap start when its footage freezes", () => {
	const clip = { id: "a", startMs: 2000, endMs: 3000, speed: 1 };
	const held = {
		...clip,
		endMs: 4000,
		freezeFrames: [{ id: "hold", offsetMs: 200, durationMs: 1000 }],
	};
	const mask = {
		id: "mask",
		startMs: 1500,
		endMs: 2700,
		maskTrack: { offsetMs: 100, rate: 1, keys: [] },
	};
	const updated = rippleRegions([mask], [clip], [held], true);
	expect(updated).toEqual([
		{
			...mask,
			endMs: 3700,
			maskTrack: { ...mask.maskTrack, holds: [{ startMs: 700, endMs: 1700 }] },
		},
	]);
	expect(rippleRegions(updated, [held], [clip], true)).toEqual([mask]);
});
