import { describe, expect, it } from "vitest";
import {
	getClipFreezeTimelineSpans,
	getClipPlaybackSections,
	getClipSourceStartMs,
} from "../../types";
import {
	displayHoldSpans,
	filmstripKeyframeTolerance,
	filmstripRepresentativeTime,
	filmstripSamples,
	timelineSourceSampler,
} from "./filmstrip";

function filmstripSampleTimes(...args: Parameters<typeof filmstripSamples>) {
	return filmstripSamples(...args).times;
}

describe("filmstrip source sampling", () => {
	it("samples a trimmed and sped-up clip in its original source", () => {
		expect(
			filmstripSampleTimes(
				{ start: 2000, end: 4000 },
				{ start: 10000, end: 14000 },
				{ start: 0, end: 6000 },
				2,
			),
		).toEqual([11000, 13000]);
	});
	it("only decodes the visible portion when zoomed or scrolled", () => {
		expect(
			filmstripSampleTimes(
				{ start: 2000, end: 4000 },
				{ start: 10000, end: 14000 },
				{ start: 3000, end: 4000 },
				2,
			),
		).toEqual([12500, 13500]);
	});
	it("does not sample offscreen or zero-duration clips", () => {
		expect(
			filmstripSampleTimes(
				{ start: 0, end: 1000 },
				{ start: 0, end: 1000 },
				{ start: 2000, end: 3000 },
				10,
			),
		).toEqual([]);
		expect(
			filmstripSampleTimes(
				{ start: 0, end: 0 },
				{ start: 0, end: 1000 },
				{ start: 0, end: 1000 },
				10,
			),
		).toEqual([]);
	});
});

describe("representative filmstrip sampling", () => {
	it("keeps moving tiles representative on both sides of a precise hold", () => {
		const span = { start: 1000, end: 25000 };
		const source = { start: 0, end: 18000 };
		const holds = [{ start: 8000, end: 14000, sourceMs: 8000 }];
		expect(filmstripSamples(span, source, span, 4, holds)).toEqual({
			times: [3000, 8000, 9000, 15000],
			toleranceMs: [1500, 0, 1000, 1500],
		});
		expect(filmstripSamples(span, source, { start: 8000, end: 20000 }, 2, holds)).toEqual({
			times: [8000, 10000],
			toleranceMs: [0, 1500],
		});
	});

	it("keeps precise centers when zoomed in or requesting a single thumbnail", () => {
		expect(filmstripKeyframeTolerance([1000])).toBe(0);
		expect(filmstripKeyframeTolerance([1000, 1150, 1300])).toBe(0);
		expect(filmstripRepresentativeTime(1000, 980, 0)).toBe(1000);
	});

	it("bounds approximation to each tile even on a trimmed sped-up source", () => {
		const times = filmstripSampleTimes(
			{ start: 0, end: 10000 },
			{ start: 6000, end: 26000 },
			{ start: 2000, end: 8000 },
			2,
		);
		expect(times).toEqual([13000, 19000]);
		const tolerance = filmstripKeyframeTolerance(times);
		expect(tolerance).toBe(1500);
		expect(filmstripRepresentativeTime(times[0], 11500, tolerance)).toBe(11500);
		expect(filmstripRepresentativeTime(times[0], 11499, tolerance)).toBe(13000);
		expect(filmstripRepresentativeTime(times[1], undefined, tolerance)).toBe(19000);
		expect(filmstripRepresentativeTime(times[1], 19001, tolerance)).toBe(19000);
		expect(filmstripKeyframeTolerance([30000, 90000])).toBe(2000);
	});
});

it("samples moving sections at their actual speed and repeats held frames", () => {
	const span = { start: 1000, end: 13000 };
	const source = { start: 500, end: 10500 };
	expect(filmstripSampleTimes(span, source, span, 4, [{ start: 4000, end: 6000 }])).toEqual([
		2000, 4500, 6000, 9000,
	]);
	expect(
		filmstripSampleTimes(span, source, { start: 5000, end: 7000 }, 3, [
			{ start: 4000, end: 6000 },
		]),
	).toEqual([4500, 4500, 4500]);
});

it("samples the precise held source timestamp even when the timeline rounds at 3x", () => {
	const span = { start: 0, end: 3000 },
		hold = { start: 333, end: 2333, sourceMs: 1000 };
	expect(filmstripSampleTimes(span, span, hold, 3, [hold])).toEqual([1000, 1000, 1000]);
});
it("keeps the waveform hold aligned after removing the clip gutter", () => {
	const holds = displayHoldSpans([{ start: 4000, end: 6000 }], 10000, 8800);
	expect(holds).toEqual([{ start: 3520, end: 5280 }]);
	const sample = timelineSourceSampler({ start: 100, end: 8900 }, { start: 0, end: 8000 }, holds);
	expect(sample(3620)).toBeCloseTo(4000);
	expect(sample(5380)).toBeCloseTo(4000);
});

it("resumes from the exact frame after a rounded 3x hold", () => {
	const span = { start: 0, end: 3000 };
	const hold = { start: 333, end: 2333, sourceMs: 1000 };
	expect(filmstripSampleTimes(span, span, { start: 2332, end: 2334 }, 1, [hold])).toEqual([1000]);
	const sample = timelineSourceSampler(span, span, [hold]);
	expect(sample(166.5)).toBeCloseTo(500);
	expect(sample(2666.5)).toBeCloseTo(2000);
});
it("matches playback around multiple rounded holds, including a waveform with gutters", () => {
	const clip = {
		id: "fast",
		startMs: 2000,
		endMs: 3300,
		sourceStartMs: 5000,
		speed: 4,
		freezeFrames: [
			{ id: "a", offsetMs: 1001, durationMs: 100 },
			{ id: "b", offsetMs: 2003, durationMs: 200 },
		],
	};
	const source = { start: 5000, end: 9000 };
	const holds = getClipFreezeTimelineSpans(clip).map((span) => ({
		start: span.startMs - clip.startMs,
		end: span.endMs - clip.startMs,
		sourceMs: span.sourceMs,
	}));
	const film = timelineSourceSampler({ start: 2000, end: 3300 }, source, holds);
	const waveform = timelineSourceSampler(
		{ start: 2130, end: 3170 },
		source,
		displayHoldSpans(holds, 1300, 1040),
	);
	for (const section of getClipPlaybackSections([clip])) {
		for (const t of [section.startMs, (section.startMs + section.endMs) / 2, section.endMs]) {
			const expected = getClipSourceStartMs(section) + (t - section.startMs) * section.speed;
			expect(film(t)).toBeCloseTo(expected, 7);
			expect(waveform(2130 + (t - 2000) * 0.8)).toBeCloseTo(expected, 7);
		}
	}
});
