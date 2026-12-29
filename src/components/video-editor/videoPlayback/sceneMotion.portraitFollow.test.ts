import { describe, expect, it } from "vitest";
import { updateAnimationState as updateLegacyAnimationState } from "@/lib/exporter/legacyFrameLayout";
import { FrameMotion } from "@/lib/exporter/modernFrameMotion";
import type { ClipRegion, CursorTelemetryPoint, ZoomRegion } from "../types";
import { computeCameraTransform } from "./cameraTransform";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { createCameraSampler } from "./mediaMotion";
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

	it("24 fps export matches the preview 60 Hz clock", () => {
		// CodeRabbit probe: the cursor crosses the safe zone between the
		// 24 fps grid points; committing off-grid endpoint samples used to
		// leave the export focus at 0.58 while preview retained 0.65.
		const cursorTelemetry = [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: 1000 / 24, cx: 0.5, cy: 0.5 },
			{ timeMs: 50, cx: 0.65, cy: 0.5 },
			{ timeMs: 1000 / 24 + 1000 / 60, cx: 0.58, cy: 0.5 },
			{ timeMs: 2000, cx: 0.58, cy: 0.5 },
		];
		const layoutCache = {
			stageSize: { width: 1080, height: 1920 },
			maskRect: { x: 0, y: 656.25, width: 1080, height: 607.5 },
		};
		const motion = new FrameMotion({
			scene: { cameraContainer: {} },
			geometry: { layoutCache },
			config: { zoomRegions: [], portraitMouseFollow: true, cursorTelemetry },
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any);
		const preview = createCameraSampler();
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			stageSize: layoutCache.stageSize,
			baseMask: layoutCache.maskRect,
			cursorTelemetry,
		};
		for (let frame = 0; frame <= 24; frame += 1) {
			const timeMs = (frame * 1000) / 24;
			motion.updateAnimationState(timeMs);
			const expected = preview(options, timeMs);
			expect(motion.animationState.focusX).toBeCloseTo(expected.target.focus.cx, 10);
			expect(motion.animationState.x).toBeCloseTo(expected.transform.x, 6);
			expect(motion.animationState.y).toBeCloseTo(expected.transform.y, 6);
		}
		expect(motion.animationState.focusX).toBeCloseTo(0.65);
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

	// Timeline [0,1000) plays source [0,1000), then resumes at source 2000:
	// source [1000,2000) is removed footage.
	const cutClips: ClipRegion[] = [
		{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1 },
		{ id: "b", startMs: 1000, endMs: 2000, sourceStartMs: 2000, speed: 1 },
	];
	const stageSize = { width: 1080, height: 1920 };
	const baseMask = { x: 0, y: 656.25, width: 1080, height: 607.5 };

	it("never samples cursor telemetry from removed footage across a cut", () => {
		// Removed footage has the cursor at 0.62 (outside the centered safe
		// zone); kept footage stays inside it. Sampling the removed interval
		// would leave the focus at 0.62 after the cut.
		const cursorTelemetry = [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: 1000, cx: 0.5, cy: 0.5 },
			{ timeMs: 1400, cx: 0.62, cy: 0.5 },
			{ timeMs: 1900, cx: 0.62, cy: 0.5 },
			{ timeMs: 2000, cx: 0.57, cy: 0.5 },
			{ timeMs: 3000, cx: 0.57, cy: 0.5 },
		];
		const layoutCache = { stageSize, maskRect: baseMask };
		const motion = new FrameMotion({
			scene: { cameraContainer: {} },
			geometry: { layoutCache },
			config: {
				zoomRegions: [],
				portraitMouseFollow: true,
				cursorTelemetry,
				clipRegions: cutClips,
				timelineEffects: true,
			},
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any);
		for (let frame = 0; frame <= 60; frame += 1) {
			motion.updateAnimationState((frame * 1000) / 30);
		}
		expect(motion.animationState.focusX).toBeCloseTo(0.5);

		// Legacy export path shares the same clock and clip mapping.
		const legacyContext = {
			cameraContainer: {},
			layoutCache,
			config: {
				zoomRegions: [],
				portraitMouseFollow: true,
				cursorTelemetry,
				clipRegions: cutClips,
				timelineEffects: true,
			},
			cursorFollowCamera: createCursorFollowCameraState(),
			animationState: {
				scale: 1,
				appliedScale: 1,
				focusX: 0.5,
				focusY: 0.5,
				progress: 0,
				x: 0,
				y: 0,
			},
			lastContentTimeMs: null,
			lastCursorTimeMs: null,
			springScale: createSpringState(1),
			springX: createSpringState(0),
			springY: createSpringState(0),
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any;
		for (let frame = 0; frame <= 48; frame += 1) {
			updateLegacyAnimationState(legacyContext, (frame * 1000) / 24);
		}
		expect(legacyContext.animationState.focusX).toBeCloseTo(0.5);
	});

	it.each([
		{ firstEnd: 1000, nextStart: 2000, sourceStart: 3000, sample: 3000 },
		{ firstEnd: 1017, nextStart: 1017, sourceStart: 2000, sample: 1900 },
		// With sparse telemetry, neither retained clip has a sample at the cut.
		{ firstEnd: 1017, nextStart: 1017, sourceStart: 2000, sample: 1900, inset: 16 },
	])("ignores removed telemetry after a clip ending at $firstEnd ms", ({
		firstEnd,
		nextStart,
		sourceStart,
		sample,
		inset = 0,
	}) => {
		// A gap or a fractional grid step just before a cut must not read
		// the removed cursor at 0.62 and shift the retained framing.
		const clips: ClipRegion[] = [
			{ id: "a", startMs: 0, endMs: firstEnd, sourceStartMs: 0, speed: 1 },
			{ id: "b", startMs: nextStart, endMs: 3000, sourceStartMs: sourceStart, speed: 1 },
		];
		const cursorTelemetry = [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: firstEnd - 1 - inset, cx: 0.5, cy: 0.5 },
			{ timeMs: firstEnd, cx: 0.62, cy: 0.5 },
			{ timeMs: sourceStart - 1, cx: 0.62, cy: 0.5 },
			{ timeMs: sourceStart + inset, cx: 0.57, cy: 0.5 },
			{ timeMs: 4000, cx: 0.57, cy: 0.5 },
		];
		// Preview sampler.
		const preview = createCameraSampler();
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			stageSize,
			baseMask,
			clipRegions: clips,
			cursorTelemetry,
		};
		for (let t = 0; t <= sample; t += 1000 / 60) preview(options, t);
		expect(preview(options, sample).target.focus.cx).toBeCloseTo(0.5);

		// Modern export path.
		const layoutCache = { stageSize, maskRect: baseMask };
		const motion = new FrameMotion({
			scene: { cameraContainer: {} },
			geometry: { layoutCache },
			config: {
				zoomRegions: [],
				portraitMouseFollow: true,
				cursorTelemetry,
				clipRegions: clips,
				timelineEffects: true,
			},
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any);
		for (let frame = 0; frame <= (sample * 60) / 1000; frame += 1) {
			motion.updateAnimationState((frame * 1000) / 60);
		}
		expect(motion.animationState.focusX).toBeCloseTo(0.5);

		// Legacy export path.
		const legacyContext = {
			cameraContainer: {},
			layoutCache,
			config: {
				zoomRegions: [],
				portraitMouseFollow: true,
				cursorTelemetry,
				clipRegions: clips,
				timelineEffects: true,
			},
			cursorFollowCamera: createCursorFollowCameraState(),
			animationState: {
				scale: 1,
				appliedScale: 1,
				focusX: 0.5,
				focusY: 0.5,
				progress: 0,
				x: 0,
				y: 0,
			},
			lastContentTimeMs: null,
			lastCursorTimeMs: null,
			springScale: createSpringState(1),
			springX: createSpringState(0),
			springY: createSpringState(0),
			// biome-ignore lint/suspicious/noExplicitAny: minimal test doubles
		} as any;
		for (let frame = 0; frame <= (sample * 60) / 1000; frame += 1) {
			updateLegacyAnimationState(legacyContext, (frame * 1000) / 60);
		}
		expect(legacyContext.animationState.focusX).toBeCloseTo(0.5);
	});

	it("edited-clip seek replays portrait camera history", () => {
		// Focus moves to 0.65 before the cut; after the cut the cursor at
		// 0.58 is inside that safe zone, so continuous playback retains
		// 0.65. A fresh seek must land on the same pose, not recenter.
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			stageSize,
			baseMask,
			clipRegions: cutClips,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 499, cx: 0.5, cy: 0.5 },
				{ timeMs: 500, cx: 0.65, cy: 0.5 },
				{ timeMs: 1000, cx: 0.65, cy: 0.5 },
				{ timeMs: 2000, cx: 0.58, cy: 0.5 },
				{ timeMs: 3000, cx: 0.58, cy: 0.5 },
			],
		};
		const continuous = createCameraSampler();
		for (let t = 0; t <= 1500; t += 100) continuous(options, t);
		const expected = continuous(options, 1500);
		expect(expected.target.focus.cx).toBeCloseTo(0.65);
		expect(createCameraSampler()(options, 1500)).toEqual(expected);
	});

	it("backward seek restores a checkpoint with identical framing", () => {
		const options = {
			zoomRegions: [],
			portraitMouseFollow: true,
			stageSize,
			baseMask,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 30_000, cx: 0.85, cy: 0.5 },
				{ timeMs: 60_000, cx: 0.3, cy: 0.5 },
				{ timeMs: 90_000, cx: 0.7, cy: 0.5 },
				{ timeMs: 120_000, cx: 0.55, cy: 0.5 },
			],
		};
		const sample = createCameraSampler();
		for (let t = 0; t <= 120_000; t += 1000) sample(options, t);
		const startedAt = performance.now();
		const seeked = sample(options, 61_000);
		const seekMs = performance.now() - startedAt;
		// Same pose as a from-scratch replay, without re-stepping the prefix.
		expect(seeked).toEqual(createCameraSampler()(options, 61_000));
		expect(seekMs).toBeLessThan(50);
		// And forward playback from the restored state stays in sync.
		expect(sample(options, 62_000)).toEqual(createCameraSampler()(options, 62_000));
	});
});

it("keeps submillisecond auto-zoom decisions identical with an identity clip when portrait follow is off", () => {
	const edge = 0.5 + 1 / (4 * 1.8);
	const zoom: ZoomRegion = {
		id: "zoom",
		startMs: 0,
		endMs: 5000,
		mode: "auto",
		depth: 3,
		focus: { cx: 0.5, cy: 0.5 },
	};
	const options = {
		zoomRegions: [zoom],
		stageSize: { width: 960, height: 540 },
		baseMask: { x: 0, y: 0, width: 960, height: 540 },
		cursorTelemetry: [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: 1200, cx: edge - 0.01, cy: 0.5 },
			{ timeMs: 1217, cx: edge + 0.0001, cy: 0.5 },
			{ timeMs: 1233, cx: edge - 0.02, cy: 0.5 },
			{ timeMs: 5000, cx: edge - 0.02, cy: 0.5 },
		],
	};
	const clipRegions: ClipRegion[] = [
		{ id: "clip", startMs: 0, endMs: 5000, sourceStartMs: 0, speed: 1 },
	];
	const preview = createCameraSampler()(options, 2000);
	expect(createCameraSampler()({ ...options, clipRegions }, 2000)).toEqual(preview);
});
