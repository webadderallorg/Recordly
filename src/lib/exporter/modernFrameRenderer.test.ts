import { describe, expect, it, vi } from "vitest";

const {
	cancelForwardFrameSourceMock,
	destroyForwardFrameSourceMock,
	getForwardFrameAtTimeMock,
	initializeForwardFrameSourceMock,
	isWebGLSupportedMock,
	pixiApplicationInstancesMock,
	pixiInitializationErrorsMock,
	resolveMediaElementSourceMock,
} = vi.hoisted(() => ({
	cancelForwardFrameSourceMock: vi.fn(),
	destroyForwardFrameSourceMock: vi.fn(async () => undefined),
	getForwardFrameAtTimeMock: vi.fn(async () => null),
	initializeForwardFrameSourceMock: vi.fn(async () => undefined),
	isWebGLSupportedMock: vi.fn(() => true),
	pixiApplicationInstancesMock: [] as Array<{
		destroy: ReturnType<typeof vi.fn>;
		init: ReturnType<typeof vi.fn>;
		renderer: { destroy: ReturnType<typeof vi.fn> };
		stage: { destroy: ReturnType<typeof vi.fn> };
	}>,
	pixiInitializationErrorsMock: [] as Array<Error | undefined>,
	resolveMediaElementSourceMock: vi.fn(async () => ({
		src: "blob:background",
		revoke: vi.fn(),
	})),
}));

vi.mock("pixi.js", () => ({
	Filter: class {
		resources: Record<string, { uniforms: Record<string, unknown> }> = {};
		padding = 0;
		constructor(
			options: { resources?: Record<string, Record<string, { value: unknown }>> } = {},
		) {
			for (const [name, group] of Object.entries(options.resources ?? {})) {
				const uniforms: Record<string, unknown> = {};
				for (const [key, uniform] of Object.entries(group)) {
					uniforms[key] = (uniform as { value: unknown }).value;
				}
				this.resources[name] = { uniforms };
			}
		}
	},
	GpuProgram: { from: vi.fn(() => ({})) },
	GlProgram: { from: vi.fn(() => ({})) },
	isWebGLSupported: isWebGLSupportedMock,
	RendererType: { WEBGL: 1, WEBGPU: 2 },
	Application: class {
		destroy = vi.fn(() => {
			throw new TypeError("this._cancelResize is not a function");
		});
		init = vi.fn(async () => {
			const error = pixiInitializationErrorsMock.shift();
			if (error) throw error;
		});
		renderer = { destroy: vi.fn() };
		stage = { destroy: vi.fn() };

		constructor() {
			pixiApplicationInstancesMock.push(this);
		}
	},
	BlurFilter: class {},
	Container: class {
		visible = true;
		addChild = vi.fn();
		addChildAt = vi.fn();
		removeChildren = vi.fn();
	},
	Graphics: class {},
	Sprite: class {
		visible = true;
		x = 0;
		y = 0;
		alpha = 1;
		scale = { x: 1, y: 1, set: vi.fn() };
		anchor = { x: 0.5, y: 0.5, set: vi.fn() };
		position = { set: vi.fn() };
		texture: { destroy: ReturnType<typeof vi.fn> };

		constructor(texture = { destroy: vi.fn() }) {
			this.texture = texture;
		}
	},
	Texture: {
		from: vi.fn(() => ({ source: { update: vi.fn() }, destroy: vi.fn() })),
	},
}));

vi.mock("@/lib/assetPath", () => ({
	getAssetPath: vi.fn(async (value: string) => value),
	getExportableVideoUrl: vi.fn(async (value: string) => value),
	getRenderableAssetUrl: vi.fn((value: string) => value),
}));

vi.mock("@/components/video-editor/videoPlayback/zoomRegionUtils", () => ({
	findDominantRegion: vi.fn(() => ({
		region: null,
		strength: 0,
		blendedScale: 1,
		transition: null,
	})),
}));

vi.mock("@/components/video-editor/videoPlayback/zoomTransform", () => ({
	applyZoomTransform: vi.fn(),
	computeFocusFromTransform: vi.fn(() => ({ cx: 0.5, cy: 0.5 })),
	computeZoomTransform: vi.fn(() => ({ scale: 1, x: 0, y: 0 })),
	createMotionBlurState: vi.fn(() => ({})),
}));

vi.mock("@/components/video-editor/videoPlayback/cursorRenderer", () => ({
	PixiCursorOverlay: class {
		container = {};
		update = vi.fn();
		destroy = vi.fn();
	},
	DEFAULT_CURSOR_CONFIG: {
		dotRadius: 28,
		smoothingFactor: 0.18,
		motionBlur: 0,
		clickBounce: 1,
		sway: 0,
	},
	preloadCursorAssets: vi.fn(async () => undefined),
}));

vi.mock("./forwardFrameSource", () => ({
	ForwardFrameSource: class {
		cancel = cancelForwardFrameSourceMock;
		destroy = destroyForwardFrameSourceMock;
		getFrameAtTime = getForwardFrameAtTimeMock;
		initialize = initializeForwardFrameSourceMock;
	},
}));

vi.mock("./localMediaSource", () => ({
	resolveMediaElementSource: resolveMediaElementSourceMock,
}));

vi.mock("./annotationRenderer", () => ({
	preloadAnnotationAssets: vi.fn(async () => ({ imageCache: new Map() })),
	renderAnnotationToCanvas: vi.fn(async () => null),
	renderAnnotations: vi.fn(async () => undefined),
}));

import type { FrameStyle } from "@/components/video-editor/types";
import { createMockCanvas, createRenderer } from "./modernFrameRenderer.testSupport";

it("sizes export annotations against the padded recording rather than the full canvas", () => {
	const renderer = createRenderer();
	renderer.geometry.layoutCache = {
		stageSize: { width: 1920, height: 1080 },
		videoSize: { width: 1920, height: 1080 },
		baseScale: 0.5,
		baseOffset: { x: 480, y: 270 },
		maskRect: {
			x: 480,
			y: 270,
			width: 960,
			height: 540,
			sourceCrop: { x: 0, y: 0, width: 1, height: 1 },
		},
	};

	expect(renderer.annotations.calculateAnnotationScaleFactor()).toBe(0.5);
});

it("bypasses blur annotation compositing during gaps and clears stale composite frames", async () => {
	const renderer = createRenderer();
	const camera = { visible: true };
	const canvas = createMockCanvas();
	const render = vi.fn();
	const compose = vi.fn();
	const webcam = { visible: true };
	const captions = { visible: true };
	Object.assign(renderer.scene, {
		app: { canvas, render },
		videoContainer: {},
		videoMaskGraphics: {},
		cameraContainer: camera,
		webcamRootContainer: webcam,
		captionContainer: captions,
	});
	Object.assign(renderer.annotations, {
		hasActiveBlurAnnotations: () => true,
		composeBlurAnnotationFrame: compose,
		outputCanvasOverride: createMockCanvas(),
	});
	await renderer.renderFrame(null, 0, 0, 33333, 1500000);
	expect(camera.visible).toBe(false);
	expect(webcam.visible).toBe(false);
	expect(captions.visible).toBe(false);
	expect(compose).not.toHaveBeenCalled();
	expect(render).toHaveBeenCalledOnce();
	expect(renderer.getCanvas()).toBe(canvas);
});

describe("ModernFrameRenderer Pixi lifecycle", () => {
	it("defaults to WebGL even when WebGPU is available", async () => {
		pixiApplicationInstancesMock.length = 0;
		pixiInitializationErrorsMock.length = 0;
		vi.stubGlobal("navigator", { gpu: {} });
		try {
			const renderer = createRenderer();
			renderer.config.preferredRenderBackend = undefined;
			await expect(
				renderer.scene.createPixiApplication({} as HTMLCanvasElement),
			).resolves.toMatchObject({ backend: "webgl" });
			expect(pixiApplicationInstancesMock).toHaveLength(1);
			expect(pixiApplicationInstancesMock[0].init).toHaveBeenCalledWith(
				expect.objectContaining({ preference: "webgl" }),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("reports the actual WebGL renderer when Pixi falls back from a WebGPU preference", async () => {
		pixiApplicationInstancesMock.length = 0;
		pixiInitializationErrorsMock.length = 0;
		vi.stubGlobal("navigator", { gpu: {} });
		try {
			const renderer = createRenderer() as unknown as {
				config: { preferredRenderBackend?: "webgl" | "webgpu" };
				scene: {
					createPixiApplication: (
						canvas: HTMLCanvasElement,
					) => Promise<{ backend: string }>;
				};
			};
			renderer.config.preferredRenderBackend = "webgpu";
			const pending = renderer.scene.createPixiApplication({} as HTMLCanvasElement);
			Object.assign(pixiApplicationInstancesMock[0].renderer, { type: 1 });
			await expect(pending).resolves.toMatchObject({ backend: "webgl" });
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("stops a WebGL-only retry when WebGL initialization fails", async () => {
		pixiApplicationInstancesMock.length = 0;
		pixiInitializationErrorsMock.length = 0;
		pixiInitializationErrorsMock.push(new Error("WebGL initialization failed"), undefined);
		vi.stubGlobal("navigator", { gpu: {} });

		try {
			const renderer = createRenderer();
			Object.assign(renderer.config, { preferredRenderBackend: "webgl", forceWebgl: true });
			await expect(
				renderer.scene.createPixiApplication({} as HTMLCanvasElement),
			).rejects.toThrow("WebGL initialization failed");
			expect(pixiApplicationInstancesMock).toHaveLength(1);
		} finally {
			pixiInitializationErrorsMock.length = 0;
			vi.unstubAllGlobals();
		}
	});

	it("does not ask Pixi to auto-detect WebGPU when WebGL is unavailable on retry", async () => {
		pixiApplicationInstancesMock.length = 0;
		isWebGLSupportedMock.mockReturnValueOnce(false);
		vi.stubGlobal("navigator", { gpu: {} });

		try {
			const renderer = createRenderer();
			Object.assign(renderer.config, { preferredRenderBackend: "webgl", forceWebgl: true });
			await expect(
				renderer.scene.createPixiApplication({} as HTMLCanvasElement),
			).rejects.toThrow("WebGL runtime is unavailable");
			expect(pixiApplicationInstancesMock).toHaveLength(0);
		} finally {
			isWebGLSupportedMock.mockReset();
			isWebGLSupportedMock.mockReturnValue(true);
			vi.unstubAllGlobals();
		}
	});

	it("continues to the next backend when failed-init cleanup would throw", async () => {
		pixiApplicationInstancesMock.length = 0;
		pixiInitializationErrorsMock.length = 0;
		pixiInitializationErrorsMock.push(new Error("WebGPU initialization failed"), undefined);
		vi.stubGlobal("navigator", { gpu: {} });

		try {
			const renderer = createRenderer() as unknown as {
				config: { preferredRenderBackend?: "webgl" | "webgpu" };
				scene: {
					createPixiApplication: (
						canvas: HTMLCanvasElement,
					) => Promise<{ backend: "webgl" | "webgpu" }>;
				};
			};
			renderer.config.preferredRenderBackend = "webgpu";

			await expect(
				renderer.scene.createPixiApplication({} as HTMLCanvasElement),
			).resolves.toMatchObject({
				backend: "webgl",
			});

			expect(pixiApplicationInstancesMock).toHaveLength(2);
			expect(pixiApplicationInstancesMock[0].destroy).not.toHaveBeenCalled();
			expect(pixiApplicationInstancesMock[0].stage.destroy).toHaveBeenCalledTimes(1);
			expect(pixiApplicationInstancesMock[0].renderer.destroy).toHaveBeenCalledTimes(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("ModernFrameRenderer frame sequencing", () => {
	it("resumes visual layers after a background gap", async () => {
		const renderer = createRenderer();
		const sceneCanvas = createMockCanvas();
		const gapCanvas = createMockCanvas();
		gapCanvas.width = 1920;
		gapCanvas.height = 1080;
		const render = vi.fn();
		const syncWebcam = vi.fn();
		const syncBackground = vi.fn();
		const updateAnnotations = vi.fn();
		const updateCaptions = vi.fn();
		const updateWebcam = vi.fn();
		const updateAnimation = vi.fn();
		const camera = { visible: true };
		Object.assign(renderer, {
			config: {
				width: 1920,
				height: 1080,
				timelineEffects: true,
				zoomMotionBlur: 0.5,
			},
		});
		Object.assign(renderer.scene, {
			app: { canvas: sceneCanvas, render },
			videoContainer: {},
			videoMaskGraphics: {},
			cameraContainer: camera,
			videoSprite: {},
			videoTextureSource: { update: vi.fn() },
		});
		Object.assign(renderer.geometry, {
			layoutCache: {
				stageSize: { width: 1920, height: 1080 },
				maskRect: { x: 0, y: 0, width: 1920, height: 1080 },
			},
		});
		Object.assign(renderer.textures, {
			resolveDetachedVideoFrameSource: async (frame: VideoFrame) => frame,
		});
		Object.assign(renderer.annotations, {
			ensureExportCompositeCanvas: () => ({ canvas: gapCanvas, context: gapCanvas.context }),
			updateAnnotationLayer: updateAnnotations,
		});
		Object.assign(renderer.webcamMedia, {
			webcamForwardFrameSource: {},
			syncWebcamFrame: syncWebcam,
		});
		Object.assign(renderer.backgroundPlayback, {
			backgroundForwardFrameSource: {},
			syncBackgroundFrame: syncBackground,
		});
		Object.assign(renderer.motion, {
			updateAnimationState: updateAnimation,
		});
		Object.assign(renderer.captions, {
			updateCaptionLayer: updateCaptions,
		});
		Object.assign(renderer.webcam, {
			updateWebcamOverlay: updateWebcam,
		});
		await renderer.renderFrame({} as VideoFrame, 0, 0, 33_333, 0);
		expect(renderer.getCanvas()).toBe(sceneCanvas);

		await renderer.renderFrame(null, 0, 0, 33_333, 1_500_000);
		expect(updateAnimation).toHaveBeenLastCalledWith(1500, 0);
		expect(renderer.getCanvas()).toBe(sceneCanvas);
		expect(render).toHaveBeenCalledTimes(2);
		expect(syncBackground).toHaveBeenCalledTimes(2);
		expect(camera.visible).toBe(false);
		for (const callback of [syncWebcam, updateAnnotations, updateCaptions, updateWebcam]) {
			expect(callback).toHaveBeenCalledTimes(1);
		}

		await renderer.renderFrame({} as VideoFrame, 6_000_000, 6_000_000, 33_333, 2_000_000);
		expect(renderer.getCanvas()).toBe(sceneCanvas);
		expect(camera.visible).toBe(true);
		expect(render).toHaveBeenCalledTimes(3);
		expect(syncWebcam).toHaveBeenLastCalledWith(6);
		expect(syncBackground).toHaveBeenLastCalledWith(2);
		// Overlay timing follows the edited sequence. Pointer-driven effects sample source time.
		expect(updateAnnotations).toHaveBeenLastCalledWith(2000, 6000);
		expect(updateCaptions).toHaveBeenLastCalledWith(6000);

		Object.assign(renderer.config, { webcam: { enabled: true, loop: true } });
		await renderer.renderFrame({} as VideoFrame, 6_000_000, 6_000_000, 33_333, 0);
		expect(syncWebcam).toHaveBeenLastCalledWith(0);
		expect(updateWebcam).toHaveBeenLastCalledWith(0, 0);
	});

	it("sizes the export cursor against the camera scale of the frame being drawn", async () => {
		const renderer = createRenderer();
		const sceneCanvas = createMockCanvas();
		const cursorOverlay = {
			setCameraScale: vi.fn(),
			update: vi.fn(),
		};
		Object.assign(renderer, {
			config: {
				width: 1920,
				height: 1080,
				timelineEffects: true,
				showCursor: true,
				cursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5 }],
			},
		});
		Object.assign(renderer.scene, {
			app: { canvas: sceneCanvas, render: vi.fn() },
			videoContainer: {},
			videoMaskGraphics: {},
			cameraContainer: { visible: true },
			videoSprite: {},
			videoTextureSource: { update: vi.fn() },
			cursorOverlay,
		});
		Object.assign(renderer.geometry, {
			layoutCache: {
				stageSize: { width: 1920, height: 1080 },
				maskRect: { x: 0, y: 0, width: 1920, height: 1080 },
			},
		});
		Object.assign(renderer.textures, {
			resolveDetachedVideoFrameSource: async (frame: VideoFrame) => frame,
		});
		Object.assign(renderer.annotations, {
			updateAnnotationLayer: vi.fn(),
		});
		Object.assign(renderer.captions, { updateCaptionLayer: vi.fn() });
		Object.assign(renderer.webcam, { updateWebcamOverlay: vi.fn() });
		Object.assign(renderer.motion, {
			updateAnimationState: vi.fn(() => {
				renderer.motion.animationState.appliedScale = 2.5;
			}),
		});

		await renderer.renderFrame({} as VideoFrame, 0, 0, 33_333, 0);

		expect(cursorOverlay.setCameraScale).toHaveBeenCalledWith(2.5);
		expect(cursorOverlay.update).toHaveBeenCalledTimes(1);
		expect(cursorOverlay.setCameraScale.mock.invocationCallOrder[0]).toBeLessThan(
			cursorOverlay.update.mock.invocationCallOrder[0],
		);
	});
});

describe("ModernFrameRenderer frame style", () => {
	function createLayoutRenderer(frameStyle?: FrameStyle) {
		const renderer = createRenderer();
		const createGraphics = () => {
			const methods = new Map<string, ReturnType<typeof vi.fn>>();
			return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
				get: (_target, property: string) => {
					if (!methods.has(property)) {
						methods.set(property, vi.fn());
					}
					return methods.get(property);
				},
			});
		};
		const frameStyleGraphics = createGraphics();
		const updateVideoShadowLayout = vi.fn();
		renderer.config.frameStyle = frameStyle;
		Object.assign(renderer.scene, {
			app: {},
			videoSprite: { scale: { set: vi.fn() }, position: { set: vi.fn() } },
			videoMaskGraphics: createGraphics(),
			videoFrameStyleGraphics: frameStyleGraphics,
		});
		Object.assign(renderer.shadows, { updateVideoShadowLayout });
		return { renderer, frameStyleGraphics, updateVideoShadowLayout };
	}

	it("draws rings and widens the shadow silhouette for an opaque frame style", () => {
		const { renderer, frameStyleGraphics, updateVideoShadowLayout } =
			createLayoutRenderer("border");
		renderer.geometry.updateLayout();
		const outset = 15; // 5 opaque pixels at 3× scale.
		expect(frameStyleGraphics.fill).toHaveBeenCalled();
		const mask = renderer.geometry.layoutCache!.maskRect;
		expect(mask.x).toBeGreaterThan(outset);
		expect(mask.y).toBeGreaterThan(outset);
		expect(mask.width / mask.height).toBeCloseTo(1920 / 1080);
		expect(updateVideoShadowLayout).toHaveBeenCalledWith({
			maskX: mask.x - outset,
			maskY: mask.y - outset,
			maskWidth: mask.width + 2 * outset,
			maskHeight: mask.height + 2 * outset,
			maskRadius: 0,
		});
	});

	it("scales the opaque shadow edge with the border on a short canvas", () => {
		const { renderer, frameStyleGraphics, updateVideoShadowLayout } =
			createLayoutRenderer("border");
		Object.assign(renderer.config, { height: 40, videoHeight: 40 });
		renderer.geometry.updateLayout();
		const ys = [
			...frameStyleGraphics.moveTo.mock.calls,
			...frameStyleGraphics.lineTo.mock.calls,
		].map(([, y]) => y);
		expect(Math.min(...ys)).toBeCloseTo(0);
		expect(Math.max(...ys)).toBeCloseTo(40);
		const opaqueOutset = 19.5 * (5 / 8.5);
		expect(updateVideoShadowLayout).toHaveBeenCalledWith(
			expect.objectContaining({
				maskY: expect.closeTo(19.5 - opaqueOutset),
				maskHeight: expect.closeTo(1 + 2 * opaqueOutset),
			}),
		);
	});

	it("keeps the plain mask rect and draws nothing for the default frame style", () => {
		const { renderer, frameStyleGraphics, updateVideoShadowLayout } = createLayoutRenderer();
		renderer.geometry.updateLayout();
		expect(frameStyleGraphics.clear).toHaveBeenCalled();
		expect(frameStyleGraphics.fill).not.toHaveBeenCalled();
		expect(updateVideoShadowLayout).toHaveBeenCalledWith({
			maskX: 0,
			maskY: 0,
			maskWidth: 1920,
			maskHeight: 1080,
			maskRadius: 0,
		});
	});
});
