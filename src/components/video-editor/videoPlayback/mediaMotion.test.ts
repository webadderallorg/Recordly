import { expect, it } from "vitest";
import type { VideoExporterConfig } from "@/lib/exporter/modernVideoExporterConfig";
import { metalSourceTimes } from "@/lib/exporter/nativeExportTimeline";
import { getNativeStaticLayoutZoomTelemetry } from "@/lib/exporter/nativeStaticLayoutOverlays";
import { CURSOR_MOTION_PRESETS } from "../cursorMotionPresets";
import { createCursorMotionSampler } from "./cursorMotionSampler";
import { DEFAULT_CURSOR_CONFIG } from "./cursorRenderConfig";
import { createCameraSampler } from "./mediaMotion";

const cursorTelemetry = [
	{ timeMs: 0, cx: 0.22, cy: 0.5 },
	{ timeMs: 1200, cx: 0.22, cy: 0.5 },
	{ timeMs: 1216, cx: 0.92, cy: 0.4 },
	{ timeMs: 1233, cx: 0.55, cy: 0.5 },
	{ timeMs: 3400, cx: 0.55, cy: 0.5 },
];
const options = {
	zoomRegions: [
		{
			id: "a",
			startMs: 50,
			endMs: 4000,
			mode: "auto" as const,
			depth: 3 as const,
			focus: { cx: 0.22, cy: 0.5 },
		},
	],
	stageSize: { width: 960, height: 540 },
	baseMask: { x: 80, y: 0, width: 800, height: 540 },
	cursorTelemetry,
};
it("keeps a safe-zone crossing between encoded frames when playback skips ticks or seeks", () => {
	const layout = {
		centerOffsetX: 160,
		centerOffsetY: 0,
		croppedDisplayWidth: 1600,
		croppedDisplayHeight: 1080,
	} as Parameters<typeof getNativeStaticLayoutZoomTelemetry>[1];
	const preview = createCameraSampler();
	for (const t of [0, 104, 1050, 1100, 1250, 1400, 3010, 1500]) {
		const pose = preview(options, t);
		const seek = createCameraSampler()(options, t);
		expect(pose).toEqual(seek);
	}
	const pose = preview(options, 1500);
	expect(pose.transform.x).toBeLessThan(-100);
	for (const frameRate of [24, 30, 60]) {
		const frames = getNativeStaticLayoutZoomTelemetry(
			{
				...options,
				width: 1920,
				height: 1080,
				frameRate,
				nativeMetalExport: true,
			} as VideoExporterConfig,
			layout,
			1.5 * frameRate + 1,
		)!;
		const last = frames[frames.length - 1];
		expect(last.x).toBeCloseTo(pose.transform.x * 2);
		expect(last.y).toBeCloseTo(pose.transform.y * 2);
		expect(last.previousTransform?.x).toBeCloseTo(pose.previousTransform.x * 2);
	}
});
it("keeps camera motion on retained frames when trimming only the tail in Metal", () => {
	const video = {
		width: 960,
		height: 540,
		frameRate: 30,
		duration: 6,
		codec: "h264",
		hasAudio: false,
	};
	const config = { ...options, ...video, nativeMetalExport: true } as VideoExporterConfig;
	const layout = {
		centerOffsetX: 80,
		centerOffsetY: 0,
		croppedDisplayWidth: 800,
		croppedDisplayHeight: 540,
	} as Parameters<typeof getNativeStaticLayoutZoomTelemetry>[1];
	const original = getNativeStaticLayoutZoomTelemetry(config, layout, 180)!;
	const trimmed = { ...config, trimRegions: [{ id: "tail", startMs: 5000, endMs: 6000 }] };
	const times = metalSourceTimes(trimmed, video, 150);
	const retained = getNativeStaticLayoutZoomTelemetry(trimmed, layout, 150, times)!;
	expect(retained[45].x).toBeCloseTo(original[45].x);
	expect(retained).toEqual(original.slice(0, 150));
});

it("samples the same cursor position and blur after a jump and at different display rates", () => {
	const sample = (times: number[]) => {
		const cursor = createCursorMotionSampler();
		return times
			.map((t) => cursor(cursorTelemetry, t, options.baseMask, DEFAULT_CURSOR_CONFIG))
			.at(-1);
	};
	const frame = sample([1250]);
	expect(frame).toBeDefined();
	expect(sample([0, 300, 1000, 1216, 1233, 1250])).toEqual(frame);
	expect(sample([2060, 1250])).toEqual(frame);
});

it("switches cursor visibility between motion ticks", () => {
	const samples = [
		{ timeMs: 0, cx: 0.2, cy: 0.5, cursorVisible: true },
		{ timeMs: 120, cx: 0.2, cy: 0.5, cursorVisible: false },
		{ timeMs: 140, cx: 0.8, cy: 0.5, cursorVisible: true },
	];
	const cursor = createCursorMotionSampler();
	expect(cursor(samples, 125, options.baseMask, DEFAULT_CURSOR_CONFIG)).toBeNull();
	expect(cursor(samples, 142, options.baseMask, DEFAULT_CURSOR_CONFIG)?.x).toBeCloseTo(0.8);
});
it("snaps to a Focused press without blending across the event", () => {
	const p = CURSOR_MOTION_PRESETS.focused;
	const settings = {
		sway: 0,
		smoothingFactor: p.cursorSmoothing,
		springTuning: {
			stiffnessMultiplier: p.cursorSpringStiffnessMultiplier,
			dampingMultiplier: p.cursorSpringDampingMultiplier,
			massMultiplier: p.cursorSpringMassMultiplier,
		},
	};
	const samples = [
		{ timeMs: 0, cx: 0.2, cy: 0.5 },
		{ timeMs: 117, cx: 0.2, cy: 0.5 },
		{ timeMs: 120, cx: 0.8, cy: 0.5, interactionType: "click" as const },
	];
	const cursor = createCursorMotionSampler();
	expect(cursor(samples, 117, options.baseMask, settings)?.x).toBeCloseTo(0.2);
	expect(cursor(samples, 125, options.baseMask, settings)?.x).toBeCloseTo(0.8);
	const reappearing = [
		{ timeMs: 0, cx: 0.2, cy: 0.5, cursorVisible: false },
		{ timeMs: 120, cx: 0.2, cy: 0.5, cursorVisible: true },
		{ timeMs: 130, cx: 0.8, cy: 0.5, interactionType: "click" as const },
	];
	expect(cursor(reappearing, 125, options.baseMask, settings)).not.toBeNull();
	const pressed = [
		...reappearing.slice(0, 2),
		{ ...reappearing[2], timeMs: 122 },
		{ timeMs: 130, cx: 0.2, cy: 0.5 },
	];
	expect(cursor(pressed, 125, options.baseMask, settings)?.x).toBeCloseTo(0.8);
});
it("replays frozen focus through an extended connected exit after a stall", () => {
	const region = options.zoomRegions[0];
	const input = {
		...options,
		connectZooms: true,
		zoomOutDurationMs: 4000,
		zoomRegions: [
			{ ...region, startMs: 0, endMs: 1000 },
			{ ...region, id: "b", startMs: 1100, endMs: 2100 },
		],
	};
	const continuous = createCameraSampler();
	const stalled = createCameraSampler();
	stalled(input, 1200);
	for (let t = 0; t < 3500; t += 100) continuous(input, t);
	expect(stalled(input, 3500)).toEqual(continuous(input, 3500));
});

it("tracks exact telemetry around a corner with smoothing disabled", () => {
	const samples = [
		{ timeMs: 0, cx: 0.2, cy: 0.2 },
		{ timeMs: 117, cx: 0.2, cy: 0.2 },
		{ timeMs: 120, cx: 0.8, cy: 0.2 },
		{ timeMs: 130, cx: 0.8, cy: 0.8 },
	];
	const frame = createCursorMotionSampler()(samples, 125, options.baseMask, {
		...DEFAULT_CURSOR_CONFIG,
		smoothingFactor: 0,
	});
	expect(frame?.x).toBeCloseTo(0.8);
	expect(frame?.y).toBeCloseTo(0.5);
});

it("keeps a slow cursor spring consistent after a seek", () => {
	const samples = [
		{ timeMs: 0, cx: 0.2, cy: 0.2 },
		{ timeMs: 3000, cx: 0.2, cy: 0.2 },
		{ timeMs: 3017, cx: 0.8, cy: 0.2 },
	];
	const settings = {
		sway: 0,
		smoothingFactor: 0.67,
		springTuning: { stiffnessMultiplier: 0.25, dampingMultiplier: 3, massMultiplier: 3 },
	};
	const continuous = createCursorMotionSampler();
	for (let t = 0; t < 5500; t += 100) continuous(samples, t, options.baseMask, settings);
	expect(createCursorMotionSampler()(samples, 5500, options.baseMask, settings)?.x).toBeCloseTo(
		continuous(samples, 5500, options.baseMask, settings)!.x,
		5,
	);
});
