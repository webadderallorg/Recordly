import { describe, expect, it } from "vitest";
import {
	getCursorViewportScale,
	getCursorZoomCompensation,
	normalizeCursorZoomScaling,
} from "./cursorScale";

describe("cursor preview/export scale", () => {
	it("preserves the same cursor-to-video ratio at preview and export sizes", () => {
		const baseCursorHeight = 28 * 2.5;
		const previewWidth = 720;
		const exportWidth = 2940;
		const previewCursorHeight = baseCursorHeight * getCursorViewportScale(previewWidth);
		const exportCursorHeight = baseCursorHeight * getCursorViewportScale(exportWidth);

		expect(previewCursorHeight / previewWidth).toBeCloseTo(exportCursorHeight / exportWidth, 8);
	});
});

describe("cursor zoom compensation", () => {
	it("cancels the camera scale so the on-screen cursor size stays constant", () => {
		for (const cameraScale of [1, 1.25, 2, 4.5]) {
			expect(cameraScale * getCursorZoomCompensation(cameraScale)).toBeCloseTo(1, 10);
		}
	});

	it("enlarges the local cursor size when the camera zooms out", () => {
		expect(getCursorZoomCompensation(0.5)).toBeCloseTo(2, 10);
	});

	it("falls back to no compensation for invalid camera scales", () => {
		expect(getCursorZoomCompensation(0)).toBe(1);
		expect(getCursorZoomCompensation(-2)).toBe(1);
		expect(getCursorZoomCompensation(Number.NaN)).toBe(1);
		expect(getCursorZoomCompensation(Number.POSITIVE_INFINITY)).toBe(1);
	});

	it("bounds the compensation for vanishingly small camera scales", () => {
		expect(getCursorZoomCompensation(1e-9)).toBe(100);
	});
});

describe("cursor zoom scaling", () => {
	it("lets the cursor grow fully with the camera at 100%", () => {
		for (const cameraScale of [0.5, 1, 2, 4.5]) {
			expect(getCursorZoomCompensation(cameraScale, 1)).toBe(1);
		}
	});

	it("grows the on-screen cursor by cameraScale^zoomScaling for partial scaling", () => {
		expect(2 * getCursorZoomCompensation(2, 0.5)).toBeCloseTo(Math.SQRT2, 10);
		expect(4 * getCursorZoomCompensation(4, 0.25)).toBeCloseTo(Math.SQRT2, 10);
		expect(3 * getCursorZoomCompensation(3, 0)).toBeCloseTo(1, 10);
	});

	it("increases the on-screen size monotonically with the scaling amount", () => {
		const onScreen = [0, 0.25, 0.5, 0.75, 1].map(
			(zoomScaling) => 2.5 * getCursorZoomCompensation(2.5, zoomScaling),
		);
		for (let index = 1; index < onScreen.length; index++) {
			expect(onScreen[index]).toBeGreaterThan(onScreen[index - 1]);
		}
	});

	it("clamps out-of-range and invalid scaling amounts", () => {
		expect(normalizeCursorZoomScaling(-1)).toBe(0);
		expect(normalizeCursorZoomScaling(0.4)).toBe(0.4);
		expect(normalizeCursorZoomScaling(3)).toBe(1);
		expect(normalizeCursorZoomScaling(Number.NaN)).toBe(0);
		expect(getCursorZoomCompensation(2, 7)).toBe(1);
		expect(getCursorZoomCompensation(2, Number.NaN)).toBeCloseTo(0.5, 10);
	});
});
