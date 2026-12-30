import { expect, it, vi } from "vitest";
import { updateAnimationState } from "@/lib/exporter/legacyFrameLayout";
import { FrameMotion } from "@/lib/exporter/modernFrameMotion";
import { CURSOR_MOTION_PRESETS } from "../cursorMotionPresets";
import type { AnnotationRegion, ClipRegion, ZoomRegion } from "../types";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { computePaddedLayout } from "./layoutUtils";
import { createCameraSampler } from "./mediaMotion";
import { createSpringState } from "./motionSmoothing";
import { createPortraitPan, type PortraitPanOptions, shouldFollowPortrait } from "./portraitPan";

const full = { x: 0, y: 0, width: 1, height: 1 };
const params = {
	width: 1080,
	height: 1920,
	padding: 0,
	cropRegion: full,
	videoWidth: 1920,
	videoHeight: 1080,
};
const point = (timeMs: number, cx: number) => ({ timeMs, cx, cy: 0.5 });
const manual: ZoomRegion = {
	id: "zoom",
	startMs: 500,
	endMs: 2500,
	mode: "manual",
	depth: 3,
	focus: { cx: 0.4, cy: 0.5 },
};
function setup(padding = 0, cropRegion = full) {
	const layout = computePaddedLayout({
		...params,
		padding,
		cropRegion,
		portraitMouseFollow: true,
	});
	const mask = {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
		sourceCrop: layout.visibleCrop,
		portraitSource: layout.portraitSource,
	};
	return { mask, sprite: { x: layout.spriteX }, pan: createPortraitPan() };
}
it("requires a portrait canvas and cursor data, leaving fixed redactions alone", () => {
	const points = [point(0, 0.4)];
	expect(shouldFollowPortrait(9 / 16, points, [])).toBe(true);
	expect(shouldFollowPortrait(9 / 16, [], [])).toBe(false);
	expect(shouldFollowPortrait(1, points, [])).toBe(false);
	expect(shouldFollowPortrait(16 / 9, points, [])).toBe(false);
	expect(shouldFollowPortrait(9 / 16, points, [{ type: "blur" } as AnnotationRegion])).toBe(
		false,
	);
	expect(
		computePaddedLayout({ ...params, portraitMouseFollow: true, videoWidth: 400 }).visibleCrop,
	).toEqual(full);
});
it.each([
	0, 1, 20,
])("keeps %i percent padding fixed while following inside the frame", (padding) => {
	const { mask, sprite, pan } = setup(padding);
	const reference = computePaddedLayout({
		...params,
		videoWidth: 1080,
		videoHeight: 1920,
		padding,
	});
	const options = {
		zoomRegions: [],
		cursorTelemetry: [point(0, 0.02), point(1000, 0.98), point(4000, 0.98)],
	};
	pan(mask, sprite, options, 0);
	expect(sprite.x).toBeCloseTo(mask.x);
	pan(mask, sprite, options, 4000);
	expect(mask.sourceCrop.x + mask.sourceCrop.width).toBeCloseTo(1);
	expect(sprite.x + reference.fullVideoDisplayWidth / mask.sourceCrop.width).toBeCloseTo(
		mask.x + mask.width,
	);
	expect(mask.width).toBeCloseTo(reference.croppedDisplayWidth);
	expect(mask.height).toBeCloseTo(reference.croppedDisplayHeight);
	expect(mask.x).toBeCloseTo(reference.centerOffsetX);
	expect(mask.y).toBeCloseTo(reference.centerOffsetY);
});
it("uses the outer quarter of the visible crop and eases without crossing a user crop", () => {
	const crop = { ...full, x: 0.1, width: 0.8 };
	const { mask, sprite, pan } = setup(0, crop);
	const edge = 0.5 + mask.sourceCrop.width / 4;
	const options = {
		zoomRegions: [],
		cursorTelemetry: [
			point(0, edge - 0.001),
			point(1000, edge - 0.001),
			point(1017, 0.89),
			point(4000, 0.89),
		],
	};
	pan(mask, sprite, options, 1000);
	const start = mask.sourceCrop.x;
	expect(start + mask.sourceCrop.width / 2).toBeCloseTo(0.5);
	pan(mask, sprite, options, 1050);
	const moving = mask.sourceCrop.x;
	expect(moving).toBeGreaterThan(start);
	pan(mask, sprite, options, 4000);
	expect(mask.sourceCrop.x).toBeGreaterThan(moving);
	expect(mask.sourceCrop.x + mask.sourceCrop.width).toBeCloseTo(0.9);
});
it("holds a manual zoom on its subject and follows again after the edit", () => {
	const { mask, sprite, pan } = setup();
	const options = {
		zoomRegions: [manual],
		cursorTelemetry: [point(0, 0.5), point(600, 0.5), point(1000, 0.9), point(5000, 0.9)],
	};
	pan(mask, sprite, options, 1800);
	expect(mask.sourceCrop.x + mask.sourceCrop.width / 2).toBeCloseTo(0.5);
	pan(mask, sprite, options, 5000);
	expect(mask.sourceCrop.x + mask.sourceCrop.width).toBeCloseTo(1);
});
it("yields during a cold portrait seek, follows a changed playhead and matches export", () => {
	const preview = setup(),
		output = setup();
	const config = {
		zoomRegions: [manual],
		cursorTelemetry: [point(0, 0.1), point(40000, 0.85), point(3600000, 0.2)],
	};
	const before = preview.sprite.x;
	const pending = vi.fn();
	const now = vi.spyOn(performance, "now");
	let tick = 0;
	now.mockImplementation(() => (tick += 5));
	try {
		expect(preview.pan(preview.mask, preview.sprite, config, 3600000, pending)).toBeUndefined();
		expect(pending).toHaveBeenCalledTimes(1);
		expect(preview.sprite.x).toBe(before);
		for (let i = 0; i < 10; i++) {
			if (preview.pan(preview.mask, preview.sprite, config, 40000, pending)) break;
		}
		output.pan(output.mask, output.sprite, config, 40000);
		expect(preview.sprite.x).toEqual(output.sprite.x);
		expect(preview.mask.sourceCrop).toEqual(output.mask.sourceCrop);
	} finally {
		now.mockRestore();
	}
});
function createExportPair(config: PortraitPanOptions, padding = 0) {
	const { mask, sprite } = setup(padding);
	const layoutCache = { stageSize: params, maskRect: mask };
	const motion = new FrameMotion({
		scene: { cameraContainer: {}, videoSprite: sprite },
		geometry: { layoutCache },
		config,
	} as unknown as ConstructorParameters<typeof FrameMotion>[0]);
	const legacy = {
		cameraContainer: {},
		videoSprite: sprite,
		layoutCache,
		config,
		cursorFollowCamera: createCursorFollowCameraState(),
		animationState: { ...motion.animationState },
		lastContentTimeMs: null,
		springScale: createSpringState(1),
		springX: createSpringState(),
		springY: createSpringState(),
	};
	return { motion, legacy, mask };
}

it.each([
	"auto",
	"manual",
] as const)("preserves %s zoom depth over the padded crop in both export paths", (mode) => {
	const config = {
		zoomInDurationMs: 150,
		zoomOutDurationMs: 150,
		zoomRegions: [{ ...manual, mode, endMs: 15000 }],
		cursorTelemetry: [point(0, 0.5), point(5000, 0.5)],
	};
	const { motion, legacy } = createExportPair(config, 20);
	motion.updateAnimationState(7000);
	updateAnimationState(legacy as unknown as Parameters<typeof updateAnimationState>[0], 7000);
	expect(motion.animationState.appliedScale).toBeCloseTo(1.8);
	expect(legacy.animationState.appliedScale).toBeCloseTo(1.8);
	if (mode === "manual") expect(motion.animationState.focusX).toBeCloseTo(0.4);
});
it.each([1000, 1017, 2000])("ignores cut samples and timeline gaps before %i ms", (nextStart) => {
	const clips: ClipRegion[] = [
		{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1 },
		{ id: "b", startMs: nextStart, endMs: 3000, sourceStartMs: 3000, speed: 1 },
	];
	const { mask, sprite, pan } = setup();
	pan(
		mask,
		sprite,
		{
			zoomRegions: [],
			clipRegions: clips,
			cursorTelemetry: [
				point(0, 0.5),
				point(985, 0.5),
				point(1000, 0.9),
				point(2999, 0.9),
				point(3020, 0.5),
				point(4500, 0.5),
			],
		},
		2500,
	);
	expect(mask.sourceCrop.x + mask.sourceCrop.width / 2).toBeCloseTo(0.5);
});
it("captures a safe-zone crossing between encoded frames and restores the same pan after a seek", () => {
	const options = {
		zoomRegions: [],
		cursorTelemetry: [
			point(0, 0.5),
			point(1000 / 60, 0.65),
			point(1000 / 30, 0.58),
			point(7000, 0.58),
			point(12000, 0.2),
		],
	};
	const { mask, sprite, pan } = setup();
	for (let frame = 0; frame <= 24 * 12; frame++) pan(mask, sprite, options, (frame * 1000) / 24);
	pan(mask, sprite, options, 6100);
	const fresh = setup();
	fresh.pan(fresh.mask, fresh.sprite, options, 6100);
	expect(sprite.x).toBeCloseTo(fresh.sprite.x, 8);
	expect(mask.sourceCrop.x + mask.sourceCrop.width / 2).toBeCloseTo(0.65);
});

it.each([
	false,
	true,
])("replays the same zoom on a seek while the crop pans (retimed: %s)", (retimed) => {
	const config = {
		zoomRegions: [
			{ ...manual, mode: "auto" as const, focus: { cx: 0.5, cy: 0.5 }, endMs: 15000 },
		],
		cursorTelemetry: [
			[0, 0.5, 0.1],
			[1000, 0.5, 0.1],
			[1100, 0.5, 0.4],
			[3000, 0.5, 0.4],
			[4500, 0.8, 0.4],
			[15000, 0.8, 0.4],
		].map(([t, cx, cy]) => ({ timeMs: retimed ? 2000 + 2 * t : t, cx, cy })),
		clipRegions: retimed
			? [{ id: "clip", startMs: 0, endMs: 15000, sourceStartMs: 2000, speed: 2 }]
			: undefined,
		timelineEffects: retimed,
	};
	const played = createExportPair(config);
	for (let i = 0; i <= 7 * 24; i++) played.motion.updateAnimationState((i * 1000) / 24);
	const sought = createExportPair(config);
	sought.motion.updateAnimationState(7000);
	updateAnimationState(
		sought.legacy as unknown as Parameters<typeof updateAnimationState>[0],
		7000,
	);
	const { mask, sprite, pan } = setup();
	const frameAt = pan(mask, sprite, config, 7000);
	const preview = createCameraSampler()(
		{ ...config, baseMask: mask, stageSize: params, frameAt, sourceCrop: mask.portraitSource },
		7000,
	);
	expect(preview.transform).toEqual({
		x: played.motion.animationState.x,
		y: played.motion.animationState.y,
		scale: played.motion.animationState.appliedScale,
	});
	// The cursor moved down but stayed within the upper safe zone. Its horizontal motion alone
	// must not reset the zoom's vertical focus to the saved midpoint.
	expect(played.mask.sourceCrop.x).toBeGreaterThan(0.5);
	expect(played.motion.animationState.focusY).toBeCloseTo(1 / (2 * 1.8));
	expect(sought.motion.animationState).toEqual(played.motion.animationState);
	expect(sought.legacy.animationState).toEqual(played.motion.animationState);
});

it("applies the selected motion preset to the portrait pan and retains its crop across a paused resize", () => {
	const config = {
		zoomRegions: [],
		cursorTelemetry: [point(0, 0.5), point(1000, 0.5), point(1017, 0.9), point(3000, 0.9)],
	};
	const { mask, sprite, pan } = setup();
	pan(mask, sprite, { ...config, ...CURSOR_MOTION_PRESETS.focused }, 1200);
	const focused = mask.sourceCrop.x;
	const cinematic = { ...config, ...CURSOR_MOTION_PRESETS.smooth };
	pan(mask, sprite, cinematic, 1200);
	expect(mask.sourceCrop.x).toBeLessThan(focused);
	const resized = setup();
	resized.mask.width *= 0.8;
	pan(resized.mask, resized.sprite, cinematic, 1200);
	expect(resized.mask.sourceCrop).toEqual(mask.sourceCrop);
	expect(resized.sprite.x).toBeCloseTo(sprite.x * 0.8);
});
