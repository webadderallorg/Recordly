import { describe, expect, it, vi } from "vitest";
import { acquireBrowserScreenCapture, waitForBrowserCaptureFrame } from "./browserScreenCapture";

describe("browser screen capture fallback", () => {
	for (const usePortal of [true, false]) {
		for (const { audio, hasAudio, warns } of [
			{ audio: true, hasAudio: true, warns: false },
			{ audio: true, hasAudio: false, warns: true },
			{ audio: false, hasAudio: false, warns: false },
		]) {
			it(`keeps the successful ${usePortal ? "portal" : "desktop"} stream with audio requested=${audio}, present=${hasAudio}`, async () => {
				const stream = {
					getAudioTracks: () => (hasAudio ? [{} as MediaStreamTrack] : []),
				} as unknown as MediaStream;
				const request = vi.fn().mockResolvedValue(stream);
				const onAudioFallback = vi.fn();
				await expect(
					acquireBrowserScreenCapture({
						request,
						audio,
						usePortal,
						onAudioFallback,
					}),
				).resolves.toBe(stream);
				expect(request).toHaveBeenCalledExactlyOnceWith(audio);
				expect(onAudioFallback).toHaveBeenCalledTimes(warns ? 1 : 0);
			});
		}
	}
	for (const name of ["NotAllowedError", "AbortError"]) {
		it(`does not reopen a dismissed Wayland portal (${name})`, async () => {
			const error = new DOMException("Cancelled", name);
			const request = vi.fn().mockRejectedValue(error);
			const onAudioFallback = vi.fn();
			await expect(
				acquireBrowserScreenCapture({
					request,
					audio: true,
					usePortal: true,
					onAudioFallback,
				}),
			).rejects.toBe(error);
			expect(request).toHaveBeenCalledExactlyOnceWith(true);
			expect(onAudioFallback).not.toHaveBeenCalled();
		});
	}
	it("retries without audio when audio capture is unsupported", async () => {
		const stream = {} as MediaStream;
		const request = vi
			.fn()
			.mockRejectedValueOnce(new DOMException("Audio unavailable", "NotSupportedError"))
			.mockResolvedValueOnce(stream);
		const onAudioFallback = vi.fn();
		expect(
			await acquireBrowserScreenCapture({
				request,
				audio: true,
				usePortal: true,
				onAudioFallback,
			}),
		).toBe(stream);
		expect(request.mock.calls).toEqual([[true], [false]]);
		expect(onAudioFallback).toHaveBeenCalledOnce();
	});
	it("does not retry video-only capture failures", async () => {
		const error = new Error("Closed window");
		const request = vi.fn().mockRejectedValue(error);
		const onAudioFallback = vi.fn();
		await expect(
			acquireBrowserScreenCapture({
				request,
				audio: false,
				usePortal: false,
				onAudioFallback,
			}),
		).rejects.toBe(error);
		expect(request).toHaveBeenCalledOnce();
		expect(onAudioFallback).not.toHaveBeenCalled();
	});
	it("preserves X11 audio fallback", async () => {
		const stream = {} as MediaStream;
		const request = vi
			.fn()
			.mockRejectedValueOnce(new DOMException("Audio unavailable", "NotAllowedError"))
			.mockResolvedValueOnce(stream);
		expect(
			await acquireBrowserScreenCapture({
				request,
				audio: true,
				usePortal: false,
				onAudioFallback: vi.fn(),
			}),
		).toBe(stream);
		expect(request.mock.calls).toEqual([[true], [false]]);
	});
});

describe("first portal frame", () => {
	function fakeCapture() {
		const video = new EventTarget() as EventTarget & {
			muted: boolean;
			srcObject: unknown;
			play: () => Promise<void>;
		};
		video.play = () => Promise.resolve();
		const track = Object.assign(new EventTarget(), { readyState: "live" });
		vi.stubGlobal("document", { createElement: () => video });
		vi.stubGlobal(
			"MediaStream",
			class {
				constructor(readonly tracks: unknown[]) {}
			},
		);
		return { video, track: track as unknown as MediaStreamTrack };
	}

	it("waits while a second system picker is still open", async () => {
		vi.useFakeTimers();
		try {
			const { video, track } = fakeCapture();
			const frame = waitForBrowserCaptureFrame(track);
			await vi.advanceTimersByTimeAsync(8000);
			video.dispatchEvent(new Event("loadeddata"));
			await expect(frame).resolves.toBe(true);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("stops waiting when startup is cancelled while the picker is open", async () => {
		vi.useFakeTimers();
		try {
			const { track } = fakeCapture();
			let cancelled = false;
			const frame = waitForBrowserCaptureFrame(track, () => cancelled);
			await vi.advanceTimersByTimeAsync(1000);
			cancelled = true;
			await vi.advanceTimersByTimeAsync(200);
			await expect(frame).resolves.toBe(false);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it("fails when the picker is dismissed and the track ends", async () => {
		const { track } = fakeCapture();
		try {
			const frame = waitForBrowserCaptureFrame(track);
			track.dispatchEvent(new Event("ended"));
			await expect(frame).resolves.toBe(false);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
