import { describe, expect, it } from "vitest";
import { changeClipSpan, changeClipSpeed } from "./clipSpanChange";
import { getClipSourceEndMs } from "./types";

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
