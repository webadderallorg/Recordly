import { describe, expect, it } from "vitest";
import { previewMatchesSource } from "./proxyMedia";

describe("preview proxy compatibility", () => {
	it("accepts a downscaled source with the same time and display aspect", () => {
		const original = { width: 3840, height: 2160, duration: 7200 };
		expect(previewMatchesSource(original, { width: 1280, height: 720, duration: 7200 })).toBe(
			true,
		);
	});

	it("allows an uneven source size to round to codec-safe dimensions", () => {
		expect(
			previewMatchesSource(
				{ width: 1217, height: 1951, duration: 17.73 },
				{ width: 448, height: 720, duration: 17.75 },
			),
		).toBe(true);
	});

	it("does not accept drift, truncation or a different display aspect", () => {
		const original = { width: 1920, height: 1080, duration: 900 };
		expect(previewMatchesSource(original, { width: 1280, height: 720, duration: 899.8 })).toBe(
			false,
		);
		expect(previewMatchesSource(original, { width: 720, height: 720, duration: 900 })).toBe(
			false,
		);
	});
});
