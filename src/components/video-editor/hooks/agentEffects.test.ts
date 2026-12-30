import { afterEach, expect, it, vi } from "vitest";
import { renderAnnotations } from "@/lib/exporter/annotationRenderer";
import {
	type AnnotationMotion,
	annotationMotionBounds,
	resolveAnnotationMotion,
} from "../annotationMotion";
import { rippleRegions } from "../clipSequence";
import { normalizeProjectOverlayRegions } from "../projectOverlayRegionsNormalization";
import {
	type AnnotationRegion,
	type CursorTelemetryPoint,
	DEFAULT_ANNOTATION_STYLE,
} from "../types";
import { planRetake } from "./agentBatchRetake";
import { agentEffects } from "./agentEffects";

const start = { atMs: 0, dx: 0, dy: 0, scale: 1, rotation: 0, opacity: 0 };
const motion: AnnotationMotion = {
	anchor: "overlay",
	trigger: "start",
	easing: "linear",
	keys: [start, { ...start, atMs: 400, dx: 20, opacity: 1, scale: 2, rotation: 180 }],
};
const overlay: AnnotationRegion = {
	id: "label",
	type: "image",
	startMs: 200,
	endMs: 1800,
	position: { x: 10, y: 20 },
	size: { width: 20, height: 10 },
	style: DEFAULT_ANNOTATION_STYLE,
	content: "data:image/png;base64,AA==",
	zIndex: 1,
	motion,
};
const cursor: CursorTelemetryPoint[] = [
	{ timeMs: 100, cx: 0.2, cy: 0.5 },
	{ timeMs: 300, cx: 0.5, cy: 0.5, interactionType: "click" },
	{ timeMs: 700, cx: 0.7, cy: 0.5 },
];
afterEach(() => vi.unstubAllGlobals());
it("interpolates on the media clock and rotates around the padded recording center of the overlay", () => {
	const midpoint = resolveAnnotationMotion(overlay, 400);
	expect(midpoint).toEqual({ x: 20, y: 20, opacity: 0.5, scale: 1.5, rotation: 90 });
	expect(annotationMotionBounds(overlay, midpoint, 2).height).toBeCloseTo(60);
	expect(resolveAnnotationMotion(overlay, 1400).x).toBe(30);
	expect(resolveAnnotationMotion(overlay, 200).opacity).toBe(0);
});
it("tracks cropped telemetry and replays only requested presses, even after seeking back", () => {
	const a: AnnotationRegion = {
		...overlay,
		motion: { ...motion, anchor: "cursor", trigger: "press" },
	};
	expect(resolveAnnotationMotion(a, 800, cursor, 710).opacity).toBe(0);
	const pose = resolveAnnotationMotion(a, 800, cursor, 500, {
		x: 0.3,
		y: 0,
		width: 0.6,
		height: 1,
	});
	expect(pose.x).toBeCloseTo(50);
	expect(pose.opacity).toBe(0.5);
	expect(resolveAnnotationMotion(a, 800, cursor, 200).opacity).toBe(0);
	expect(
		resolveAnnotationMotion(a, 800, cursor, 500, { x: 0, y: 0, width: 0.4, height: 1 }).opacity,
	).toBe(0);
});
it("persists valid animation only and keeps privacy masks fixed", () => {
	const normalized = normalizeProjectOverlayRegions({
		annotationRegions: [
			overlay,
			{ ...overlay, type: "blur" },
			{
				...overlay,
				motion: { ...motion, keys: [start, { ...start, atMs: 4, scale: Infinity }] },
			},
		],
	}).normalizedAnnotationRegions;
	expect(normalized.map((a) => a.motion)).toEqual([motion, undefined, undefined]);
});
it("composes transformed images in Canvas exports including scene scale", async () => {
	const ctx = {
		save: vi.fn(),
		restore: vi.fn(),
		translate: vi.fn(),
		rotate: vi.fn(),
		scale: vi.fn(),
		drawImage: vi.fn(),
		globalAlpha: 1,
	};
	const imageCache = new Map([
		[overlay.content, { width: 200, height: 100 } as HTMLImageElement],
	]);
	await renderAnnotations(
		ctx as unknown as CanvasRenderingContext2D,
		[overlay],
		1920,
		1080,
		400,
		1,
		{ imageCache },
		{ scale: 2, x: 10, y: 20 },
		{ x: 10, y: 10, width: 1000, height: 500 },
	);
	expect(ctx.translate).toHaveBeenNthCalledWith(1, 630, 290);
	expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
	expect(ctx.scale).toHaveBeenCalledWith(1.5, 1.5);
	expect(ctx.drawImage).toHaveBeenCalledOnce();
	expect(ctx.restore).toHaveBeenCalledOnce();
});
it("creates a layered PNG in one edit and allows the animation to be removed", () => {
	const ctx = { beginPath: vi.fn(), ellipse: vi.fn(), fill: vi.fn(), roundRect: vi.fn() };
	vi.stubGlobal("document", {
		createElement: () => ({ getContext: () => ctx, toDataURL: () => overlay.content }),
	});
	const t = {
		clipRegions: [{ startMs: 0, endMs: 2000 }],
		annotationRegions: [overlay],
		setAnnotationRegions: vi.fn(),
	};
	const input = {
		t,
		editing: { cursor: { normalizedCursorTelemetry: cursor } },
		nextLayer: { current: 2 },
	} as unknown as Parameters<typeof agentEffects>[0];
	const bounds = { x: 0, y: 0, width: 100, height: 100 };
	const result = agentEffects(input, {
		action: "effects",
		op: "draw",
		...bounds,
		aspect: 1,
		startMs: 200,
		endMs: 800,
		motion,
		layers: [
			{ kind: "ellipse", ...bounds, color: "#000000" },
			{ kind: "rectangle", ...bounds, radius: 30, color: "#11111180" },
		],
	});
	expect(result.applied).toBe("draw");
	expect(ctx.fill).toHaveBeenCalledTimes(2);
	expect(t.setAnnotationRegions).toHaveBeenCalledOnce();
	const created = t.setAnnotationRegions.mock.calls[0][0][1];
	expect(created).not.toHaveProperty("imageContent");
	const reopened = normalizeProjectOverlayRegions({ annotationRegions: [created] });
	expect(reopened.normalizedAnnotationRegions[0]).toMatchObject({
		type: "image",
		content: overlay.content,
		motion,
	});
	agentEffects(input, { action: "effects", op: "clear", id: overlay.id });
	expect(t.setAnnotationRegions.mock.calls[1][0][0].motion).toBeUndefined();
});

it("positions Pixi sprites at the same center as the Canvas fallback", async () => {
	vi.doMock("pixi.js", () => ({}));
	try {
		const { FrameAnnotations } = await import("@/lib/exporter/modernFrameAnnotations");
		const maskRect = { x: 10, y: 10, width: 1000, height: 500 };
		const layer = new FrameAnnotations({
			config: {},
			geometry: { layoutCache: { maskRect } },
		} as unknown as ConstructorParameters<typeof FrameAnnotations>[0]);
		const sprite = {
			scale: { set: vi.fn() },
			pivot: { set: vi.fn() },
			position: { set: vi.fn() },
			alpha: 1,
			angle: 0,
			visible: false,
		};
		layer.annotationSprites.push({
			annotation: overlay,
			sprite,
		} as unknown as (typeof layer.annotationSprites)[number]);
		layer.updateAnnotationLayer(400, 900);
		expect(sprite.alpha).toBe(0.5);
		expect(sprite.scale.set).toHaveBeenCalledWith(1.5);
		expect(sprite.pivot.set).toHaveBeenCalledWith(100, 25);
		expect(sprite.position.set).toHaveBeenCalledWith(310, 135);
		expect(sprite.angle).toBe(90);
		layer.updateAnnotationLayer(1900);
		expect(sprite.visible).toBe(false);
	} finally {
		vi.doUnmock("pixi.js");
	}
});
it("requires a press within the edited overlay span, including repeated footage", () => {
	const input = {
		t: {
			annotationRegions: [overlay],
			setAnnotationRegions: vi.fn(),
			clipRegions: [{ id: "a", startMs: 0, endMs: 1000, speed: 2, sourceStartMs: 0 }],
		},
		editing: { cursor: { normalizedCursorTelemetry: cursor } },
	} as unknown as Parameters<typeof agentEffects>[0];
	const edit = {
		action: "effects",
		op: "animate",
		id: overlay.id,
		motion: { ...motion, trigger: "press" },
	} as const;
	expect(agentEffects(input, edit)).toHaveProperty("error");
	input.t.clipRegions.push({ ...input.t.clipRegions[0], id: "b", startMs: 1000, endMs: 2000 });
	expect(agentEffects(input, edit)).toHaveProperty("applied");
});
it("preserves the original animated pose through speed changes, trims and retakes", () => {
	const clip = { id: "c", startMs: 0, endMs: 2000, speed: 1 };
	const [fast] = rippleRegions([overlay], [clip], [{ ...clip, endMs: 1000, speed: 2 }]);
	expect(resolveAnnotationMotion(fast, 200)).toEqual(resolveAnnotationMotion(overlay, 400));
	const [trimmed] = rippleRegions(
		[overlay],
		[clip],
		[{ ...clip, sourceStartMs: 400, endMs: 1600 }],
	);
	expect(resolveAnnotationMotion(trimmed, 0)).toEqual(resolveAnnotationMotion(overlay, 400));
	const { annotationRegions } = planRetake(
		{
			annotationRegions: [overlay],
			clipRegions: [clip],
			zoomRegions: [],
			audioRegions: [],
			sourceAudioTrackSettingsByClip: {},
		},
		{ startMs: 300, endMs: 600 },
		{ ...clip, id: "new", endMs: 300 },
	);
	expect(resolveAnnotationMotion(annotationRegions[1], 600)).toEqual(
		resolveAnnotationMotion(overlay, 600),
	);
});

it("uses the latest press on the active clip's timeline even while another button is held", () => {
	const a: AnnotationRegion = { ...overlay, motion: { ...motion, trigger: "press" } };
	const clicks: CursorTelemetryPoint[] = [
		{ timeMs: 10, cx: 0.5, cy: 0.5, interactionType: "click", mouseButton: 1 },
		{ timeMs: 150, cx: 0.5, cy: 0.5, interactionType: "right-click", mouseButton: 2 },
		{ timeMs: 190, cx: 0.5, cy: 0.5, interactionType: "mouseup", mouseButton: 2 },
	];
	const clips = [{ id: "copy", startMs: 200, endMs: 800, sourceStartMs: 100, speed: 2 }];
	expect(resolveAnnotationMotion(a, 300, clicks, 300, undefined, clips).opacity).toBeCloseTo(
		75 / 400,
	);
	expect(resolveAnnotationMotion(a, 210, clicks, 120, undefined, clips).opacity).toBe(0);
});

it("keeps a press through contiguous splits and the final endpoint, but not source cuts", () => {
	const effect: AnnotationRegion = { ...overlay, motion: { ...motion, trigger: "press" } };
	const press: CursorTelemetryPoint[] = [
		{ timeMs: 900, cx: 0.5, cy: 0.5, interactionType: "click" },
	];
	const left = { id: "left", startMs: 0, endMs: 500, speed: 2 };
	const right = { id: "right", startMs: 500, endMs: 1000, sourceStartMs: 1000, speed: 1 };
	expect(
		resolveAnnotationMotion(effect, 500, press, 1000, undefined, [left]).opacity,
	).toBeCloseTo(50 / 400);
	expect(
		resolveAnnotationMotion(effect, 600, press, 1100, undefined, [right, left]).opacity,
	).toBeCloseTo(150 / 400);
	expect(
		resolveAnnotationMotion(effect, 500, press, 1300, undefined, [
			left,
			{ ...right, sourceStartMs: 1300 },
		]).opacity,
	).toBe(0);
});

it("starts press animations after earlier holds in this clip", () => {
	const a: AnnotationRegion = { ...overlay, motion: { ...motion, trigger: "press" } };
	const clip = {
		id: "a",
		startMs: 0,
		endMs: 2000,
		speed: 1,
		freezeFrames: [{ id: "hold", offsetMs: 100, durationMs: 1000 }],
	};
	expect(resolveAnnotationMotion(a, 1500, cursor, 500, undefined, [clip]).opacity).toBe(0.5);
});

it("accepts a press shifted into the overlay by an earlier hold", () => {
	const input = {
		t: {
			annotationRegions: [overlay],
			setAnnotationRegions: vi.fn(),
			clipRegions: [
				{
					id: "a",
					startMs: 0,
					endMs: 2000,
					speed: 2,
					sourceStartMs: 0,
					freezeFrames: [{ id: "hold", offsetMs: 100, durationMs: 1000 }],
				},
			],
		},
		editing: { cursor: { normalizedCursorTelemetry: cursor } },
	} as unknown as Parameters<typeof agentEffects>[0];
	expect(
		agentEffects(input, {
			action: "effects",
			op: "animate",
			id: overlay.id,
			motion: { ...motion, trigger: "press" },
		}),
	).toHaveProperty("applied");
});

it("accepts a press on the final held frame and animates from the start of the hold", () => {
	const clip = {
		id: "a",
		startMs: 0,
		endMs: 1300,
		speed: 1,
		freezeFrames: [{ id: "hold", offsetMs: 300, durationMs: 1000 }],
	};
	const effect: AnnotationRegion = { ...overlay, motion: { ...motion, trigger: "press" } };
	const input = {
		t: { annotationRegions: [overlay], setAnnotationRegions: vi.fn(), clipRegions: [clip] },
		editing: { cursor: { normalizedCursorTelemetry: cursor } },
	} as unknown as Parameters<typeof agentEffects>[0];
	expect(
		agentEffects(input, {
			action: "effects",
			op: "animate",
			id: overlay.id,
			motion: { ...motion, trigger: "press" },
		}),
	).toHaveProperty("applied");
	expect(resolveAnnotationMotion(effect, 500, cursor, 300, undefined, [clip]).opacity).toBe(0.5);
});
