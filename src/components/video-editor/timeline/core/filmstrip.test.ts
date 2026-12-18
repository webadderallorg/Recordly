import { describe, expect, it } from "vitest";
import {
	filmstripKeyframeTolerance,
	filmstripRepresentativeTime,
	filmstripSampleTimes,
} from "./filmstrip";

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
