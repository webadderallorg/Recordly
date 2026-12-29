import { describe, expect, it, vi } from "vitest";
import * as blur from "@/lib/webcamBackgroundBlurEngine";
import { getSharedWebcamBackgroundBlurEngine } from "@/lib/webcamBackgroundBlurEngine";
import { getInteractiveBlurFrameKey, startBlurPreview } from "./WebcamBackgroundBlurPreview";

describe("getInteractiveBlurFrameKey", () => {
	it("reuses frames within the same 15 FPS preview interval", () => {
		expect(getInteractiveBlurFrameKey("camera-1", 1)).toBe("camera-1:15");
		expect(getInteractiveBlurFrameKey("camera-1", 1.05)).toBe("camera-1:15");
		expect(getInteractiveBlurFrameKey("camera-1", 1.07)).toBe("camera-1:16");
	});

	it("keeps different webcam sources isolated", () => {
		expect(getInteractiveBlurFrameKey("camera-1", 1)).not.toBe(
			getInteractiveBlurFrameKey("camera-2", 1),
		);
	});
});

it("redraws paused seeks after in-flight segmentation and refreshes immediately on retry", async () => {
	const video = Object.assign(new EventTarget(), {
		currentTime: 1,
		readyState: 2,
		paused: true,
		requestVideoFrameCallback: () => 1,
	});
	const ctx = { clearRect: vi.fn(), drawImage: vi.fn() };
	const canvas = {
		width: 320,
		height: 180,
		getContext: () => ctx,
	} as unknown as HTMLCanvasElement;
	const engine = getSharedWebcamBackgroundBlurEngine();
	const first = Promise.withResolvers<HTMLCanvasElement | null>();
	const process = vi
		.spyOn(engine, "processFrame")
		.mockReturnValueOnce(first.promise)
		.mockResolvedValue(canvas);
	const publish = vi.fn();
	vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
	const stop = startBlurPreview(
		video as unknown as HTMLVideoElement,
		canvas,
		12,
		"test",
		publish,
	);
	try {
		video.currentTime = 4;
		video.dispatchEvent(new Event("seeked"));
		video.currentTime = 5;
		video.dispatchEvent(new Event("seeked"));
		expect(publish).not.toHaveBeenCalled();
		first.resolve(canvas);
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledOnce());
		expect(process).toHaveBeenCalledTimes(2);
		expect(process).toHaveBeenLastCalledWith(video, {
			frameKey: "test:75",
			amount: 12,
			signal: expect.any(AbortSignal),
		});
		expect(publish).toHaveBeenLastCalledWith(canvas);
		publish.mockClear();
		const beforePause = process.mock.calls[1][1].signal;
		video.currentTime = 5.02;
		video.dispatchEvent(new Event("pause"));
		expect(beforePause?.aborted).toBe(true);
		expect(publish).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(2));
		expect(publish).toHaveBeenLastCalledWith(canvas);

		publish.mockClear();
		const seek = Promise.withResolvers<HTMLCanvasElement | null>();
		process.mockReturnValueOnce(seek.promise);
		video.dispatchEvent(new Event("seeking"));
		video.currentTime = 7;
		video.dispatchEvent(new Event("seeked"));
		expect(publish).not.toHaveBeenCalled();
		seek.resolve(canvas);
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(3));
		expect(publish).toHaveBeenCalledExactlyOnceWith(canvas);

		video.dispatchEvent(new Event("emptied"));
		expect(publish).toHaveBeenLastCalledWith(null);
		video.dispatchEvent(new Event("loadeddata"));
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(4));
		engine.retry();
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(5));
		expect(publish).toHaveBeenLastCalledWith(canvas);
		stop();
		engine.retry();
		expect(process).toHaveBeenCalledTimes(6);
	} finally {
		stop();
		process.mockRestore();
		vi.unstubAllGlobals();
	}
});

const pausedVideo = () =>
	Object.assign(new EventTarget(), {
		currentTime: 1,
		readyState: 2,
		paused: true,
		requestVideoFrameCallback: () => 1,
	}) as unknown as HTMLVideoElement;
const previewCanvas = () =>
	({
		width: 320,
		height: 180,
		getContext: () => ({ clearRect: vi.fn(), drawImage: vi.fn() }),
	}) as unknown as HTMLCanvasElement;

it("keeps a paused preview's in-flight blur while another preview scrubs the same source", async () => {
	const first = Promise.withResolvers<unknown[]>();
	const segmentPeople = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue([]);
	const loader = vi.fn(async () => ({
		segmenter: { segmentPeople, dispose: vi.fn() },
		drawBokehEffect: vi.fn(async () => {}),
	}));
	const engine = new blur.WebcamBackgroundBlurEngine({ loader, canvasFactory: previewCanvas });
	const shared = vi.spyOn(blur, "getSharedWebcamBackgroundBlurEngine").mockReturnValue(engine);
	vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
	const paused = vi.fn();
	const other = vi.fn();
	const scrubbing = pausedVideo();
	const stop = startBlurPreview(pausedVideo(), previewCanvas(), 12, "same", paused);
	let stopOther: (() => void) | undefined;
	try {
		await vi.waitFor(() => expect(segmentPeople).toHaveBeenCalledOnce());
		stopOther = startBlurPreview(scrubbing, previewCanvas(), 12, "same", other);
		for (const time of [2, 3, 1.02]) {
			scrubbing.currentTime = time;
			scrubbing.dispatchEvent(new Event("seeked"));
		}
		first.resolve([]);
		await vi.waitFor(() => expect(other).toHaveBeenCalledOnce());
		expect(paused).toHaveBeenCalledExactlyOnceWith(expect.anything());
		// Same 15 FPS bucket as the paused video, but a different position.
		expect(segmentPeople).toHaveBeenCalledTimes(2);
		expect(segmentPeople.mock.calls[1][0]).toBe(scrubbing);
		expect(loader).toHaveBeenCalledOnce();
	} finally {
		stopOther?.();
		stop();
		engine.dispose();
		shared.mockRestore();
		vi.unstubAllGlobals();
	}
});

it("keeps a shared load failure visible until retry refreshes both paused previews", async () => {
	const loader = vi
		.fn(async () => ({
			segmenter: { segmentPeople: vi.fn(async () => []), dispose: vi.fn() },
			drawBokehEffect: vi.fn(async () => {}),
		}))
		.mockRejectedValueOnce(new Error("model unavailable"));
	const engine = new blur.WebcamBackgroundBlurEngine({ loader, canvasFactory: previewCanvas });
	const shared = vi.spyOn(blur, "getSharedWebcamBackgroundBlurEngine").mockReturnValue(engine);
	vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
	const previews = [vi.fn(), vi.fn()];
	const stops = previews.map((publish, i) =>
		startBlurPreview(pausedVideo(), previewCanvas(), 12, String(i), publish),
	);
	try {
		await vi.waitFor(() => expect(previews[1]).toHaveBeenCalled());
		expect(loader).toHaveBeenCalledOnce();
		expect(engine.getSnapshot().status).toBe("error");
		for (const publish of previews) expect(publish).toHaveBeenCalledExactlyOnceWith(null);

		engine.retry();
		await vi.waitFor(() => {
			for (const publish of previews)
				expect(publish).toHaveBeenLastCalledWith(expect.anything());
		});
		expect(loader).toHaveBeenCalledTimes(2);
		expect(engine.getSnapshot().status).toBe("ready");
	} finally {
		for (const stop of stops) stop();
		engine.dispose();
		shared.mockRestore();
		vi.unstubAllGlobals();
	}
});
