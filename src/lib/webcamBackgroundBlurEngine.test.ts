import { describe, expect, it, vi } from "vitest";
import { WebcamBackgroundBlurEngine, type WebcamBlurRuntime } from "./webcamBackgroundBlurEngine";

function createRuntime(): WebcamBlurRuntime {
	return {
		segmenter: {
			segmentPeople: vi.fn(async () => [{ mask: "person" }]),
			dispose: vi.fn(),
		},
		drawBokehEffect: vi.fn(async () => undefined),
	};
}

describe("WebcamBackgroundBlurEngine", () => {
	it("lazy-loads once and caches repeated frame timestamps", async () => {
		const runtime = createRuntime();
		const loader = vi.fn(async () => runtime);
		const canvas = {} as HTMLCanvasElement;
		const engine = new WebcamBackgroundBlurEngine({ loader, canvasFactory: () => canvas });
		const source = {} as HTMLVideoElement;

		await expect(engine.processFrame(source, { amount: 12, frameKey: 100 })).resolves.toBe(
			canvas,
		);
		await expect(engine.processFrame(source, { amount: 12, frameKey: 100 })).resolves.toBe(
			canvas,
		);

		expect(loader).toHaveBeenCalledTimes(1);
		expect(runtime.segmenter.segmentPeople).toHaveBeenCalledTimes(1);
		expect(runtime.drawBokehEffect).toHaveBeenCalledWith(
			canvas,
			source,
			[{ mask: "person" }],
			0.5,
			12,
			3,
			false,
		);
	});

	it("serializes concurrent inference calls", async () => {
		let active = 0;
		let maximumActive = 0;
		const runtime = createRuntime();
		runtime.segmenter.segmentPeople = vi.fn(async () => {
			active += 1;
			maximumActive = Math.max(maximumActive, active);
			await Promise.resolve();
			active -= 1;
			return [];
		});
		const engine = new WebcamBackgroundBlurEngine({
			loader: async () => runtime,
			canvasFactory: () => ({}) as HTMLCanvasElement,
		});

		await Promise.all([
			engine.processFrame({} as HTMLVideoElement, { amount: 8, frameKey: 1 }),
			engine.processFrame({} as HTMLVideoElement, { amount: 8, frameKey: 2 }),
		]);

		expect(maximumActive).toBe(1);
	});

	it("discards a stale result after invalidation", async () => {
		let finish: (() => void) | undefined;
		const runtime = createRuntime();
		runtime.segmenter.segmentPeople = vi.fn(
			() =>
				new Promise<unknown[]>((resolve) => {
					finish = () => resolve([]);
				}),
		);
		const engine = new WebcamBackgroundBlurEngine({
			loader: async () => runtime,
			canvasFactory: () => ({}) as HTMLCanvasElement,
		});
		const pending = engine.processFrame({} as HTMLVideoElement, { amount: 10, frameKey: 1 });
		await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
		engine.invalidate();
		finish?.();

		await expect(pending).resolves.toBeNull();
		expect(runtime.drawBokehEffect).not.toHaveBeenCalled();
	});

	it("enters an error state, falls back, and can retry", async () => {
		const runtime = createRuntime();
		const loader = vi
			.fn<() => Promise<WebcamBlurRuntime>>()
			.mockRejectedValueOnce(new Error("model missing"))
			.mockResolvedValue(runtime);
		const engine = new WebcamBackgroundBlurEngine({
			loader,
			canvasFactory: () => ({}) as HTMLCanvasElement,
		});

		await expect(
			engine.processFrame({} as HTMLVideoElement, { amount: 12, frameKey: 1 }),
		).resolves.toBeNull();
		expect(engine.getSnapshot().status).toBe("error");

		engine.retry();
		await expect(
			engine.processFrame({} as HTMLVideoElement, { amount: 12, frameKey: 2 }),
		).resolves.not.toBeNull();
		expect(loader).toHaveBeenCalledTimes(2);
	});
});

it("releases active and queued callers when disposed during inference", async () => {
	const pending = Promise.withResolvers<unknown[]>();
	const runtime = createRuntime();
	runtime.segmenter.segmentPeople = vi.fn(() => pending.promise);
	const engine = new WebcamBackgroundBlurEngine({ loader: async () => runtime });
	const calls = [1, 2].map((frameKey) =>
		engine.processFrame({} as HTMLVideoElement, { amount: 10, frameKey }),
	);
	await vi.waitFor(() => expect(runtime.segmenter.segmentPeople).toHaveBeenCalledOnce());
	engine.dispose();
	await expect(Promise.all(calls)).resolves.toEqual([null, null]);
	pending.resolve([]);
	await Promise.resolve();
	expect(runtime.drawBokehEffect).not.toHaveBeenCalled();
	expect(runtime.segmenter.dispose).toHaveBeenCalledOnce();
});

it("composites the segmented video frame even if playback advances during inference", async () => {
	class Video {
		videoWidth = 640;
		videoHeight = 360;
		HAVE_CURRENT_DATA = 2;
		readyState = 2;
		currentTime = 1;
	}
	vi.stubGlobal("HTMLVideoElement", Video);
	try {
		const video = new Video();
		const runtime = createRuntime();
		const pending = Promise.withResolvers<unknown[]>();
		runtime.segmenter.segmentPeople = vi.fn(() => pending.promise);
		const engine = new WebcamBackgroundBlurEngine({
			loader: async () => runtime,
			canvasFactory: () => {
				const canvas = {
					currentTime: 0,
					getContext: () => ({
						drawImage: (source: Video) => {
							canvas.currentTime = source.currentTime;
						},
					}),
				};
				return canvas as unknown as HTMLCanvasElement;
			},
		});
		const result = engine.processFrame(video as unknown as HTMLVideoElement, { amount: 12 });
		await vi.waitFor(() => expect(runtime.segmenter.segmentPeople).toHaveBeenCalledOnce());
		video.currentTime = 2;
		pending.resolve([]);
		const output = await result;
		const frame = vi.mocked(runtime.segmenter.segmentPeople).mock.calls[0][0];
		expect(frame).toMatchObject({ width: 640, height: 360, currentTime: 1 });
		expect(vi.mocked(runtime.drawBokehEffect).mock.calls[0][1]).toBe(frame);
		expect(output).not.toBe(frame);
	} finally {
		vi.unstubAllGlobals();
	}
});
