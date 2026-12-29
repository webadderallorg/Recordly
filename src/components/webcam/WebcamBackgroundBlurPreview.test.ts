import { describe, expect, it, vi } from "vitest";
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
		expect(publish).toHaveBeenLastCalledWith(null);
		first.resolve(canvas);
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledOnce());
		expect(process).toHaveBeenCalledTimes(2);
		expect(process).toHaveBeenLastCalledWith(video, { frameKey: "test:75", amount: 12 });
		const invalidate = vi.spyOn(engine, "invalidate");
		video.currentTime = 5.02;
		video.dispatchEvent(new Event("pause"));
		expect(invalidate).toHaveBeenCalledOnce();
		invalidate.mockRestore();
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(2));
		engine.retry();
		await vi.waitFor(() => expect(ctx.drawImage).toHaveBeenCalledTimes(3));
		expect(publish).toHaveBeenLastCalledWith(canvas);
		stop();
		engine.retry();
		expect(process).toHaveBeenCalledTimes(4);
	} finally {
		stop();
		process.mockRestore();
		vi.unstubAllGlobals();
	}
});
