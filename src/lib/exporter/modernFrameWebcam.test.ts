import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WEBCAM_OVERLAY } from "../../components/video-editor/types";
import { WebcamBackgroundBlurEngine } from "../webcamBackgroundBlurEngine";
import { WebcamExportBlur } from "./webcamExportBlur";

const {
	cancelForwardFrameSourceMock,
	destroyForwardFrameSourceMock,
	getForwardFrameAtTimeMock,
	initializeForwardFrameSourceMock,
	pixiApplicationInstancesMock,
	pixiInitializationErrorsMock,
	resolveMediaElementSourceMock,
} = vi.hoisted(() => ({
	cancelForwardFrameSourceMock: vi.fn(),
	destroyForwardFrameSourceMock: vi.fn(async () => undefined),
	getForwardFrameAtTimeMock: vi.fn(async () => null),
	initializeForwardFrameSourceMock: vi.fn(async () => ({ duration: 2 })),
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

import { createMockCanvas, createRenderer } from "./modernFrameRenderer.testSupport";

describe("ModernFrameRenderer webcam export fallback", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		initializeForwardFrameSourceMock.mockResolvedValue({ duration: 2 });
		getForwardFrameAtTimeMock.mockResolvedValue(null);
		resolveMediaElementSourceMock.mockResolvedValue({
			src: "blob:webcam",
			revoke: vi.fn(),
		});

		Object.assign(globalThis, {
			window: {
				clearTimeout,
				setTimeout,
			},
			HTMLMediaElement: {
				HAVE_CURRENT_DATA: 2,
			},
			cancelAnimationFrame: vi.fn(),
			requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
				callback(0);
				return 1;
			}),
			document: {
				createElement: vi.fn((tag: string) => {
					if (tag === "video") {
						return {
							duration: 5,
							readyState: 2,
							videoWidth: 640,
							videoHeight: 360,
							muted: true,
							loop: true,
							playsInline: true,
							preload: "auto",
							src: "",
							currentTime: 0,
							seeking: false,
							load: vi.fn(),
							pause: vi.fn(),
							addEventListener: vi.fn(),
							removeEventListener: vi.fn(),
						};
					}
					if (tag !== "canvas") {
						throw new Error(`Unexpected element requested in test: ${tag}`);
					}

					return createMockCanvas();
				}),
			},
		});
	});

	it.each([
		"webcam",
		"background",
	])("waits for the sampled %s frame past the export fallback deadline", async (layer) => {
		vi.useFakeTimers();
		try {
			const renderer = createRenderer();
			renderer.config.sampleSourceTimeMs = (t: number) => t;
			const video = Object.assign(new EventTarget(), {
				duration: 10,
				currentTime: 0,
				seeking: true,
				readyState: 2,
				videoWidth: 640,
				videoHeight: 360,
			});
			renderer.webcamMedia.webcamVideoElement = video;
			renderer.backgroundPlayback.backgroundVideoElement = video;
			renderer.background.ensureBackgroundSprite = vi.fn();
			const done = vi.fn();
			const pending = (
				layer === "webcam"
					? renderer.webcamMedia.syncWebcamFrame(1)
					: renderer.backgroundPlayback.syncBackgroundFrame(1)
			).then(done);
			await vi.advanceTimersByTimeAsync(100);
			expect(done).not.toHaveBeenCalled();
			video.seeking = false;
			video.dispatchEvent(new Event("seeked"));
			await pending;
			expect(done).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("restarts the webcam decoder at the loop boundary", async () => {
		const renderer = createRenderer();
		renderer.config.webcam = { ...DEFAULT_WEBCAM_OVERLAY, enabled: true, loop: true };
		renderer.config.webcamUrl = "file:///tmp/webcam.webm";
		await renderer.webcamMedia.setupWebcamSource();
		await renderer.webcamMedia.syncWebcamFrame(1.75);
		await renderer.webcamMedia.syncWebcamFrame(2.25);
		expect(initializeForwardFrameSourceMock).toHaveBeenCalledTimes(2);
		expect(getForwardFrameAtTimeMock).toHaveBeenNthCalledWith(1, 1.75);
		expect(getForwardFrameAtTimeMock).toHaveBeenNthCalledWith(2, 0.25);
	});

	it("reports a webcam frame timeout and falls back to media-element sync", async () => {
		getForwardFrameAtTimeMock.mockRejectedValueOnce(
			new DOMException("Timed out waiting for the first decoded frame", "TimeoutError"),
		);
		const renderer = createRenderer();
		renderer.config.onDiagnostic = vi.fn();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
		};
		renderer.config.webcamUrl = "file:///tmp/webcam.webm";

		await renderer.webcamMedia.setupWebcamSource();
		await expect(renderer.webcamMedia.syncWebcamFrame(1)).resolves.toBeUndefined();

		expect(cancelForwardFrameSourceMock).toHaveBeenCalled();
		expect(destroyForwardFrameSourceMock).toHaveBeenCalled();
		expect(resolveMediaElementSourceMock).toHaveBeenCalledWith("file:///tmp/webcam.webm");
		expect(renderer.config.onDiagnostic).toHaveBeenCalledWith("renderer-media-failure", {
			asset: "webcam",
			mediaStage: "decode",
			code: "RENDER_MEDIA_TIMEOUT",
			reason: "Timed out waiting for the first decoded frame",
		});
		expect(renderer.webcamMedia.webcamForwardFrameSource).toBeNull();
		expect(renderer.webcamMedia.webcamVideoElement).toBeTruthy();
		// The fallback still draws the webcam, so the export output is not missing a layer.
		expect(renderer.config.onDiagnostic).not.toHaveBeenCalledWith(
			"renderer-layer-omitted",
			expect.anything(),
		);
	});

	it("tears down the media-element fallback when readiness times out", async () => {
		vi.useFakeTimers();
		const originalCreateElement = globalThis.document.createElement;
		const revoke = vi.fn();
		getForwardFrameAtTimeMock.mockRejectedValueOnce(
			new Error("readAVPacket pipeline failed: Failed after 3 attempts"),
		);
		resolveMediaElementSourceMock.mockResolvedValueOnce({
			src: "blob:webcam-timeout",
			revoke,
		});
		Object.assign(globalThis.window, {
			clearTimeout,
			setTimeout,
		});

		globalThis.document.createElement = vi.fn((tag: string) => {
			if (tag === "video") {
				return {
					duration: Number.NaN,
					readyState: 0,
					videoWidth: 0,
					videoHeight: 0,
					muted: true,
					loop: true,
					playsInline: true,
					preload: "auto",
					src: "",
					currentTime: 0,
					seeking: false,
					load: vi.fn(),
					pause: vi.fn(),
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
				};
			}
			if (tag !== "canvas") {
				throw new Error(`Unexpected element requested in test: ${tag}`);
			}

			return createMockCanvas();
		});

		try {
			const renderer = createRenderer();
			renderer.config.onDiagnostic = vi.fn();
			renderer.config.webcam = {
				...DEFAULT_WEBCAM_OVERLAY,
				enabled: true,
			};
			renderer.config.webcamUrl = "file:///tmp/webcam.webm";

			await renderer.webcamMedia.setupWebcamSource();
			const syncPromise = renderer.webcamMedia.syncWebcamFrame(1);

			await vi.advanceTimersByTimeAsync(5_001);
			await expect(syncPromise).resolves.toBeUndefined();

			expect(cancelForwardFrameSourceMock).toHaveBeenCalled();
			expect(destroyForwardFrameSourceMock).toHaveBeenCalled();
			expect(revoke).toHaveBeenCalled();
			expect(renderer.webcamMedia.webcamForwardFrameSource).toBeNull();
			expect(renderer.webcamMedia.webcamVideoElement).toBeNull();
			const omitted = vi
				.mocked(renderer.config.onDiagnostic!)
				.mock.calls.filter(([event]) => event === "renderer-layer-omitted");
			expect(omitted).toEqual([["renderer-layer-omitted", { asset: "webcam" }]]);
		} finally {
			globalThis.document.createElement = originalCreateElement;
			vi.useRealTimers();
		}
	});

	it.each([
		false,
		true,
	])("uses source visibility and media offsets when looping is %s", (loop) => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			timeOffsetMs: 500,
			loop,
			visibleRanges: [{ startMs: 9000, endMs: 11000 }],
		};
		renderer.currentVideoTime = 10;
		renderer.webcamMedia.lastSyncedWebcamTime = loop ? 0 : 9.5;
		renderer.webcamMedia.webcamVideoElement = {
			readyState: 2,
			seeking: false,
			videoWidth: 640,
			videoHeight: 360,
			duration: Number.NaN,
		};
		renderer.scene.webcamRootContainer = {
			visible: false,
			addChild: vi.fn(),
			position: { set: vi.fn() },
		};
		renderer.scene.webcamContainer = {
			addChildAt: vi.fn(),
		};
		renderer.scene.webcamMaskGraphics = {
			clear: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			closePath: vi.fn(),
			fill: vi.fn(),
		};
		renderer.webcamShadowLayers = [];
		renderer.motion.animationState = {
			appliedScale: 1,
		};

		renderer.webcam.updateWebcamOverlay(loop ? 0 : 10);

		expect(renderer.scene.webcamRootContainer.visible).toBe(true);
		expect(renderer.webcam.webcamSprite).toBeTruthy();
	});

	it("keeps the webcam live when the media element time is current but lastSyncedWebcamTime is stale", () => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			timeOffsetMs: 500,
		};
		renderer.currentVideoTime = 10;
		renderer.webcamMedia.lastSyncedWebcamTime = 8;
		renderer.webcamMedia.webcamVideoElement = {
			currentTime: 9.5,
			readyState: 2,
			seeking: false,
			videoWidth: 640,
			videoHeight: 360,
			duration: Number.NaN,
		};
		renderer.scene.webcamRootContainer = {
			visible: false,
			addChild: vi.fn(),
			position: { set: vi.fn() },
		};
		renderer.scene.webcamContainer = {
			addChildAt: vi.fn(),
		};
		renderer.scene.webcamMaskGraphics = {
			clear: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			closePath: vi.fn(),
			fill: vi.fn(),
		};
		renderer.webcamShadowLayers = [];
		renderer.motion.animationState = {
			appliedScale: 1,
		};

		renderer.webcam.updateWebcamOverlay();

		expect(renderer.scene.webcamRootContainer.visible).toBe(true);
		expect(renderer.webcam.webcamSprite).toBeTruthy();
	});

	it("snapshots media-element webcam frames into the cache before rendering", () => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		};
		renderer.currentVideoTime = 4;
		const previousHtmlVideoElement = (
			globalThis as typeof globalThis & { HTMLVideoElement?: unknown }
		).HTMLVideoElement;
		class MockHtmlVideoElement {
			currentTime = 4;
			readyState = 2;
			seeking = false;
			videoWidth = 640;
			videoHeight = 360;
			duration = Number.NaN;
		}
		Object.assign(globalThis, {
			HTMLVideoElement: MockHtmlVideoElement,
		});

		const webcamVideoElement = new MockHtmlVideoElement();

		try {
			const renderableSource = renderer.webcamFrames.resolveRenderableWebcamSource(
				webcamVideoElement,
				640,
				360,
				true,
			);

			expect(renderableSource?.source).toBe(renderer.webcamFrames.webcamFrameCacheCanvas);
			expect(renderer.webcamFrames.webcamFrameCacheCtx.drawImage).toHaveBeenCalledWith(
				webcamVideoElement,
				0,
				0,
				640,
				360,
				0,
				0,
				640,
				360,
			);
		} finally {
			Object.assign(globalThis, {
				HTMLVideoElement: previousHtmlVideoElement,
			});
		}
	});

	it("renders decoder-backed webcam frames directly for the default crop region", () => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		};

		const previousVideoFrame = (globalThis as typeof globalThis & { VideoFrame?: unknown })
			.VideoFrame;
		class MockVideoFrame {}
		Object.assign(globalThis, {
			VideoFrame: MockVideoFrame,
		});

		try {
			const webcamFrame = new MockVideoFrame();
			const renderableSource = renderer.webcamFrames.resolveRenderableWebcamSource(
				webcamFrame,
				640,
				360,
				true,
			);

			expect(renderableSource?.source).toBe(webcamFrame);
			expect(renderer.webcamFrames.webcamFrameCacheCanvas).toBeNull();
		} finally {
			Object.assign(globalThis, {
				VideoFrame: previousVideoFrame,
			});
		}
	});
	it("keeps a cropped camera without an explicit shape square in modern export", () => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			shape: undefined,
			width: 30,
			height: 30,
			cropRegion: { x: 0, y: 0, width: 0.5, height: 1 },
		};
		renderer.currentVideoTime = 0;
		renderer.webcamMedia.lastSyncedWebcamTime = 0;
		renderer.webcamMedia.webcamVideoElement = {
			currentTime: 0,
			readyState: 2,
			seeking: false,
			videoWidth: 1920,
			videoHeight: 1080,
			duration: Number.NaN,
		};
		renderer.scene.webcamRootContainer = {
			visible: false,
			addChild: vi.fn(),
			position: { set: vi.fn() },
		};
		renderer.scene.webcamContainer = { addChildAt: vi.fn() };
		renderer.scene.webcamMaskGraphics = {
			clear: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			closePath: vi.fn(),
			fill: vi.fn(),
		};
		renderer.webcamShadowLayers = [];
		renderer.motion.animationState = { appliedScale: 1 };
		const render = vi.spyOn(renderer.webcam.webcamMotionBlur, "render").mockReturnValue(null);
		renderer.webcam.updateWebcamOverlay();
		expect(render).toHaveBeenCalledWith(
			expect.objectContaining({
				shape: "squircle",
				layout: expect.objectContaining({ width: 324, height: 324 }),
			}),
		);
	});
	it("does not cache an unblurred fallback when a destination rejects it", async () => {
		const process = vi
			.spyOn(WebcamBackgroundBlurEngine.prototype, "processFrame")
			.mockResolvedValue(null);
		const blur = new WebcamExportBlur();
		try {
			const reject = () => {
				throw new Error("Blur required");
			};
			for (const frame of ["first", "second"]) {
				await expect(
					blur.process(
						document.createElement("canvas"),
						320,
						180,
						frame,
						{ enabled: true, amount: 12 },
						reject,
					),
				).rejects.toThrow("Blur required");
			}
		} finally {
			process.mockRestore();
			blur.dispose();
		}
	});
	it("composites processed webcam pixels and keeps a resizing blur texture dynamic", async () => {
		const renderer = createRenderer();
		renderer.config.webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			backgroundBlur: { enabled: true, amount: 14 },
		};
		const processed = createMockCanvas();
		processed.width = 320;
		processed.height = 180;
		const process = vi
			.spyOn(renderer.webcam.webcamBlur, "process")
			.mockResolvedValue(processed);
		renderer.currentVideoTime = 0;
		renderer.webcamMedia.webcamVideoElement = {
			currentTime: 0,
			readyState: 2,
			seeking: false,
			videoWidth: 640,
			videoHeight: 360,
			duration: Number.NaN,
		};
		renderer.scene.webcamRootContainer = {
			visible: false,
			addChild: vi.fn(),
			position: { set: vi.fn() },
		};
		renderer.scene.webcamContainer = { addChildAt: vi.fn() };
		renderer.scene.webcamMaskGraphics = {};
		renderer.motion.animationState = { appliedScale: 1 };
		const canvas = createMockCanvas();
		canvas.width = 100;
		canvas.height = 100;
		const render = vi.spyOn(renderer.webcam.webcamMotionBlur, "render").mockReturnValue({
			canvas,
			x: 0,
			y: 0,
		});
		await renderer.webcam.updateWebcamOverlay();
		expect(render).toHaveBeenCalledWith(
			expect.objectContaining({
				source: renderer.webcamFrames.webcamFrameCacheCanvas,
				sourceWidth: 320,
				sourceHeight: 180,
			}),
		);
		const sprite = renderer.webcam.webcamBlurSprite;
		expect(sprite).toBeTruthy();
		expect(sprite?.texture.dynamic).toBe(true);
		canvas.width = 160;
		canvas.height = 120;
		await renderer.webcam.updateWebcamOverlay();
		expect(renderer.webcam.webcamBlurSprite).toBe(sprite);
		expect(sprite?.texture.source.update).toHaveBeenCalledOnce();
		const cached = renderer.webcamFrames.webcamFrameCacheCanvas;
		expect(cached).toBeTruthy();
		expect(renderer.webcamFrames.webcamFrameCacheCtx?.drawImage).toHaveBeenCalledWith(
			processed,
			0,
			0,
			320,
			180,
			0,
			0,
			320,
			180,
		);
		renderer.webcamMedia.webcamVideoElement.seeking = true;
		render.mockClear();
		await renderer.webcam.updateWebcamOverlay(0.5);
		expect(renderer.scene.webcamRootContainer.visible).toBe(true);
		expect(render).toHaveBeenCalledWith(expect.objectContaining({ source: cached }));
		expect(process).toHaveBeenCalledTimes(2);
		renderer.webcamMedia.webcamVideoElement.seeking = false;
		renderer.config.webcam.cropRegion = { x: 0.25, y: 0, width: 0.5, height: 1 };
		const decoded = { timestamp: 123456, displayWidth: 640, displayHeight: 360 } as VideoFrame;
		renderer.webcamMedia.webcamDecodedFrame = decoded;
		renderer.webcamMedia.lastSyncedWebcamTime = 0;
		await renderer.webcam.updateWebcamOverlay(0.01);
		await renderer.webcam.updateWebcamOverlay(0.02);
		for (const [source, width, height, key] of process.mock.calls.slice(-2)) {
			expect(source).toBe(decoded);
			expect([width, height, key]).toEqual([640, 360, "decoded:123456"]);
		}
		expect(renderer.webcamFrames.webcamFrameCacheCtx?.drawImage).toHaveBeenCalledWith(
			processed,
			80,
			0,
			160,
			180,
			0,
			0,
			160,
			180,
		);
		expect(render).toHaveBeenLastCalledWith(
			expect.objectContaining({
				source: renderer.webcamFrames.webcamFrameCacheCanvas,
				sourceWidth: 160,
				sourceHeight: 180,
			}),
		);
	});
});
