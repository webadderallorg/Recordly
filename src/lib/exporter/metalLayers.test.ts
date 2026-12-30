import { expect, it, vi } from "vitest";
import { createAnnotation } from "@/components/video-editor/annotations/model";
import { shortcutPlacement } from "@/components/video-editor/annotations/shortcuts";
import {
	type AnnotationRegion,
	DEFAULT_ANNOTATION_STYLE,
	DEFAULT_AUTO_CAPTION_SETTINGS,
} from "@/components/video-editor/types";
import * as renderer from "./annotationRenderer";
import { buildMetalLayers } from "./metalLayers";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";

const mask = { x: 100, y: 50, width: 800, height: 400 };
const solid: AnnotationRegion = {
	id: "private",
	type: "blur",
	startMs: 100,
	endMs: 300,
	zIndex: 1,
	content: "",
	style: DEFAULT_ANNOTATION_STYLE,
	position: { x: 25, y: 25 },
	size: { width: 50, height: 50 },
	blurColor: "#fa0",
};
const config = {
	width: 1000,
	height: 500,
	frameRate: 10,
	cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	annotationRegions: [solid],
	clipRegions: [{ id: "clip", startMs: 0, endMs: 400, sourceStartMs: 2000, speed: 1 }],
} as VideoExporterConfig;

it("does not measure Metal captions with a fallback when the bundled font fails to load", async () => {
	const createElement = vi.fn();
	vi.stubGlobal("document", { fonts: { add: vi.fn() }, createElement });
	vi.stubGlobal(
		"FontFace",
		class {
			async load() {
				throw new Error("Caption font unavailable");
			}
		},
	);
	try {
		await expect(
			buildMetalLayers(
				{
					...config,
					autoCaptions: [{ id: "caption", text: "hello", startMs: 0, endMs: 1000 }],
					autoCaptionSettings: {
						...DEFAULT_AUTO_CAPTION_SETTINGS,
						enabled: true,
						style: "tiktok",
					},
				},
				mask,
				undefined,
				undefined,
				1,
				vi.fn(),
			),
		).rejects.toThrow("Caption font unavailable");
		expect(createElement).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("redacts source pixels and the zoomed output at both mask boundaries, skipping gaps", async () => {
	const poses = Array.from({ length: 4 }, (_, i) => ({
		timeMs: i * 100,
		x: -500,
		y: -250,
		scale: 2,
	}));
	const layers = await buildMetalLayers(
		config,
		mask,
		poses,
		new Float64Array([2, 2.1, -1, 2.3]),
		4,
		vi.fn(),
	);
	expect(layers?.images).toEqual([]);
	const commands = layers!.commands;
	expect(commands.length).toBe(48);
	for (const [n, frame] of [1, 3].entries()) {
		const source = commands.subarray(n * 24, n * 24 + 12);
		const scene = commands.subarray(n * 24 + 12, n * 24 + 24);
		expect(Array.from(source.slice(0, 3))).toEqual([frame, 4, 0xffaa00]);
		expect(Array.from(source.slice(4, 8))).toEqual([0.25, 0.25, 0.5, 0.5]);
		expect(Array.from(scene.slice(0, 3))).toEqual([frame, 6, 0xffaa00]);
		expect(Array.from(scene.slice(4, 8))).toEqual([0.1, 0.1, 0.8, 0.8].map(Math.fround));
	}
});
it("keeps a translucent mask on the shared renderer instead of dropping its tint", async () => {
	await expect(
		buildMetalLayers(
			{ ...config, annotationRegions: [{ ...solid, blurColor: "#11223388" }] },
			mask,
			undefined,
			undefined,
			4,
			vi.fn(),
		),
	).rejects.toThrow(/tint/);
});

it("skips disabled spotlights before creating Metal textures or drawing commands", async () => {
	const spotlight = { ...solid, type: "spotlight" as const, disabled: true };
	expect(
		await buildMetalLayers(
			{ ...config, annotationRegions: [spotlight] },
			mask,
			undefined,
			undefined,
			4,
			vi.fn(),
		),
	).toBeUndefined();
});

it("pins shortcut textures to the output frame and shrinks them with zoom", async () => {
	const stub = vi
		.spyOn(renderer, "renderAnnotationToCanvas")
		.mockResolvedValue({ toDataURL: () => "data:image/png;base64,AA==" } as HTMLCanvasElement);
	try {
		const shortcut = createAnnotation({ id: "keys", type: "shortcut", content: "Cmd+C" });
		const result = await buildMetalLayers(
			{ ...config, annotationRegions: [shortcut] },
			mask,
			[
				{ timeMs: 0, scale: 1, x: 0, y: 0 },
				{ timeMs: 100, scale: 2, x: -900, y: -200 },
			],
			undefined,
			2,
			vi.fn(),
		);
		const commands = result!.commands;
		expect(Array.from(commands.slice(4, 8))).toEqual([500, 390, 240, 50]);
		expect(Array.from(commands.slice(16, 20))).toEqual([500, 390, 240, 50]);
		expect(commands[20]).toBeCloseTo(Math.sqrt(2));
	} finally {
		stub.mockRestore();
	}
});

it("blurs only the shortcut reveal and lands the Metal press on its frame", async () => {
	const stub = vi
		.spyOn(renderer, "renderAnnotationToCanvas")
		.mockResolvedValue({ toDataURL: () => "data:image/png;base64,AA==" } as HTMLCanvasElement);
	try {
		const { startMs, placement } = shortcutPlacement(150, 0);
		const shortcut = createAnnotation({
			id: "key",
			type: "shortcut",
			content: "Escape",
			startMs,
			...placement,
		});
		const result = await buildMetalLayers(
			{ ...config, frameRate: 1000 / 30, annotationRegions: [shortcut] },
			mask,
			undefined,
			undefined,
			6,
			vi.fn(),
		);
		const commands = result!.commands;
		expect(commands[12 + 3]).toBeCloseTo(0.5);
		expect(commands[12 + 10]).toBeGreaterThan(0);
		expect(commands[60 + 3]).toBe(1);
		expect(commands[60 + 10]).toBe(0);
		expect(commands[60 + 8]).toBeGreaterThan(commands[36 + 8]);
		expect(stub).toHaveBeenCalledOnce();
	} finally {
		stub.mockRestore();
	}
});
