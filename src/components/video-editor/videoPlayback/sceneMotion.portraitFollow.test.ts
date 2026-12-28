import { describe, expect, it } from "vitest";
import { FrameMotion } from "@/lib/exporter/modernFrameMotion";
import type { CursorTelemetryPoint, ZoomRegion } from "../types";
import { computeCameraTransform } from "./cameraTransform";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { createCameraSampler, getIntermediateMotionTimes } from "./mediaMotion";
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

	it("holds a centered full-bleed crop with no cursor telemetry", () => {
		const zoomRegion: ZoomRegion = {
			id: "a",
			startMs: 0,
			endMs: 5000,
			mode: "auto",
			depth: 3,
			focus: { cx: 0.9, cy: 0.5 },
		};
		for (const cursorTelemetry of [undefined, []]) {
			const target = resolveSceneZoomTarget({
				zoomRegions: [zoomRegion],
				timeMs: 1000,
				cursorFollowCamera: createCursorFollowCameraState(),
				cursorTelemetry,
				portraitMouseFollow: true,
			});
			expect(target.portraitFollow).toBe(true);
			expect(target.progress).toBe(1);
			expect(target.focus).toEqual({ cx: 0.5, cy: 0.5 });
		}
	});

	it("derives the safe-zone scale from ultrawide geometry", () => {
		// 5120x1440 source letterboxed into a 1080x1920 stage: the fill
		// scale is 1920/303.75, so the visible span is much narrower than
		// the nominal 16:9 scale and a cursor at 0.56 is outside the
		// centered crop's safe zone.
		const target = resolveSceneZoomTarget({
			zoomRegions: [],
			timeMs: 1000,
			cursorFollowCamera: createCursorFollowCameraState(),
			cursorTelemetry: telemetryAt(0.56),
			portraitMouseFollow: true,
			stageSize: { width: 1080, height: 1920 },
			baseMask: { width: 1080, height: 303.75 },
		});
		expect(target.scale).toBeCloseTo(1920 / 303.75);
		expect(target.focus.cx).toBeCloseTo(0.56);
	});

	it("replays portrait camera history after a seek", () => {
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			stageSize: { width: 1080, height: 1920 },
			baseMask: { x: 0, y: 656.25, width: 1080, height: 607.5 },
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 1000, cx: 0.5, cy: 0.5 },
				{ timeMs: 1100, cx: 0.9, cy: 0.5 },
				{ timeMs: 2000, cx: 0.9, cy: 0.5 },
				{ timeMs: 2100, cx: 0.62, cy: 0.5 },
				{ timeMs: 6000, cx: 0.62, cy: 0.5 },
			],
		};
		const continuous = createCameraSampler();
		for (let t = 0; t <= 5000; t += 250) continuous(options, t);
		const expected = continuous(options, 5000);
		// A fresh sampler seeking straight to 5s must land on the same pose,
		// not recenter from scratch around the current cursor.
		expect(createCameraSampler()(options, 5000)).toEqual(expected);
		expect(expected.target.focus.cx).toBeGreaterThan(0.64);
	});

	it("eases instead of snapping in classic zoom mode", () => {
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			zoomClassicMode: true,
			stageSize: { width: 1080, height: 1920 },
			baseMask: { x: 0, y: 656.25, width: 1080, height: 607.5 },
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 1000, cx: 0.5, cy: 0.5 },
				{ timeMs: 1017, cx: 0.95, cy: 0.5 },
				{ timeMs: 3000, cx: 0.95, cy: 0.5 },
			],
		};
		const sample = createCameraSampler();
		const before = sample(options, 1000).transform;
		const justAfter = sample(options, 1050).transform;
		const settled = sample(options, 3000).transform;
		// The crop moves toward the cursor over time rather than jumping
		// straight to the settled position in one frame.
		expect(justAfter.x).toBeLessThan(before.x);
		expect(justAfter.x).toBeGreaterThan(settled.x);
	});

	it("samples intermediate motion steps between output frames", () => {
		expect(getIntermediateMotionTimes(0, 1000 / 30)).toEqual([1000 / 60]);
		expect(getIntermediateMotionTimes(0, 1000 / 60)).toEqual([]);
		expect(getIntermediateMotionTimes(1000, 0)).toEqual([]);
	});

	it("export observes a safe-zone crossing between encoded frames", () => {
		const layoutCache = {
			stageSize: { width: 1080, height: 1920 },
			maskRect: { x: 0, y: 656.25, width: 1080, height: 607.5 },
		};
		const motion = new FrameMotion({
			scene: { cameraContainer: {} },
			geometry: { layoutCache },
			config: {
				zoomRegions: [],
				portraitMouseFollow: true,
				cursorTelemetry: [
					{ timeMs: 0, cx: 0.5, cy: 0.5 },
					{ timeMs: 1000 / 60, cx: 0.65, cy: 0.5 },
					{ timeMs: 1000 / 30, cx: 0.58, cy: 0.5 },
				],
			},
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any);
		motion.updateAnimationState(0);
		motion.updateAnimationState(1000 / 30);
		// The intermediate 60 Hz sample recenters to 0.65; the final cursor
		// at 0.58 is inside that safe zone, so the focus stays there. A
		// single sample at the output frame would have recentered to 0.58.
		expect(motion.animationState.focusX).toBeCloseTo(0.65);
	});
});
