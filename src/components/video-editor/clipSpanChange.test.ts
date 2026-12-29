import { describe, expect, it } from "vitest";
import { packClipSequence } from "./clipSequence";
import { changeClipSpan, changeClipSpeed, clipResizeEndMs } from "./clipSpanChange";
import { normalizeProjectTimeline } from "./projectTimelineNormalization";
import { getClipFreezeTimelineSpans, getClipPlaybackSections, getClipSourceEndMs } from "./types";

describe("clip span changes", () => {
	const clip = { id: "clip", startMs: 1000, endMs: 4000, sourceStartMs: 3000, speed: 3 };
	it("moves footage without changing its source window", () => {
		expect(changeClipSpan(clip, 2000, 5000, 12000)).toEqual({
			...clip,
			startMs: 2000,
			endMs: 5000,
		});
	});
	it("advances the source in-point by the trimmed duration times speed", () => {
		expect(changeClipSpan(clip, 2000, 4000, 12000)).toEqual({
			...clip,
			startMs: 2000,
			sourceStartMs: 6000,
		});
	});
	it("does not extend beyond source EOF after a move", () => {
		const moved = changeClipSpan(clip, 2000, 5000, 12000);
		expect(changeClipSpan(moved, 2000, 6000, 12000)).toEqual(moved);
	});
	it("does not extend a moved clip before its source starts", () => {
		const moved = { ...clip, startMs: 2000, endMs: 6000, sourceStartMs: 0 };
		expect(changeClipSpan(moved, 1000, 6000, 12000)).toEqual(moved);
	});
});

it("does not reveal a neighboring recording when extending an imported clip", () => {
	const clip = {
		id: "imported",
		startMs: 0,
		endMs: 2000,
		sourceStartMs: 10000,
		sourceMinMs: 10000,
		sourceMaxMs: 12000,
		speed: 1,
	};
	expect(changeClipSpan(clip, -500, 2000, 20000)).toEqual(clip);
	expect(changeClipSpan(clip, 0, 2500, 20000)).toEqual(clip);
});

it.each([0, -1, NaN, Infinity])("uses normal speed when resizing corrupt speed %s", (speed) => {
	const result = changeClipSpan(
		{ id: "bad", startMs: 0, endMs: 3000, sourceStartMs: 0, speed },
		1000,
		3000,
		5000,
	);
	expect(result).toMatchObject({ startMs: 1000, endMs: 3000, sourceStartMs: 1000 });
});

it("keeps trims inside a split clip while media duration is unavailable", () => {
	const clip = { id: "tail", startMs: 11000, endMs: 12006, sourceStartMs: 11000, speed: 1 };
	expect(changeClipSpan(clip, 11000, 11750, 0).endMs).toBe(11750);
	expect(changeClipSpan(clip, 11000, 14000, 0).endMs).toBe(12006);
});
it("does not round a slow clip past its existing end without metadata", () => {
	const clip = { id: "slow", startMs: 0, endMs: 3002, speed: 0.25 };
	expect(changeClipSpan(clip, 0, 4000, 0).endMs).toBe(3002);
});
it("retains a half-speed tail without reading from the next recording", () => {
	const clip = { id: "slow", startMs: 0, endMs: 1000, speed: 0.5, sourceMaxMs: 500 };
	const result = changeClipSpan(clip, 999, 1000, 0);
	expect(result).toMatchObject({ startMs: 999, endMs: 1000, sourceStartMs: 499 });
	expect(getClipSourceEndMs(result)).toBe(500);
});
it("replaces a stale source out-point before changing speed", () => {
	const clip = { id: "cut", startMs: 0, endMs: 999, speed: 1, sourceEndMs: 1000 };
	const fast = changeClipSpeed(clip, 2);
	expect(getClipSourceEndMs(fast)).toBe(999);
	expect(changeClipSpeed(fast, 1).endMs).toBe(999);
	expect(changeClipSpeed(fast, 1)).not.toHaveProperty("sourceEndMs");
});

it("trims held footage without moving its source frame or extending the source out-point", () => {
	const clip = {
		id: "cut",
		startMs: 0,
		endMs: 2500,
		speed: 2,
		sourceStartMs: 5000,
		freezeFrames: [{ id: "hold", offsetMs: 1000, durationMs: 500 }],
	};
	const earlier = changeClipSpan(clip, 250, 2500, 9000);
	expect(earlier.freezeFrames?.[0].offsetMs).toBe(500);
	expect(getClipSourceEndMs(earlier)).toBe(9000);
	const later = changeClipSpan(clip, 1200, 2500, 9000);
	expect(later.freezeFrames).toBeUndefined();
	expect(later.sourceStartMs).toBe(6400);
	expect(getClipSourceEndMs(later)).toBe(9000);
	expect(changeClipSpeed(clip, 1).endMs).toBe(4500);
});

it("lets the end handle reveal the full source without scaling the hold", () => {
	const clip = {
		id: "a",
		startMs: 1000,
		endMs: 5500,
		speed: 2,
		sourceStartMs: 0,
		sourceMaxMs: 10000,
		freezeFrames: [{ id: "f", offsetMs: 2000, durationMs: 2000 }],
	};
	const end = clipResizeEndMs(clip, 12000);
	expect(end).toBe(8000);
	expect(getClipSourceEndMs(changeClipSpan(clip, clip.startMs, end, 12000))).toBe(10000);
});

it("reopens a trim ending on a hold without rounding the frame back at 3x", () => {
	const hold = { id: "h", offsetMs: 1000, durationMs: 500 };
	const trimmed = changeClipSpan(
		{ id: "clip", speed: 3, startMs: 0, endMs: 1500, freezeFrames: [hold] },
		0,
		833,
		3000,
	);
	const [clip] = normalizeProjectTimeline({ clipRegions: [trimmed] }).normalizedClipRegions;
	expect(getClipSourceEndMs(clip)).toBe(1000);
	expect(getClipPlaybackSections([clip])).toMatchObject([
		{ startMs: 0, endMs: 333, speed: 1000 / 333 },
		{ startMs: 333, endMs: 833, speed: 0, sourceStartMs: 1000 },
	]);
});

it.each([
	0, 8000,
])("keeps a leading hold when its 2x boundary rounds up (media duration %i)", (duration) => {
	const clip = changeClipSpeed(
		{
			id: "clip",
			startMs: 0,
			endMs: 10000,
			speed: 1,
			freezeFrames: [{ id: "h", offsetMs: 1001, durationMs: 2000 }],
		},
		2,
	);
	const trimmed = changeClipSpan(clip, 501, clip.endMs, duration);
	const [reopened] = normalizeProjectTimeline({ clipRegions: [trimmed] }).sequenceClips;
	expect(reopened.freezeFrames).toEqual([{ id: "h", offsetMs: 0, durationMs: 2000 }]);
	expect(getClipPlaybackSections([reopened])[0]).toMatchObject({
		startMs: 0,
		endMs: 2000,
		sourceStartMs: 1001,
		speed: 0,
	});
	expect(getClipSourceEndMs(reopened)).toBe(8000);
});

it.each([
	0.25, 0.75, 1.25, 1.5, 2, 3,
])("retains a terminal freeze after trimming the start and reopening at %ix", (speed) => {
	const clip = {
		id: "clip",
		startMs: 0,
		endMs: 6500,
		speed,
		freezeFrames: [{ id: "h", offsetMs: 1000, durationMs: 2000 }],
	};
	const [hold] = getClipFreezeTimelineSpans(clip);
	const terminal = changeClipSpan(clip, 0, hold.endMs, 18000);
	const trimmed = changeClipSpan(terminal, 101, terminal.endMs, 18000);
	expect(trimmed.startMs).toBe(101);
	const packed = packClipSequence([trimmed]);
	const [reopened] = normalizeProjectTimeline(
		JSON.parse(JSON.stringify({ clipRegions: packed })),
	).sequenceClips;
	expect(getClipSourceEndMs(reopened)).toBe(1000);
	expect(getClipFreezeTimelineSpans(reopened)).toMatchObject([
		{ id: "h", sourceMs: 1000, durationMs: 2000, endMs: reopened.endMs },
	]);
});
