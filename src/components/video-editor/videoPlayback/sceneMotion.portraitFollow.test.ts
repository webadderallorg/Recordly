import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import { computeCameraTransform } from "./cameraTransform";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { createSpringState } from "./motionSmoothing";
import { PORTRAIT_FOLLOW_SCALE, resolveSceneZoomTarget } from "./sceneMotion";

const telemetryAt = (cx: number): CursorTelemetryPoint[] => [
	{ timeMs: 0, cx, cy: 0.5 },
	{ timeMs: 10_000, cx, cy: 0.5 },
];

describe("portrait mouse follow", () => {
	it("is off by default: no zoom target without regions", () => {
		const target = resolveSceneZoomTarget({
			zoomRegions: [],
			timeMs: 1000,
			cursorFollowCamera: createCursorFollowCameraState(),
			cursorTelemetry: telemetryAt(0.9),
		});
		expect(target.scale).toBe(1);
		expect(target.progress).toBe(0);
		expect(target.portraitFollow).toBeUndefined();
	});

	it("pans the crop toward a cursor at the right edge, clamped inside", () => {
		const target = resolveSceneZoomTarget({
			zoomRegions: [],
			timeMs: 1000,
			cursorFollowCamera: createCursorFollowCameraState(),
			cursorTelemetry: telemetryAt(0.98),
			portraitMouseFollow: true,
		});
		expect(target.portraitFollow).toBe(true);
		expect(target.scale).toBeCloseTo(PORTRAIT_FOLLOW_SCALE);
		expect(target.focus.cy).toBe(0.5);
		// Focus clamps so the crop's right edge aligns with the source edge.
		expect(target.focus.cx).toBeCloseTo(1 - 1 / (2 * PORTRAIT_FOLLOW_SCALE));
	});

	it("pans left for a cursor at the left edge", () => {
		const target = resolveSceneZoomTarget({
			zoomRegions: [],
			timeMs: 1000,
			cursorFollowCamera: createCursorFollowCameraState(),
			cursorTelemetry: telemetryAt(0.02),
			portraitMouseFollow: true,
		});
		expect(target.focus.cx).toBeCloseTo(1 / (2 * PORTRAIT_FOLLOW_SCALE));
	});

	it("fills a 1080x1920 stage with no letterbox bars", () => {
		const target = resolveSceneZoomTarget({
			zoomRegions: [],
			timeMs: 1000,
			cursorFollowCamera: createCursorFollowCameraState(),
			cursorTelemetry: telemetryAt(0.5),
			portraitMouseFollow: true,
		});
		// 16:9 video letterboxed into a 9:16 stage.
		const baseMask = { x: 0, y: (1920 - 607.5) / 2, width: 1080, height: 607.5 };
		const transform = computeCameraTransform({
			target,
			stageSize: { width: 1080, height: 1920 },
			baseMask,
			springScale: createSpringState(1),
			springX: createSpringState(0),
			springY: createSpringState(0),
			deltaMs: 16,
			snap: true,
		});
		const top = baseMask.y * transform.scale + transform.y;
		const bottom = (baseMask.y + baseMask.height) * transform.scale + transform.y;
		expect(top).toBeCloseTo(0, 0);
		expect(bottom).toBeCloseTo(1920, 0);
	});
});
