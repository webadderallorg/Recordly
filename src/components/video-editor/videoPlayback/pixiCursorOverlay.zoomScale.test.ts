import { Texture } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import type { CursorOverlayVisuals } from "./cursorOverlayVisuals";

// Pixi filters compile shaders against a canvas, which the node test
// environment does not have. Cursor sizing does not depend on them.
const { FilterStub } = vi.hoisted(() => ({
	FilterStub: class {
		enabled = true;
		resolution = 1;
		destroy() {}
	},
}));

vi.mock("pixi.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("pixi.js")>()),
	BlurFilter: FilterStub,
}));

vi.mock("@/lib/exporter/motionBlurFilter", () => ({
	MotionBlurFilter: FilterStub,
}));

vi.mock("./cursorAssetRegistry", () => {
	const asset = {
		texture: Texture.WHITE,
		image: {} as HTMLImageElement,
		aspectRatio: 0.75,
		anchorX: 0,
		anchorY: 0,
		hasBakedShadow: false,
	};
	return {
		getAvailableCursorKeys: () => ["arrow"],
		getCursorAsset: () => asset,
		getCursorPackStyleAsset: () => asset,
		getCursorStyleAsset: () => asset,
		getStatefulCursorAsset: () => asset,
	};
});

import { PixiCursorOverlay } from "./pixiCursorOverlay";

const samples: CursorTelemetryPoint[] = [
	{ timeMs: 0, cx: 0.5, cy: 0.5 },
	{ timeMs: 1000, cx: 0.5, cy: 0.5 },
];
const viewport = { x: 0, y: 0, width: 1920, height: 1080 };

function renderCursor(
	cameraScale?: number,
	{ zoomScaling, configZoomScaling }: { zoomScaling?: number; configZoomScaling?: number } = {},
) {
	const overlay = new PixiCursorOverlay({
		dotRadius: 70,
		clickEffect: "none",
		...(configZoomScaling === undefined ? {} : { zoomScaling: configZoomScaling }),
	});
	if (zoomScaling !== undefined) {
		overlay.setZoomScaling(zoomScaling);
	}
	if (cameraScale !== undefined) {
		overlay.setCameraScale(cameraScale);
	}
	overlay.update(samples, 500, viewport, true, true);

	const { visuals } = overlay as unknown as { visuals: CursorOverlayVisuals };
	const cursorSprite = visuals.cursorSprites.arrow;
	const shadowSprite = visuals.cursorShadowSprites.arrow;
	if (!cursorSprite?.visible || !shadowSprite?.visible) {
		throw new Error("Cursor sprites were not rendered");
	}

	return {
		height: cursorSprite.height,
		shadowOffsetY: shadowSprite.position.y - cursorSprite.position.y,
		x: cursorSprite.position.x,
		y: cursorSprite.position.y,
	};
}

describe("PixiCursorOverlay camera scale compensation", () => {
	it("resizes a paused cursor, shadow and click layer without resampling the frame", () => {
		const overlay = new PixiCursorOverlay({ dotRadius: 70, zoomScaling: 0 });
		overlay.setCameraScale(2);
		overlay.update(samples, 500, viewport, true, true);
		const { visuals } = overlay as unknown as { visuals: CursorOverlayVisuals };
		const sprite = visuals.cursorSprites.arrow!;
		const shadow = visuals.cursorShadowSprites.arrow!;
		const { height, x, y } = sprite;
		const offset = shadow.y - y;
		overlay.setZoomScaling(1);
		expect(sprite.height).toBeCloseTo(height * 2);
		expect([sprite.x, sprite.y]).toEqual([x, y]);
		expect(shadow.y - y).toBeCloseTo(offset * 2);
		expect(visuals.clickRingGraphics.scale.x).toBeCloseTo(1);
		overlay.setZoomScaling(0);
		expect(sprite.height).toBeCloseTo(height);
		expect(shadow.y - y).toBeCloseTo(offset);
		expect(visuals.clickRingGraphics.scale.x).toBeCloseTo(0.5);
	});

	it("scales a paused idle-fade blur with the resized cursor", () => {
		const overlay = new PixiCursorOverlay({ dotRadius: 70, zoomScaling: 0 });
		overlay.setCameraScale(2);
		overlay.update(samples, 500, viewport, true, true);
		const { visuals } = overlay as unknown as { visuals: CursorOverlayVisuals };
		// Simulate a frame paused partway through the idle fade.
		const idleBlur = visuals.cursorIdleBlurFilter as unknown as {
			enabled: boolean;
			strength: number;
		};
		idleBlur.enabled = true;
		idleBlur.strength = 3;
		overlay.setZoomScaling(1);
		expect(idleBlur.strength).toBeCloseTo(6);
		overlay.setZoomScaling(0);
		expect(idleBlur.strength).toBeCloseTo(3);

		idleBlur.enabled = false;
		idleBlur.strength = 3;
		overlay.setZoomScaling(1);
		expect(idleBlur.strength).toBe(3);
	});
	it("keeps the cursor's on-screen size constant across zoom levels", () => {
		const unzoomed = renderCursor(1);
		expect(unzoomed.height).toBeGreaterThan(0);

		for (const cameraScale of [1.5, 2, 3.5]) {
			const zoomed = renderCursor(cameraScale);
			expect(zoomed.height * cameraScale).toBeCloseTo(unzoomed.height, 6);
		}
	});

	it("keeps the cursor anchored to the same content position while zoomed", () => {
		const unzoomed = renderCursor(1);
		const zoomed = renderCursor(2.5);

		expect(zoomed.x).toBeCloseTo(unzoomed.x, 6);
		expect(zoomed.y).toBeCloseTo(unzoomed.y, 6);
	});

	it("scales the drop-shadow offset with the cursor", () => {
		const unzoomed = renderCursor(1);
		const zoomed = renderCursor(2);

		expect(unzoomed.shadowOffsetY).toBeGreaterThan(0);
		expect(zoomed.shadowOffsetY * 2).toBeCloseTo(unzoomed.shadowOffsetY, 6);
	});

	it("defaults to an unzoomed camera and ignores invalid scales", () => {
		const unzoomed = renderCursor(1);

		expect(renderCursor().height).toBeCloseTo(unzoomed.height, 6);
		expect(renderCursor(0).height).toBeCloseTo(unzoomed.height, 6);
		expect(renderCursor(Number.NaN).height).toBeCloseTo(unzoomed.height, 6);
	});
});

describe("PixiCursorOverlay zoom scaling setting", () => {
	it("magnifies the cursor with the camera when zoom scaling is 100%", () => {
		const unzoomed = renderCursor(1, { zoomScaling: 1 });
		const zoomed = renderCursor(2, { zoomScaling: 1 });

		expect(zoomed.height).toBeCloseTo(unzoomed.height, 6);
		expect(zoomed.shadowOffsetY).toBeCloseTo(unzoomed.shadowOffsetY, 6);
	});

	it("partly follows the zoom for in-between values", () => {
		const unzoomed = renderCursor(1, { zoomScaling: 0.5 });
		const zoomed = renderCursor(4, { zoomScaling: 0.5 });

		// On screen the cursor grows by sqrt(4) = 2x instead of the camera's 4x.
		expect((zoomed.height * 4) / unzoomed.height).toBeCloseTo(2, 6);
	});

	it("accepts the scaling amount through the constructor config", () => {
		const fromSetter = renderCursor(3, { zoomScaling: 0.25 });
		const fromConfig = renderCursor(3, { configZoomScaling: 0.25 });

		expect(fromConfig.height).toBeCloseTo(fromSetter.height, 6);
	});

	it("clamps invalid scaling amounts", () => {
		const constant = renderCursor(2, { zoomScaling: 0 });
		const full = renderCursor(2, { zoomScaling: 1 });

		expect(renderCursor(2, { zoomScaling: -3 }).height).toBeCloseTo(constant.height, 6);
		expect(renderCursor(2, { zoomScaling: Number.NaN }).height).toBeCloseTo(constant.height, 6);
		expect(renderCursor(2, { zoomScaling: 5 }).height).toBeCloseTo(full.height, 6);
		expect(renderCursor(2, { configZoomScaling: 5 }).height).toBeCloseTo(full.height, 6);
	});
});

describe("PixiCursorOverlay click effect zoom compensation", () => {
	const clickSamples: CursorTelemetryPoint[] = [
		{ timeMs: 0, cx: 0.5, cy: 0.5 },
		{ timeMs: 400, cx: 0.5, cy: 0.5, interactionType: "click", mouseButton: 1 },
		{ timeMs: 420, cx: 0.5, cy: 0.5, interactionType: "mouseup", mouseButton: 1 },
		{ timeMs: 1000, cx: 0.5, cy: 0.5 },
	];

	function renderClickEffect(cameraScale: number, zoomScaling = 0) {
		// A small cursor keeps the effect on its fixed minimum radii and stroke
		// widths, which are the parts that need compensating as a whole.
		const overlay = new PixiCursorOverlay({ dotRadius: 4, clickEffect: "echo", zoomScaling });
		overlay.setCameraScale(cameraScale);
		overlay.update(clickSamples, 450, viewport, true, true);

		const { visuals } = overlay as unknown as { visuals: CursorOverlayVisuals };
		const graphics = visuals.clickRingGraphics;
		const bounds = graphics.getLocalBounds();
		expect(bounds.width).toBeGreaterThan(0);
		return {
			screenWidth: bounds.width * graphics.scale.x * cameraScale,
			x: graphics.position.x,
			y: graphics.position.y,
		};
	}

	it("keeps the click effect's on-screen size constant across zoom levels", () => {
		const unzoomed = renderClickEffect(1);
		for (const cameraScale of [2, 5]) {
			const zoomed = renderClickEffect(cameraScale);
			expect(zoomed.screenWidth).toBeCloseTo(unzoomed.screenWidth, 6);
			expect(zoomed.x).toBeCloseTo(unzoomed.x, 6);
			expect(zoomed.y).toBeCloseTo(unzoomed.y, 6);
		}
	});

	it("magnifies the click effect with the camera when zoom scaling is 100%", () => {
		const unzoomed = renderClickEffect(1, 1);
		const zoomed = renderClickEffect(3, 1);
		expect(zoomed.screenWidth).toBeCloseTo(unzoomed.screenWidth * 3, 6);
	});
});
