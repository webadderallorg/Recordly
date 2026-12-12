import { describe, expect, it } from "vitest";

import {
	convertDipAreaToPhysicalRegion,
	convertPhysicalBoundsToDip,
	resolveWindowsCaptureDisplay,
	resolveWindowsCaptureTarget,
} from "./windowsCaptureSelection";

describe("convertPhysicalBoundsToDip", () => {
	it("converts both physical edges so mixed-DPI window sizes stay aligned", () => {
		expect(
			convertPhysicalBoundsToDip({ x: 240, y: 60, width: 938, height: 1030 }, (point) => ({
				x: point.x / 1.5,
				y: point.y / 1.5,
			})),
		).toEqual({
			x: 160,
			y: 40,
			width: 625.3333333333334,
			height: 686.6666666666666,
		});
	});
});

describe("convertDipAreaToPhysicalRegion", () => {
	const primaryDisplay = {
		bounds: {
			x: 0,
			y: 0,
			width: 1920,
			height: 1080,
		},
		scaleFactor: 1,
	};

	const secondaryDisplay = {
		bounds: {
			x: 1920,
			y: -40,
			width: 2560,
			height: 1440,
		},
		scaleFactor: 1.5,
	};

	it("passes an identity-scale area through relative to its display", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 100, y: 100, width: 640, height: 360 },
				primaryDisplay,
			),
		).toEqual({
			x: 100,
			y: 100,
			width: 640,
			height: 360,
		});
	});

	it("floors odd extents onto even pixel boundaries", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 101, y: 103, width: 401, height: 301 },
				primaryDisplay,
			),
		).toEqual({
			x: 101,
			y: 103,
			width: 400,
			height: 300,
		});
	});

	it("scales by the holding display and offsets by its bounds origin", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 2000, y: 0, width: 400, height: 300 },
				secondaryDisplay,
			),
		).toEqual({
			x: 120,
			y: 60,
			width: 600,
			height: 450,
		});
	});

	it("clamps a region that drifts past the display edges back inside", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 4280, y: 1250, width: 400, height: 300 },
				secondaryDisplay,
			),
		).toEqual({
			x: 3540,
			y: 1935,
			width: 300,
			height: 224,
		});
	});

	it("shrinks a region that hangs off the left or top edge instead of moving it", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: -100, y: 50, width: 400, height: 300 },
				primaryDisplay,
			),
		).toEqual({
			x: 0,
			y: 50,
			width: 300,
			height: 300,
		});
	});

	it("returns null without an area, a display, or any usable rectangle", () => {
		expect(convertDipAreaToPhysicalRegion(undefined, primaryDisplay)).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion({ x: 0, y: 0, width: 400, height: 300 }, null),
		).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 5000, y: 5000, width: 400, height: 300 },
				primaryDisplay,
			),
		).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion({ x: 0, y: 0, width: 1, height: 1 }, primaryDisplay),
		).toBeNull();
	});

	it("rejects areas wholly outside the left or top edge and non-finite fields", () => {
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: -800, y: 100, width: 640, height: 360 },
				primaryDisplay,
			),
		).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 100, y: -800, width: 640, height: 360 },
				primaryDisplay,
			),
		).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 100, y: 100, width: Number.NaN, height: 360 },
				primaryDisplay,
			),
		).toBeNull();
		expect(
			convertDipAreaToPhysicalRegion(
				{ x: 100, y: 100, width: 640, height: Number.POSITIVE_INFINITY },
				primaryDisplay,
			),
		).toBeNull();
	});
});

describe("resolveWindowsCaptureDisplay", () => {
	const primaryDisplay = {
		id: 101,
		bounds: {
			x: 0,
			y: 0,
			width: 1920,
			height: 1080,
		},
	};

	const secondaryDisplay = {
		id: 202,
		bounds: {
			x: 1920,
			y: -40,
			width: 2560,
			height: 1440,
		},
		scaleFactor: 1.5,
	};

	it("uses the requested secondary display bounds for WGC fallback metadata", () => {
		const resolved = resolveWindowsCaptureDisplay(
			{ display_id: String(secondaryDisplay.id) },
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			displayId: secondaryDisplay.id,
			bounds: secondaryDisplay.bounds,
		});
	});

	it("falls back to the primary display when the source has no display id", () => {
		const resolved = resolveWindowsCaptureDisplay(
			undefined,
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			displayId: primaryDisplay.id,
			bounds: primaryDisplay.bounds,
		});
	});

	it("keeps the requested display id even if Electron cannot rematch it, while using primary bounds", () => {
		const resolved = resolveWindowsCaptureDisplay(
			{ display_id: "303" },
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			displayId: 303,
			bounds: primaryDisplay.bounds,
		});
	});
});

describe("resolveWindowsCaptureTarget", () => {
	const primaryDisplay = {
		id: 101,
		bounds: {
			x: 0,
			y: 0,
			width: 1920,
			height: 1080,
		},
	};

	const secondaryDisplay = {
		id: 202,
		bounds: {
			x: 1920,
			y: -40,
			width: 2560,
			height: 1440,
		},
		scaleFactor: 1.5,
	};

	it("uses a window handle when a Windows window source is selected", () => {
		const resolved = resolveWindowsCaptureTarget(
			{ id: "window:123456:0", sourceType: "window" },
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "window",
			windowHandle: 123456,
		});
	});

	it("does not silently turn an invalid window source into display capture", () => {
		const resolved = resolveWindowsCaptureTarget(
			{ id: "window:0:0", sourceType: "window", display_id: String(secondaryDisplay.id) },
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "invalid-window",
		});
	});

	it("keeps display capture behavior for selected screens", () => {
		const resolved = resolveWindowsCaptureTarget(
			{ id: "screen:202:0", sourceType: "screen", display_id: String(secondaryDisplay.id) },
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "display",
			displayId: secondaryDisplay.id,
			bounds: secondaryDisplay.bounds,
		});
	});

	it("resolves an area source to a display-relative physical region", () => {
		const resolved = resolveWindowsCaptureTarget(
			{
				id: `area:${secondaryDisplay.id}`,
				sourceType: "area",
				display_id: String(secondaryDisplay.id),
				area: { x: 2000, y: 0, width: 400, height: 300 },
			},
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "display",
			displayId: secondaryDisplay.id,
			bounds: secondaryDisplay.bounds,
			region: { x: 120, y: 60, width: 600, height: 450, maxEdgeRounding: 1 },
		});
	});

	it("allows WGC to correct a one-pixel overhang at the 150% display edge", () => {
		const display = {
			id: 202,
			bounds: { x: 0, y: 0, width: 1707, height: 960 },
			scaleFactor: 1.5,
		};
		const source = {
			id: "area:202",
			display_id: "202",
			area: { x: 1307, y: 0, width: 400, height: 300 },
		};
		expect(resolveWindowsCaptureTarget(source, [display], display)).toMatchObject({
			kind: "display",
			region: { x: 1961, width: 600, maxEdgeRounding: 1 },
		});
	});

	it("does not silently turn a degraded area source into full-display capture", () => {
		const resolved = resolveWindowsCaptureTarget(
			{
				id: `area:${secondaryDisplay.id}`,
				sourceType: "area",
				display_id: String(secondaryDisplay.id),
			},
			[primaryDisplay, secondaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "invalid-area",
		});
	});

	it("rejects a saved area that only partially fits after the display shrinks", () => {
		const source = {
			id: "area:202",
			display_id: "202",
			area: { x: 2000, y: 0, width: 400, height: 300 },
		};
		const resized = { ...secondaryDisplay, bounds: { ...secondaryDisplay.bounds, width: 320 } };
		expect(
			resolveWindowsCaptureTarget(source, [primaryDisplay, resized], primaryDisplay),
		).toEqual({ kind: "invalid-area" });
	});

	it("rejects an area source whose saved display is no longer connected", () => {
		const resolved = resolveWindowsCaptureTarget(
			{
				id: `area:${secondaryDisplay.id}`,
				sourceType: "area",
				display_id: String(secondaryDisplay.id),
				area: { x: 2000, y: 0, width: 400, height: 300 },
			},
			// The secondary display the area was drawn on is gone.
			[primaryDisplay],
			primaryDisplay,
		);

		expect(resolved).toEqual({
			kind: "invalid-area",
		});
	});
});
