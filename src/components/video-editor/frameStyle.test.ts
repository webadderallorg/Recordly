import type { Graphics } from "pixi.js";
import { describe, expect, it, vi } from "vitest";

import {
	drawFrameStyleOnGraphics,
	getFrameStyleRings,
	getFrameStyleScale,
	getFrameStyleShadowOutset,
} from "./frameStyle";

function createGraphicsStub() {
	const stub = {
		clear: vi.fn(() => stub),
		moveTo: vi.fn(() => stub),
		lineTo: vi.fn(() => stub),
		closePath: vi.fn(() => stub),
		fill: vi.fn(() => stub),
		cut: vi.fn(() => stub),
	};
	return stub;
}

const CONTOUR = { x: 100, y: 100, width: 400, height: 300, radius: 20 };

function draw(
	style: Parameters<typeof drawFrameStyleOnGraphics>[1],
	contour = CONTOUR,
	width = 640,
) {
	const stub = createGraphicsStub();
	drawFrameStyleOnGraphics(
		stub as unknown as Graphics,
		style,
		contour,
		getFrameStyleScale(width),
	);
	return stub;
}

describe("drawFrameStyleOnGraphics", () => {
	it("clears and draws nothing for the default style", () => {
		const stub = draw("default");

		expect(stub.clear).toHaveBeenCalledTimes(1);
		expect(stub.moveTo).not.toHaveBeenCalled();
		expect(stub.fill).not.toHaveBeenCalled();
		expect(stub.cut).not.toHaveBeenCalled();
	});

	it("fills and cuts once per ring", () => {
		const stub = draw("border");
		const rings = getFrameStyleRings("border");

		expect(stub.fill).toHaveBeenCalledTimes(rings.length);
		expect(stub.cut).toHaveBeenCalledTimes(rings.length);
		expect(stub.fill.mock.calls).toEqual([
			[{ color: 0xffffff, alpha: 1 }],
			[{ color: 0xffffff, alpha: 0.32 }],
		]);
	});

	it("scales ring size linearly with the scene width", () => {
		const minX = (stub: ReturnType<typeof createGraphicsStub>) =>
			Math.min(
				...[...stub.moveTo.mock.calls, ...stub.lineTo.mock.calls].map(([x]) => x as number),
			);
		const small = draw("border", CONTOUR, 640);
		const large = draw("border", CONTOUR, 1280);

		const smallGap = CONTOUR.x - minX(small);
		const largeGap = CONTOUR.x - minX(large);
		expect(smallGap).toBeGreaterThan(0);
		expect(largeGap).toBeCloseTo(smallGap * 2);
	});

	it("keeps square corners when the video has no radius", () => {
		const rounded = draw("border", CONTOUR);
		const square = draw("border", { ...CONTOUR, radius: 0 });

		expect(square.moveTo).toHaveBeenCalledTimes(rounded.moveTo.mock.calls.length);
		expect(square.lineTo).toHaveBeenCalledTimes(12);
		expect(rounded.lineTo.mock.calls.length).toBeGreaterThan(square.lineTo.mock.calls.length);
	});
});

describe("getFrameStyleShadowOutset", () => {
	it("is zero for translucent styles", () => {
		expect(getFrameStyleShadowOutset("glass-light", getFrameStyleScale(640))).toBe(0);
		expect(getFrameStyleShadowOutset("glass-dark", getFrameStyleScale(640))).toBe(0);
	});

	it("reaches the opaque ring edge, scaled by the scene width", () => {
		expect(getFrameStyleShadowOutset("border", getFrameStyleScale(640))).toBe(5);
		expect(getFrameStyleShadowOutset("border", getFrameStyleScale(1280))).toBe(10);
	});
});
