import { describe, expect, it } from "vitest";
import { createCustomGradient, parseCustomGradient } from "./customGradients";
import { extractFramePalette, randomFrameGradient, sampleVideoFrame } from "./frameGradient";

function frame(parts: Array<[number[], number]>) {
	const pixels: number[] = [];
	for (const [[r, g, b, a = 255], count] of parts)
		for (let i = 0; i < count; i++) pixels.push(r, g, b, a);
	return new Uint8ClampedArray(pixels);
}

describe("extractFramePalette", () => {
	it("returns the dominant colors, most common first", () => {
		const palette = extractFramePalette(
			frame([
				[[240, 240, 240], 600],
				[[20, 40, 200], 300],
				[[220, 30, 30], 100],
			]),
		);
		expect(palette).toEqual(["#f0f0f0", "#1428c8", "#dc1e1e"]);
	});

	it("merges near-identical shades into one color", () => {
		const palette = extractFramePalette(
			frame([
				[[100, 100, 100], 500],
				[[104, 100, 98], 400],
				[[10, 200, 10], 100],
			]),
		);
		expect(palette).toHaveLength(2);
	});

	it("drops accent colors under 3% of the frame but keeps larger ones", () => {
		const small = extractFramePalette(
			frame([
				[[255, 255, 255], 980],
				[[255, 0, 0], 20],
			]),
		);
		expect(small).toEqual(["#ffffff"]);
		const large = extractFramePalette(
			frame([
				[[255, 255, 255], 900],
				[[255, 0, 0], 100],
			]),
		);
		expect(large).toEqual(["#ffffff", "#ff0000"]);
	});

	it("ignores transparent pixels and handles empty input", () => {
		expect(extractFramePalette(new Uint8ClampedArray())).toEqual([]);
		expect(extractFramePalette(frame([[[0, 0, 0, 0], 50]]))).toEqual([]);
	});

	it("handles an all-black frame", () => {
		expect(extractFramePalette(frame([[[0, 0, 0], 100]]))).toEqual(["#000000"]);
	});

	it("keeps a color split into many small shades that together pass 3%", () => {
		// 8 red shades of 26 pixels (2% each, 16% together) beside 1088 white pixels.
		const reds: Array<[number[], number]> = [];
		for (const r of [191, 207])
			for (const g of [31, 47]) for (const b of [31, 47]) reds.push([[r, g, b], 26]);
		const palette = extractFramePalette(frame([[[255, 255, 255], 1088], ...reds]));
		expect(palette).toEqual(["#ffffff", "#c72727"]);
	});
});

describe("randomFrameGradient", () => {
	const palette = ["#112233", "#445566", "#778899", "#aabbcc"];
	const sequence = (values: number[]) => {
		let index = 0;
		return () => values[index++ % values.length];
	};

	it("returns null for an empty palette", () => {
		expect(randomFrameGradient([])).toBeNull();
	});

	it("gives a one-color palette a lighter partner", () => {
		const gradient = randomFrameGradient(["#000000"], () => 0);
		expect(gradient?.colors).toHaveLength(2);
		expect(gradient?.colors).toContain("#000000");
		expect(gradient?.colors).toContain("#666666");
	});

	it("gives a white or near-white color a darker partner so the stops differ", () => {
		expect(randomFrameGradient(["#ffffff"], () => 0)?.colors.sort()).toEqual([
			"#999999",
			"#ffffff",
		]);
		expect(randomFrameGradient(["#f0f0f0"], () => 0)?.colors.sort()).toEqual([
			"#909090",
			"#f0f0f0",
		]);
	});

	it("uses only palette colors, 2 to 5 of them, and a valid angle", () => {
		for (let seed = 0; seed < 50; seed++) {
			const random = sequence([seed / 50, ((seed * 7) % 50) / 50, ((seed * 13) % 50) / 50]);
			const gradient = randomFrameGradient(palette, random);
			expect(gradient).not.toBeNull();
			expect(gradient?.colors.length).toBeGreaterThanOrEqual(2);
			expect(gradient?.colors.length).toBeLessThanOrEqual(palette.length);
			expect(gradient?.colors.every((color) => palette.includes(color))).toBe(true);
			expect(gradient?.angle).toBeGreaterThanOrEqual(0);
			expect(gradient?.angle).toBeLessThan(360);
		}
	});

	it("produces a gradient the custom gradient parser accepts", () => {
		const gradient = randomFrameGradient(palette, sequence([0.3, 0.6, 0.9]));
		expect(gradient).not.toBeNull();
		if (gradient) expect(parseCustomGradient(createCustomGradient(gradient))).toEqual(gradient);
	});
});

it("does not sample the last decoded frame during timeline gaps or seeks", () => {
	const video = {
		readyState: 4,
		videoWidth: 1280,
		videoHeight: 720,
		seeking: false,
	} as HTMLVideoElement;
	const clips = [{ id: "clip", startMs: 500, endMs: 1000, sourceStartMs: 0, speed: 1 }];
	expect(sampleVideoFrame(video, 250, clips)).toBeNull();
	expect(
		sampleVideoFrame({ ...video, seeking: true } as HTMLVideoElement, 750, clips),
	).toBeNull();
});
