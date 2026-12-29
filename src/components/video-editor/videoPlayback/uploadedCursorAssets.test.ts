import { describe, expect, it } from "vitest";
import { invertCursorPixelData } from "./cursorAssetRasterization";
import { hasBakedCursorShadow } from "./cursorRenderConfig";
import { cursorSetAssets, getCursorStyleSizeMultiplier } from "./uploadedCursorAssets";

describe("Windows 11 cursor assets", () => {
	it.each([
		["arrow", 10, 7],
		["pointer", 14.6156, 6.25977],
		["resize-ew", 16.25, 15.6324],
		["resize-ns", 15.5, 15.92855],
		["not-allowed", 16, 16],
		["move", 16.25, 16.25],
		["resize-nwse", 15.77815, 15.77815],
		["resize-nesw", 15.77815, 15.77815],
	] as const)("preserves the %s artwork hotspot", (key, x, y) => {
		const asset = cursorSetAssets.windows11[key];
		expect(asset?.preserveCanvas).toBe(true);
		expect(asset?.fallbackAnchor.x).toBeCloseTo(x / 32, 8);
		expect(asset?.fallbackAnchor.y).toBeCloseTo(y / 32, 8);
	});

	it("normalizes the Windows cursor set from the measured arrow pixel height", () => {
		expect(getCursorStyleSizeMultiplier("windows11")).toBeCloseTo(512 / 304, 8);
	});
});

describe("original cursor shadows", () => {
	it("keeps the baked Golden Gate arrow/hand/text shadows without losing the clean crosshair shadow", () => {
		for (const style of ["tahoe", "tahoe-inverted"] as const) {
			for (const key of [
				"arrow",
				"pointer",
				"text",
				"open-hand",
				"closed-hand",
				"resize-ew",
				"resize-ns",
				"not-allowed",
			] as const) {
				expect(hasBakedCursorShadow(style, cursorSetAssets.tahoe[key])).toBe(true);
			}
			expect(hasBakedCursorShadow(style, cursorSetAssets.tahoe.crosshair)).toBe(false);
		}
	});
	it("retains procedural shadows for unshadowed Windows and outline artwork", () => {
		expect(hasBakedCursorShadow("windows11", cursorSetAssets.windows11.arrow)).toBe(false);
		expect(hasBakedCursorShadow("bold-outline")).toBe(false);
	});
});

it("inverts visible body pixels without turning baked black alpha shadows into white halos", () => {
	const pixels = new Uint8ClampedArray([
		0, 0, 0, 70, 0, 0, 0, 255, 255, 255, 255, 128, 30, 40, 50, 0,
	]);
	invertCursorPixelData(pixels, true);
	expect([...pixels]).toEqual([0, 0, 0, 70, 255, 255, 255, 255, 0, 0, 0, 128, 30, 40, 50, 0]);
	const cleanOutline = new Uint8ClampedArray([0, 0, 0, 70]);
	invertCursorPixelData(cleanOutline, false);
	expect([...cleanOutline]).toEqual([255, 255, 255, 70]);
});
