import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnnotationRegion } from "@/components/video-editor/types";

class CanvasStub {
	private backingWidth = 300;
	private backingHeight = 150;
	readonly context = {
		canvas: this,
		save: vi.fn(),
		transform: vi.fn(),
		resetTransform: vi.fn(),
		restore: vi.fn(),
		beginPath: vi.fn(),
		rect: vi.fn(),
		clip: vi.fn(),
		fillRect: vi.fn(),
		filter: "none",
		fillStyle: "",
		drawImage: vi.fn((source: CanvasStub) => {
			if (source.width === 0 || source.height === 0) {
				throw new Error(
					"The image argument is a canvas element with a width or height of 0.",
				);
			}
		}),
	};

	get width() {
		return this.backingWidth;
	}
	set width(value: number) {
		// Canvas dimension attributes truncate fractional values to integers.
		this.backingWidth = Math.trunc(value);
	}
	get height() {
		return this.backingHeight;
	}
	set height(value: number) {
		this.backingHeight = Math.trunc(value);
	}
	getContext() {
		return this.context;
	}
}

function blurAnnotation(overrides: Partial<AnnotationRegion> = {}): AnnotationRegion {
	return {
		id: "blur",
		type: "blur",
		content: "",
		startMs: 0,
		endMs: 10_000,
		position: { x: 50, y: 50 },
		size: { width: 10, height: 10 },
		blurIntensity: 20,
		style: {
			color: "#ffffff",
			backgroundColor: "transparent",
			fontSize: 32,
			fontFamily: "sans-serif",
			fontWeight: "normal",
			fontStyle: "normal",
			textDecoration: "none",
			textAlign: "center",
			borderRadius: 0,
		},
		zIndex: 1,
		...overrides,
	};
}

it("preloads the keyboard face for shortcut-only exports", async () => {
	const { preloadAnnotationAssets } = await import("./annotationRenderer");
	const load = vi.fn().mockResolvedValue([]);
	vi.stubGlobal("document", { fonts: { load } });
	try {
		await preloadAnnotationAssets([
			blurAnnotation({ type: "shortcut", shortcutStyle: "flat" }),
		]);
		expect(load).not.toHaveBeenCalled();
		await preloadAnnotationAssets([
			blurAnnotation({ type: "shortcut", content: "Caps Lock On" }),
		]);
		expect(load).toHaveBeenCalledWith('500 16px "Webadderall Sans"');
	} finally {
		vi.unstubAllGlobals();
	}
});

describe("blur annotation sampling at canvas edges", () => {
	let renderAnnotations: typeof import("./annotationRenderer").renderAnnotations;
	let scratch: CanvasStub[];
	let target: CanvasStub;

	beforeEach(async () => {
		vi.resetModules();
		scratch = [];
		target = new CanvasStub();
		target.width = 100;
		target.height = 100;
		vi.stubGlobal("document", {
			createElement: () => {
				const canvas = new CanvasStub();
				scratch.push(canvas);
				return canvas;
			},
		});
		({ renderAnnotations } = await import("./annotationRenderer"));
	});
	afterEach(() => vi.unstubAllGlobals());

	it("clips under the camera tilt but samples blurred pixels in stage space", async () => {
		const tilt = [1, 0, 0.5, 1, -25, 0] as const;
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[blurAnnotation({ blurIntensity: 1 })],
			100,
			100,
			100,
			1,
			undefined,
			{ scale: 1, x: 0, y: 0, tilt },
		);
		expect(target.context.transform).toHaveBeenCalledWith(...tilt);
		expect(target.context.resetTransform).toHaveBeenCalledOnce();
		expect(scratch[0].context.drawImage).toHaveBeenCalledWith(
			target,
			48,
			48,
			19,
			14,
			0,
			0,
			19,
			14,
		);
	});
	it("follows a tracked pixelation tint in timeline time through the export camera", async () => {
		const mask = blurAnnotation({
			blurMode: "pixelate",
			blurColor: "#000000",
			maskTrack: {
				offsetMs: 0,
				rate: 1,
				keys: [
					{ atMs: 0, dx: 0, dy: 0, width: 1, height: 1 },
					{ atMs: 200, dx: -50, dy: -50, width: 2, height: 3 },
				],
			},
		});
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[mask],
			100,
			100,
			100,
			1,
			undefined,
			{ scale: 2, x: -10, y: -20 },
			undefined,
			undefined,
			0,
		);
		expect(target.context.fillRect).toHaveBeenCalledWith(40, 30, 30, 40);
	});
	it("keeps the padded sample drawable when a zoom moves it across the bottom-right edge", async () => {
		await expect(
			renderAnnotations(
				target.context as unknown as CanvasRenderingContext2D,
				[blurAnnotation()],
				100,
				100,
				1000,
				1,
				undefined,
				{ scale: 2, x: 79.75, y: 79.75 },
			),
		).resolves.toBeUndefined();

		expect(target.context.save).toHaveBeenCalledTimes(1);
		expect(target.context.restore).toHaveBeenCalledTimes(1);
		expect(scratch[0].width).toBe(1);
		expect(scratch[0].height).toBe(1);
		expect(scratch[0].context.drawImage).toHaveBeenCalledWith(target, 99, 99, 1, 1, 0, 0, 1, 1);
		expect(target.context.drawImage).toHaveBeenCalledWith(scratch[0], 99, 99);
		expect(target.context.rect).toHaveBeenCalledWith(179.75, 179.75, 20, 20);
	});

	it("still composites a visible subpixel annotation instead of discarding the edge sliver", async () => {
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[blurAnnotation({ position: { x: 99.75, y: 99.75 }, blurIntensity: 0 })],
			100,
			100,
			1000,
		);

		expect(target.context.save).toHaveBeenCalledTimes(1);
		expect(target.context.restore).toHaveBeenCalledTimes(1);
		expect(target.context.rect).toHaveBeenCalledWith(99.75, 99.75, 10, 10);
		expect(target.context.drawImage).toHaveBeenCalledWith(scratch[0], 99, 99);
		expect(scratch[0].width).toBe(1);
		expect(scratch[0].height).toBe(1);
	});

	it("clips the padded sample to its actual right and bottom bounds when it starts offscreen", async () => {
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[
				blurAnnotation({
					position: { x: -10, y: -10 },
					size: { width: 15, height: 15 },
					blurIntensity: 2,
				}),
			],
			100,
			100,
			1000,
		);

		expect(target.context.save).toHaveBeenCalledTimes(1);
		expect(target.context.restore).toHaveBeenCalledTimes(1);
		expect(scratch[0].context.drawImage).toHaveBeenCalledWith(target, 0, 0, 9, 9, 0, 0, 9, 9);
		expect(target.context.drawImage).toHaveBeenCalledWith(scratch[0], 0, 0);
	});

	it("scales the stage-space blur radius and sampling margin with the tilted preview", async () => {
		target.width = 1920;
		target.height = 1080;
		const scale = 1.06;
		const a = Math.cos(0.2) * scale;
		const b = Math.sin(0.2) * scale;
		const tilt = [a, b, 0, scale, 960 * (1 - a), 540 * (1 - scale) - 960 * b] as const;
		let appliedFilter = "";
		target.context.drawImage.mockImplementationOnce(() => {
			appliedFilter = target.context.filter;
		});
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[blurAnnotation()],
			1920,
			1080,
			1000,
			4,
			undefined,
			{ scale: 2, x: 0, y: 0, tilt },
			{ x: 100, y: 100, width: 960, height: 540 },
		);
		// The 960px recording at 2x zoom gives a 20px preview radius before tilt.
		expect(Number(appliedFilter.slice("blur(".length, -3))).toBeCloseTo(21.2);
		expect(target.context.resetTransform).toHaveBeenCalledOnce();
		// Left edge at 1160, transformed about the stage center, plus 43px of padding.
		expect(scratch[0].context.drawImage).toHaveBeenCalledWith(
			target,
			Math.floor(960 + 200 * a) - 43,
			expect.any(Number),
			expect.any(Number),
			expect.any(Number),
			0,
			0,
			expect.any(Number),
			expect.any(Number),
		);
	});
	it("calibrates final redaction blur from recording width instead of wallpaper/output scale", async () => {
		target.width = 1920;
		target.height = 1080;
		let appliedFilter = "";
		target.context.drawImage.mockImplementationOnce(() => {
			appliedFilter = target.context.filter;
		});
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[blurAnnotation()],
			1920,
			1080,
			1000,
			4,
			undefined,
			{ scale: 2, x: 0, y: 0 },
			{ x: 100, y: 100, width: 960, height: 540 },
		);
		expect(appliedFilter).toBe("blur(20px)");
		expect(target.context.restore).toHaveBeenCalledTimes(1);
	});
});

it("keeps shortcut labels upright in screen space when the recording tilts", async () => {
	const caps = await import("@/components/video-editor/annotations/ShortcutCaps");
	const draw = vi.spyOn(caps, "drawShortcut").mockResolvedValue(undefined);
	try {
		const { renderAnnotations } = await import("./annotationRenderer");
		const target = new CanvasStub();
		await renderAnnotations(
			target.context as unknown as CanvasRenderingContext2D,
			[blurAnnotation({ type: "shortcut", content: "Ctrl+C" })],
			100,
			100,
			500,
			1,
			undefined,
			{ scale: 1, x: 15, y: -10, tilt: [1, 0, 0.5, 1, -25, 0] },
		);
		expect(target.context.transform).not.toHaveBeenCalled();
		expect(draw).toHaveBeenCalledWith(
			target.context,
			expect.objectContaining({ type: "shortcut" }),
			50,
			50,
			10,
			10,
		);
	} finally {
		draw.mockRestore();
	}
});
