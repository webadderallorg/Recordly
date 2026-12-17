import { expect, it } from "vitest";
import { DEFAULT_WEBCAM_OVERLAY } from "@/components/video-editor/types";
import { METAL_FRAME_FLOATS } from "@/shared/metalFrame";
import { buildMetalFrames, metalVideoCoversOutput } from "./metalFrames";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";

it("blurs the webcam and screen only during zoom and respects webcam visibility", () => {
	const config = {
		width: 1920,
		height: 1080,
		frameRate: 30,
		zoomMotionBlur: 1,
		webcam: {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			mirror: true,
			reactToZoom: true,
			visibleRanges: [{ startMs: 0, endMs: 95 }],
		},
	} as VideoExporterConfig;
	const poses = [1, 1.1, 1.1, 1.1].map((scale, i) => ({
		scale,
		timeMs: (i * 1000) / 30,
		x: 960 * (1 - scale),
		y: 540 * (1 - scale),
	}));
	const { metalFrames: frames } = buildMetalFrames(
		config,
		{ x: 0, y: 0, width: 1920, height: 1080 },
		poses,
		null,
		0,
		4,
		0,
		0,
	);
	expect(frames.every(Number.isFinite)).toBe(true);
	const row = (i: number) =>
		frames.subarray(i * METAL_FRAME_FLOATS, (i + 1) * METAL_FRAME_FLOATS);
	expect(row(1)[6]).toBeGreaterThan(0);
	expect(row(1)[14]).toBeLessThan(row(0)[14]);
	expect(row(1)[47]).toBe(1);
	expect(row(1)[50]).toBeGreaterThan(row(1)[14]);
	expect(row(2)[6]).toBe(0);
	expect(row(2)[50]).toBe(0);
	expect(row(3)[14]).toBe(0);
});
it("carries pointer velocity and water ripple displacement without a click texture", () => {
	const config = {
		width: 1920,
		height: 1080,
		frameRate: 30,
		cursorSmoothing: 0,
		cursorClickBounce: 0,
		cursorMotionBlur: 1,
		cursorClickEffect: "water-ripple",
		cursorTelemetry: [
			{ timeMs: 0, cx: 0.2, cy: 0.2, interactionType: "click", mouseButton: 1 },
			{ timeMs: 33, cx: 0.3, cy: 0.2, interactionType: "move" },
		],
	} as VideoExporterConfig;
	const { metalFrames, metalClicks } = buildMetalFrames(
		config,
		{ x: 0, y: 0, width: 1920, height: 1080 },
		undefined,
		{
			style: "macos",
			heightScale: 1.5,
			width: 32,
			height: 32,
			dataUrl: "",
			entries: [
				{
					index: 0,
					cursorType: "arrow",
					x: 0,
					y: 0,
					width: 32,
					height: 32,
					aspectRatio: 1,
					anchorX: 0,
					anchorY: 0,
				},
			],
		},
		48,
		2,
		0,
		0,
	);
	expect(metalClicks).toBeUndefined();
	expect(metalFrames[30]).toBe(0);
	// The height includes the atlas shadow margin without moving the hotspot.
	expect(metalFrames[23]).toBeCloseTo(72);
	expect(metalFrames[20]).toBeCloseTo(384);
	const second = metalFrames.subarray(METAL_FRAME_FLOATS);
	expect(second[20]).toBeGreaterThan(metalFrames[20]);
	expect(Math.abs(second[30])).toBeGreaterThan(0);
	expect(second[40]).toBeCloseTo(384);
	expect(second[41]).toBeCloseTo(216);
	expect(second[46]).toBeGreaterThan(0);
});

it("keeps the background when any camera pose, inset or corner reveals it", () => {
	const output = { width: 1920, height: 1080 };
	const mask = { ...output, x: 0, y: 0 };
	const start = { timeMs: 0, x: 0, y: 0, scale: 1 };
	const end = { timeMs: 33, x: -960, y: -540, scale: 1.5 };
	expect(metalVideoCoversOutput(output, mask, 0)).toBe(true);
	expect(metalVideoCoversOutput(output, mask, 0, [start, end])).toBe(true);
	expect(metalVideoCoversOutput(output, mask, 4)).toBe(false);
	expect(metalVideoCoversOutput(output, { ...mask, width: 1919.9 }, 0)).toBe(false);
	for (const change of [{ x: 0.1 }, { x: -960.1 }, { y: 0.1 }, { y: -540.1 }, { scale: 0.99 }]) {
		expect(metalVideoCoversOutput(output, mask, 0, [start, { ...end, ...change }, start])).toBe(
			false,
		);
	}
});
