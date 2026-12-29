import { afterEach, beforeEach, expect, it, vi } from "vitest";

const renderer = vi.hoisted(() => ({
	construct: vi.fn(),
	initialize: vi.fn(),
	destroy: vi.fn(),
	renderFrame: vi.fn(),
	getCanvas: vi.fn(),
}));
const getCursorTelemetry = vi.fn();
const cursorSamples = [
	{ timeMs: 0, cx: 0.5, cy: 0.5, interactionType: "move" },
	{ timeMs: 1000, cx: 0.6, cy: 0.5, interactionType: "move" },
];
vi.mock("@/lib/exporter/frameRenderer", () => ({
	FrameRenderer: class {
		constructor(config: unknown) {
			renderer.construct(config);
		}
		initialize = renderer.initialize;
		destroy = renderer.destroy;
		renderFrame = renderer.renderFrame;
		getCanvas = renderer.getCanvas;
	},
}));

import { generateProjectThumbnail } from "./generateProjectThumbnail";
import { getOrCreateProjectThumbnail } from "./projectThumbnailCache";

beforeEach(() => {
	renderer.initialize.mockResolvedValue(undefined);
	renderer.renderFrame.mockResolvedValue(undefined);
	getCursorTelemetry.mockResolvedValue({ success: true, samples: cursorSamples });
	vi.stubGlobal("electronAPI", { getCursorTelemetry });
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it.each([
	{ aspectRatio: "16:9", crop: { width: 1, height: 1 } },
	{ aspectRatio: "9:16", crop: { width: 1, height: 1 } },
	{ aspectRatio: "native", crop: { width: 0.5, height: 1 } },
	{
		aspectRatio: "16:9",
		crop: { width: 1, height: 1 },
		showCursor: false,
		trim: 2000,
	},
	{
		aspectRatio: "16:9",
		crop: { width: 1, height: 1 },
		unavailable: true,
	},
])("renders the opening frame of $aspectRatio with fixed thumbnail padding", async ({
	aspectRatio,
	crop,
	showCursor = true,
	trim = 0,
	unavailable = false,
}) => {
	const width = 640,
		height = 480;
	if (unavailable) getCursorTelemetry.mockRejectedValueOnce(new Error("Missing sidecar"));
	const video = {
		videoWidth: 1920,
		videoHeight: 1080,
		duration: 6,
		onloadeddata: null as (() => void) | null,
		onseeked: null as (() => void) | null,
		set currentTime(time: number) {
			expect(time).toBe(trim / 1000);
			queueMicrotask(() => this.onseeked?.());
		},
		onerror: null,
		set src(_value: string) {
			Promise.resolve().then(() => this.onloadeddata?.());
		},
		removeAttribute: vi.fn(),
		load: vi.fn(),
	};
	const drawImage = vi.fn();
	const canvas = {
		width: 0,
		height: 0,
		getContext: () => ({ drawImage }),
		toDataURL: () => "data:image/webp;base64,thumbnail",
	};
	const composed = {};
	renderer.getCanvas.mockReturnValue(composed);
	vi.stubGlobal("document", {
		createElement: (tag: string) => (tag === "video" ? video : canvas),
	});
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal(
		"VideoFrame",
		class {
			close() {}
		},
	);
	const result = await generateProjectThumbnail("source", {
		project: {
			version: 1,
			videoPath: "/recordings/source.mp4",
			editor: {
				clipRegions: trim
					? [{ id: "trim", startMs: 500, endMs: 2000, sourceStartMs: trim, speed: 1 }]
					: [],
				aspectRatio,
				cropRegion: { x: 0, y: 0, ...crop },
				padding: 24,
				showCursor,
			},
		},
		videoUrl: "source",
		webcamUrl: null,
	} as Parameters<typeof generateProjectThumbnail>[1]);
	expect(renderer.construct).toHaveBeenCalledWith(
		expect.objectContaining({
			width,
			height,
			padding: 70,
			showCursor,
			cursorTelemetry: unavailable ? [] : cursorSamples,
		}),
	);
	expect(renderer.renderFrame).toHaveBeenCalledWith(
		expect.anything(),
		trim * 1000,
		trim * 1000,
		undefined,
		0,
	);
	expect(getCursorTelemetry).toHaveBeenCalledWith("/recordings/source.mp4");
	expect(result).toEqual({ url: "data:image/webp;base64,thumbnail", duration: 6 });
	expect(canvas).toMatchObject({ width: 640, height: 480 });
	const [source, x, y, cropWidth, cropHeight, targetX, targetY, targetWidth, targetHeight] =
		drawImage.mock.calls[0];
	expect(source).toBe(composed);
	// The crop fills the cache exactly and keeps the composition's center and proportions.
	expect([targetX, targetY, targetWidth, targetHeight]).toEqual([0, 0, 640, 480]);
	expect(cropWidth / cropHeight).toBeCloseTo(4 / 3);
	expect(x + cropWidth / 2).toBeCloseTo(width / 2);
	expect(y + cropHeight / 2).toBeCloseTo(height / 2);
	expect(Math.min(x, y)).toBe(0);
});

it("times out a stalled composition, releases resources and lets the next queued preview run", async () => {
	vi.useFakeTimers();
	let finishInitialize!: () => void;
	// The legacy backend assigns context.app only after createPixiApplication resolves.
	const releaseApp = vi.fn();
	let app: { destroy: () => void } | null = null;
	const destroy = () => {
		app?.destroy();
		app = null;
	};
	renderer.destroy.mockImplementationOnce(destroy).mockImplementationOnce(destroy);
	renderer.initialize.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				finishInitialize = () => {
					app = { destroy: releaseApp };
					resolve();
				};
			}),
	);
	const video = {
		videoWidth: 1920,
		videoHeight: 1080,
		duration: 6,
		onloadeddata: null as (() => void) | null,
		onseeked: null,
		onerror: null,
		set src(_value: string) {
			Promise.resolve().then(() => this.onloadeddata?.());
		},
		removeAttribute: vi.fn(),
		load: vi.fn(),
	};
	vi.stubGlobal("document", { createElement: () => video });
	vi.stubGlobal("window", globalThis);
	const first = getOrCreateProjectThumbnail("stalled-composition", () =>
		generateProjectThumbnail("source", {
			project: { version: 1, videoPath: "source", editor: {} },
			videoUrl: "source",
			webcamUrl: null,
		} as Parameters<typeof generateProjectThumbnail>[1]),
	);
	const rejected = expect(first).rejects.toThrow("Thumbnail render timed out");
	const next = vi.fn(async () => ({ url: "next", duration: 2 }));
	const second = getOrCreateProjectThumbnail("after-stalled-composition", next);
	await vi.advanceTimersByTimeAsync(15001);
	await rejected;
	await second;
	expect(renderer.destroy).toHaveBeenCalled();
	expect(video.removeAttribute).toHaveBeenCalledWith("src");
	expect(next).toHaveBeenCalledOnce();
	// Late initialization cannot publish a stale frame or leak newly created resources.
	expect(releaseApp).not.toHaveBeenCalled();
	finishInitialize();
	await vi.advanceTimersByTimeAsync(1);
	expect(releaseApp).toHaveBeenCalledOnce();
	expect(video.load).toHaveBeenCalledOnce();
	expect(renderer.renderFrame).not.toHaveBeenCalled();
});

it("stops a pending decode when a card unmounts", async () => {
	const card = new AbortController();
	const video = {
		onloadeddata: null,
		onseeked: null,
		onerror: null,
		removeAttribute: vi.fn(),
		load: vi.fn(),
	};
	vi.stubGlobal("document", { createElement: () => video });
	vi.stubGlobal("window", globalThis);
	const result = generateProjectThumbnail("source", null, card.signal);
	expect(video.onloadeddata).toBeTypeOf("function");
	card.abort();
	await expect(result).rejects.toMatchObject({ name: "AbortError" });
	expect(video.onloadeddata).toBeNull();
	expect(video.removeAttribute).toHaveBeenCalledWith("src");
	expect(video.load).toHaveBeenCalledOnce();
	expect(renderer.construct).not.toHaveBeenCalled();
});

it.each([
	"telemetry",
	"initialize",
	"render",
	"hung render",
] as const)("stops after %s without releasing in-use resources before settlement or deadline", async (stage) => {
	vi.useFakeTimers();
	const card = new AbortController();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const step =
		stage === "telemetry"
			? getCursorTelemetry
			: stage === "initialize"
				? renderer.initialize
				: renderer.renderFrame;
	step.mockReturnValueOnce(gate);
	const close = vi.fn();
	vi.stubGlobal(
		"VideoFrame",
		class {
			close = close;
		},
	);
	const video = {
		videoWidth: 1920,
		videoHeight: 1080,
		duration: 6,
		onloadeddata: null as (() => void) | null,
		onseeked: null,
		onerror: null,
		removeAttribute: vi.fn(),
		load: vi.fn(),
	};
	vi.stubGlobal("document", { createElement: () => video });
	vi.stubGlobal("window", globalThis);
	const result = generateProjectThumbnail(
		"source",
		{
			project: { version: 1, videoPath: "source", editor: {} },
			videoUrl: "source",
			webcamUrl: null,
		} as Parameters<typeof generateProjectThumbnail>[1],
		card.signal,
	);
	video.onloadeddata?.();
	await vi.advanceTimersByTimeAsync(0);
	expect(step).toHaveBeenCalledOnce();
	card.abort();
	expect(renderer.destroy).not.toHaveBeenCalled();
	expect(close).not.toHaveBeenCalled();
	if (stage === "hung render") {
		const rejected = expect(result).rejects.toThrow("Thumbnail render timed out");
		await vi.advanceTimersByTimeAsync(14999);
		expect(renderer.destroy).not.toHaveBeenCalled();
		expect(close).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await rejected;
		expect(renderer.destroy).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
		release();
		await vi.advanceTimersByTimeAsync(1);
	} else {
		release();
		await expect(result).rejects.toMatchObject({ name: "AbortError" });
	}
	expect(video.load).toHaveBeenCalledOnce();
	expect(renderer.construct).toHaveBeenCalledTimes(stage === "telemetry" ? 0 : 1);
	expect(renderer.destroy).toHaveBeenCalledTimes(stage === "telemetry" ? 0 : 1);
	expect(renderer.renderFrame).toHaveBeenCalledTimes(step === renderer.renderFrame ? 1 : 0);
	expect(close).toHaveBeenCalledTimes(step === renderer.renderFrame ? 1 : 0);
	expect(renderer.getCanvas).not.toHaveBeenCalled();
});
