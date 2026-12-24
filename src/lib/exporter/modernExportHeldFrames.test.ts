import { expect, it, vi } from "vitest";
import { renderExportFrames } from "./modernExportFrames";
import { ModernExportSession } from "./modernExportSession";

function fixture(frames?: (VideoFrame | null)[]) {
	const session = new ModernExportSession({
		videoUrl: "file:///low.mp4",
		width: 1920,
		height: 1080,
		frameRate: 30,
		bitrate: 8000000,
		wallpaper: "#000000",
		showCursor: false,
	});
	session.sourceVideoInfo = { frameRate: 10 } as NonNullable<typeof session.sourceVideoInfo>;
	const renderFrame = vi.fn();
	session.browser.renderer = { renderFrame, getCanvas: vi.fn() } as never;
	const a = { timestamp: 0 } as VideoFrame;
	const b = { timestamp: 0 } as VideoFrame;
	session.browser.streamingDecoder = {
		decodeAll: async (
			_fps: number,
			_trim: unknown,
			_speed: unknown,
			deliver: (frame: VideoFrame | null, t: number, s: number, c: number) => Promise<void>,
		) => {
			let t = 0;
			for (const frame of frames ?? [a, a, b, null, b]) {
				await deliver(frame, t, t / 1000, t / 1000);
				t += 33333;
			}
		},
	} as never;
	vi.spyOn(session.capture, "verify").mockReturnValue(null);
	const close = vi.fn();
	vi.spyOn(session.capture, "createFrame").mockImplementation(
		() => ({ close }) as unknown as VideoFrame,
	);
	const encodeRenderedFrame = vi.fn();
	const run = () =>
		renderExportFrames(
			session,
			{ encodeRenderedFrame, encodeRenderedFrameNative: vi.fn() },
			{} as never,
			{ useNativeEncoder: false, totalFrames: frames?.length ?? 5 } as never,
		);
	return { session, run, renderFrame, close, encodeRenderedFrame };
}

it("retimes the same held frame and invalidates on a new identity or gap", async () => {
	const { run, renderFrame, close, encodeRenderedFrame } = fixture();
	await run();
	expect(renderFrame).toHaveBeenCalledTimes(4);
	expect(encodeRenderedFrame).toHaveBeenCalledTimes(5);
	const calls = encodeRenderedFrame.mock.calls;
	expect(calls[1][3]).toBe(calls[0][3]);
	expect(calls[1][0]).toBeCloseTo(1e6 / 30);
	expect(calls[2][3]).not.toBe(calls[1][3]);
	expect(calls[3][3]).toBeUndefined();
	expect(close).toHaveBeenCalledTimes(3);
});

it.each([
	{ zoomRegions: [{}] },
	{ webcamUrl: "file:///webcam.mp4" },
	{ showCursor: true, cursorTelemetry: [{}] },
	{
		showCursor: false,
		cursorTelemetry: [{ timeMs: 1, interactionType: "click", cx: 0.5, cy: 0.5 }],
		cursorClickEffect: "water-ripple",
	},
	{ annotationRegions: [{}] },
	{ autoCaptions: [{}] },
	{ wallpaper: "file:///background.mp4" },
])("redraws time-dependent layers %o", async (config) => {
	const { session, run, renderFrame, close } = fixture();
	Object.assign(session.config, config);
	await run();
	expect(renderFrame).toHaveBeenCalledTimes(5);
	expect(close).not.toHaveBeenCalled();
});

it("closes the snapshot when submission fails", async () => {
	const { run, close, encodeRenderedFrame } = fixture();
	encodeRenderedFrame.mockRejectedValueOnce(new Error("encoder stopped"));
	await expect(run()).rejects.toThrow("encoder stopped");
	expect(close).toHaveBeenCalledTimes(1);
});

it("composes 50 held frames once each while submitting all 150 output timestamps", async () => {
	const frames = Array.from({ length: 50 }, (_, i) => {
		const frame = { timestamp: i * 100000 } as VideoFrame;
		return [frame, frame, frame];
	}).flat();
	const { run, renderFrame, close, encodeRenderedFrame } = fixture(frames);
	await run();
	expect(renderFrame).toHaveBeenCalledTimes(50);
	expect(close).toHaveBeenCalledTimes(50);
	expect(encodeRenderedFrame.mock.calls.map(([timestamp]) => timestamp)).toEqual(
		frames.map((_, i) => i * (1e6 / 30)),
	);
});

it("redraws a held frame when a fresh canvas is due for capture verification", async () => {
	const frame = { timestamp: 0 } as VideoFrame;
	const { run, session, renderFrame, close } = fixture(Array(31).fill(frame));
	await run();
	expect(renderFrame).toHaveBeenCalledTimes(3);
	expect(vi.mocked(session.capture.verify).mock.calls.map(([i]) => i)).toEqual([0, 15, 30]);
	expect(close).toHaveBeenCalledTimes(3);
});
