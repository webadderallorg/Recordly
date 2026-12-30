import type { Application, Graphics, Sprite } from "pixi.js";
import { describe, expect, it, vi } from "vitest";

import { ADVANCED_VERTICAL_PADDING_MAX } from "../types";
import { computePaddedLayout, layoutVideoContent, scalePreviewBorderRadius } from "./layoutUtils";

const BASE_LAYOUT_PARAMS = {
	width: 1000,
	height: 1000,
	cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	videoWidth: 1000,
	videoHeight: 1000,
};

describe("computePaddedLayout", () => {
	it("keeps the outline visible when advanced padding pins the video to the top", () => {
		const layout = computePaddedLayout({
			...BASE_LAYOUT_PARAMS,
			width: 640,
			frameStyle: "outline",
			padding: {
				top: 0,
				bottom: ADVANCED_VERTICAL_PADDING_MAX,
				left: 0,
				right: 0,
				linked: false,
			},
		});
		expect(layout.centerOffsetY).toBeCloseTo(4.75);
	});

	it("allows advanced bottom padding to pin the video to the top edge", () => {
		const layout = computePaddedLayout({
			...BASE_LAYOUT_PARAMS,
			padding: {
				top: 0,
				bottom: ADVANCED_VERTICAL_PADDING_MAX,
				left: 0,
				right: 0,
				linked: false,
			},
		});

		expect(layout.centerOffsetY).toBeCloseTo(0);
	});

	it("allows advanced top padding to pin the video to the bottom edge", () => {
		const layout = computePaddedLayout({
			...BASE_LAYOUT_PARAMS,
			padding: {
				top: ADVANCED_VERTICAL_PADDING_MAX,
				bottom: 0,
				left: 0,
				right: 0,
				linked: false,
			},
		});

		expect(layout.centerOffsetY + layout.croppedDisplayHeight).toBeCloseTo(
			BASE_LAYOUT_PARAMS.height,
		);
	});

	it("preserves linked padding centering behavior", () => {
		const layout = computePaddedLayout({
			...BASE_LAYOUT_PARAMS,
			padding: { top: 20, bottom: 20, left: 20, right: 20, linked: true },
		});

		expect(layout.centerOffsetY).toBeCloseTo(40);
		expect(layout.centerOffsetY + layout.croppedDisplayHeight).toBeCloseTo(960);
	});
});

describe("scalePreviewBorderRadius", () => {
	it("keeps edge-to-edge output square at preview and export sizes", () => {
		for (const [width, height] of [
			[960, 540],
			[1920, 1080],
			[1080, 1920],
		]) {
			expect(scalePreviewBorderRadius(width, height, 8, { width, height })).toBe(0);
		}
	});
	it("treats subpixel native-aspect fitting as edge-to-edge", () => {
		expect(scalePreviewBorderRadius(935.111111, 526, 8, { width: 936, height: 526 })).toBe(0);
	});
	it("preserves rounded inset and letterboxed content", () => {
		expect(scalePreviewBorderRadius(1728, 972, 8, { width: 1920, height: 1080 })).toBeCloseTo(
			77.76,
		);
		expect(scalePreviewBorderRadius(1080, 1080, 8, { width: 1920, height: 1080 })).toBeCloseTo(
			86.4,
		);
	});

	it("uses a percentage of the content's shorter side", () => {
		expect(scalePreviewBorderRadius(1920, 1080, 8)).toBeCloseTo(86.4, 6);
		expect(scalePreviewBorderRadius(960, 540, 8)).toBeCloseTo(43.2, 6);
		expect(scalePreviewBorderRadius(500, 1000, 8)).toBeCloseTo(40, 6);
	});

	it("clamps invalid or empty preview sizes to zero", () => {
		expect(scalePreviewBorderRadius(0, 540, 16)).toBe(0);
		expect(scalePreviewBorderRadius(960, 0, 16)).toBe(0);
		expect(scalePreviewBorderRadius(960, 540, -8)).toBe(0);
	});
});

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

function runLayout(frameStyle: "default" | "border", padding = 20, width = 1000, height = 1000) {
	const maskGraphics = createGraphicsStub();
	const frameStyleGraphics = createGraphicsStub();
	const result = layoutVideoContent({
		container: { clientWidth: width, clientHeight: height } as HTMLDivElement,
		app: {
			renderer: { resize: vi.fn() },
			canvas: { style: {} },
		} as unknown as Application,
		videoSprite: { scale: { set: vi.fn() }, position: { set: vi.fn() } } as unknown as Sprite,
		maskGraphics: maskGraphics as unknown as Graphics,
		frameStyleGraphics: frameStyleGraphics as unknown as Graphics,
		videoElement: { videoWidth: width, videoHeight: height } as HTMLVideoElement,
		borderRadius: 8,
		frameStyle,
		padding,
	});
	return { result, maskGraphics, frameStyleGraphics };
}

describe("layoutVideoContent frame style", () => {
	it("fits the drawn rings within a short canvas while keeping one pixel of video", () => {
		const { result, frameStyleGraphics } = runLayout("border", 0, 1920, 40);
		const ys = [
			...frameStyleGraphics.moveTo.mock.calls,
			...frameStyleGraphics.lineTo.mock.calls,
		].map(([, y]) => y);
		expect(Math.min(...ys)).toBeCloseTo(0);
		expect(Math.max(...ys)).toBeCloseTo(40);
		expect(result?.maskRect.height).toBeCloseTo(1);
		expect(result?.maskRect.width).toBeCloseTo(48);
		expect(runLayout("default", 0, 1920, 40).result?.maskRect.height).toBe(40);
	});

	it("fits the whole border at zero padding and leaves the default video full bleed", () => {
		const { result, frameStyleGraphics } = runLayout("border", 0);
		const edges = [
			...frameStyleGraphics.moveTo.mock.calls,
			...frameStyleGraphics.lineTo.mock.calls,
		].flat();
		expect(Math.min(...edges)).toBeCloseTo(0);
		expect(Math.max(...edges)).toBeCloseTo(1000);
		expect(result?.maskRect.x).toBeGreaterThan(0);
		expect(runLayout("default", 0).result?.maskRect).toMatchObject({
			x: 0,
			y: 0,
			width: 1000,
			height: 1000,
		});
	});

	it("draws rings around the padded video with a non-default style", () => {
		const { result, maskGraphics, frameStyleGraphics } = runLayout("border");

		expect(frameStyleGraphics.clear).toHaveBeenCalledTimes(1);
		expect(frameStyleGraphics.fill).toHaveBeenCalledTimes(2);
		expect(frameStyleGraphics.cut).toHaveBeenCalledTimes(2);

		const minX = (stub: ReturnType<typeof createGraphicsStub>) =>
			Math.min(
				...[...stub.moveTo.mock.calls, ...stub.lineTo.mock.calls].map(([x]) => x as number),
			);
		const maskMinX = minX(maskGraphics);
		const ringMinX = minX(frameStyleGraphics);
		expect(result?.maskRect.x).toBeGreaterThan(0);
		expect(ringMinX).toBeLessThan(maskMinX);
		expect(maskMinX).toBeCloseTo(40);
	});

	it("only clears the frame style graphics for the default style", () => {
		const { frameStyleGraphics } = runLayout("default");

		expect(frameStyleGraphics.clear).toHaveBeenCalledTimes(1);
		expect(frameStyleGraphics.moveTo).not.toHaveBeenCalled();
		expect(frameStyleGraphics.fill).not.toHaveBeenCalled();
		expect(frameStyleGraphics.cut).not.toHaveBeenCalled();
	});
});
