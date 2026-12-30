import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startBrowserRecorder } from "./startBrowserRecorder";

const writer = vi.hoisted(() => ({
	isCancelled: false,
	failureMessage: undefined as string | undefined,
	prepare: vi.fn().mockResolvedValue("screen-stream"),
	cancel: vi.fn(),
	write: vi.fn(),
	discard: vi.fn(),
	finish: vi.fn(),
}));
const createWriter = vi.hoisted(() => vi.fn());
vi.mock("./recordingFileWriter", () => ({
	RecordingFileWriter: class {
		constructor(...args: unknown[]) {
			createWriter(...args);
			return writer;
		}
	},
}));
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));
class TestMediaRecorder extends EventTarget {
	state = "inactive";
	mimeType = "video/webm";
	onstop: (() => Promise<void>) | null = null;
	start() {
		this.state = "recording";
	}
	stop() {
		this.state = "inactive";
	}
}
class TestVideo extends EventTarget {
	muted = false;
	srcObject: MediaStream | null = null;
	play = vi.fn().mockResolvedValue(undefined);
}
function preparePortal(context: ReturnType<typeof createContext>, startWasCancelled = () => false) {
	const video = new TestVideo();
	const track = Object.assign(new EventTarget(), {
		readyState: "live",
		getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
	});
	vi.stubGlobal("document", { createElement: () => video });
	vi.stubGlobal("MediaStream", class {});
	const runPortalCountdown = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
	const pending = startBrowserRecorder(
		context as unknown as Parameters<typeof startBrowserRecorder>[0],
		{
			videoTrack: track as unknown as MediaStreamTrack,
			systemAudioIncluded: false,
			runPortalCountdown,
			startWasCancelled,
		},
	);
	return { pending, video, track, runPortalCountdown };
}
function createContext(audioTracks: MediaStreamTrack[] = []) {
	return {
		getMimeTypes: () => ["video/webm"],
		stream: { current: { getAudioTracks: () => audioTracks } },
		recordingSessionTimestamp: { current: 1 },
		screenWriter: { current: null },
		mediaRecorder: { current: null as unknown as TestMediaRecorder },
		browserFinalizing: { current: false },
		setFinalizing: vi.fn(),
		openLoadingEditor: vi.fn(),
		setRecording: vi.fn(),
		cleanupCapturedMedia: vi.fn(),
		getRecordingDurationMs: () => 1000,
		notifyRecordingFinalizationFailure: vi.fn(),
		finalizeRecordingSession: vi.fn(),
		pendingWebcamPathPromise: { current: null as Promise<string | null> | null },
		resolvedWebcamPath: { current: null },
		webcamTimeOffsetMs: { current: 0 },
		hideEditorOverlayCursorByDefault: { current: false },
		captureSourceKind: { current: "screen" as "screen" | "window" },
		beginWebcamCapture: vi.fn(),
		resetRecordingClock: vi.fn(),
		webcamStartTime: { current: null },
	};
}
async function start(context = createContext()) {
	await startBrowserRecorder(context as unknown as Parameters<typeof startBrowserRecorder>[0], {
		videoTrack: Object.assign(new EventTarget(), {
			getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
		}) as unknown as MediaStreamTrack,
		systemAudioIncluded: false,
		startWasCancelled: () => false,
	});
	return context;
}
beforeEach(() => {
	vi.clearAllMocks();
	writer.isCancelled = false;
	writer.failureMessage = undefined;
	writer.finish.mockResolvedValue({ success: true, path: "/recordings/completed.webm" });
	vi.stubGlobal("MediaRecorder", TestMediaRecorder);
	vi.stubGlobal("window", {
		electronAPI: {
			canTrackPortalFrame: vi.fn().mockResolvedValue(true),
			setRecordingState: vi.fn().mockResolvedValue(undefined),
			hudOverlayClose: vi.fn(),
		},
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
describe("browser recording editor boundary", () => {
	it("keeps the system audio indicator off for microphone-only browser capture", async () => {
		const context = createContext([{} as MediaStreamTrack]);
		await start(context);
		expect(context.setRecording).toHaveBeenCalledWith(true, false);
	});

	it("reports a failed file open instead of missing frames", async () => {
		writer.failureMessage = "No space left on disk";
		writer.prepare.mockResolvedValueOnce(undefined);
		await expect(start()).rejects.toThrow("No space left on disk");
		expect(writer.discard).toHaveBeenCalledOnce();
	});
	it("waits for the file binding before starting video and input together", async () => {
		const open = Promise.withResolvers<string>();
		writer.prepare.mockReturnValueOnce(open.promise);
		const begin = vi.spyOn(TestMediaRecorder.prototype, "start");
		const pending = start();
		await vi.waitFor(() => expect(writer.prepare).toHaveBeenCalledOnce());
		expect(begin).not.toHaveBeenCalled();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
		open.resolve("bound-stream");
		await pending;
		expect(begin).toHaveBeenCalledOnce();
		expect(window.electronAPI.setRecordingState).toHaveBeenCalledWith(
			true,
			expect.any(Number),
			undefined,
			"bound-stream",
		);
	});
	it("discards a file opened after the user cancelled without starting video", async () => {
		let cancelled = false;
		writer.prepare.mockImplementationOnce(async () => {
			cancelled = true;
			return "cancelled-stream";
		});
		const begin = vi.spyOn(TestMediaRecorder.prototype, "start");
		const context = createContext();
		await startBrowserRecorder(
			context as unknown as Parameters<typeof startBrowserRecorder>[0],
			{
				videoTrack: { getSettings: () => ({}) } as MediaStreamTrack,
				systemAudioIncluded: false,
				startWasCancelled: () => cancelled,
			},
		);
		expect(begin).not.toHaveBeenCalled();
		expect(writer.discard).toHaveBeenCalledOnce();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
	});
	it("finalizes when the cropped video ends with an active microphone", async () => {
		const context = createContext();
		const track = Object.assign(new EventTarget(), {
			getSettings: () => ({ width: 800, height: 600 }),
		});
		await startBrowserRecorder(
			{
				...context,
				stream: { current: { getAudioTracks: () => [{}] } },
			} as unknown as Parameters<typeof startBrowserRecorder>[0],
			{
				videoTrack: track as unknown as MediaStreamTrack,
				systemAudioIncluded: false,
				startWasCancelled: () => false,
			},
		);
		track.dispatchEvent(new Event("ended"));
		expect(context.mediaRecorder.current.state).toBe("inactive");
		await context.mediaRecorder.current.onstop!();
		expect(context.finalizeRecordingSession).toHaveBeenCalledOnce();
	});
	it.each([
		"construct",
		"start",
	])("tries another codec when the first recorder fails at %s", async (stage) => {
		const preferred = "video/webm;codecs=h264";
		const fallback = "video/webm;codecs=vp8";
		const attempts: string[] = [];
		vi.stubGlobal(
			"MediaRecorder",
			class extends TestMediaRecorder {
				constructor(_stream: MediaStream, options: MediaRecorderOptions) {
					super();
					this.mimeType = options.mimeType ?? "";
					attempts.push(this.mimeType);
					if (this.mimeType === preferred && stage === "construct") {
						throw new DOMException("Encoder unavailable", "NotSupportedError");
					}
				}
				override start() {
					if (this.mimeType === preferred && stage === "start") {
						throw new DOMException(
							"Encoder initialization failed",
							"InvalidStateError",
						);
					}
					super.start();
				}
			},
		);
		const context = createContext();
		context.getMimeTypes = () => [preferred, fallback];
		await start(context);

		expect(attempts).toEqual([preferred, fallback]);
		expect(context.mediaRecorder.current.mimeType).toBe(fallback);
		expect(context.mediaRecorder.current.state).toBe("recording");
		expect(writer.discard).toHaveBeenCalledTimes(stage === "start" ? 1 : 0);
		expect(createWriter).toHaveBeenLastCalledWith(
			window.electronAPI,
			expect.stringMatching(/\.webm$/),
			fallback,
			expect.any(Function),
		);
		expect(context.beginWebcamCapture).toHaveBeenCalledOnce();
		expect(context.resetRecordingClock).toHaveBeenCalledOnce();
		expect(window.electronAPI.setRecordingState).toHaveBeenCalledExactlyOnceWith(
			true,
			expect.any(Number),
			undefined,
			"screen-stream",
		);
	});

	it("reports a recording permission error without retrying or starting a companion", async () => {
		const denied = new DOMException("Capture access denied", "SecurityError");
		const attempt = vi.fn(() => {
			throw denied;
		});
		vi.stubGlobal(
			"MediaRecorder",
			class extends TestMediaRecorder {
				override start() {
					attempt();
				}
			},
		);
		const context = createContext();
		context.getMimeTypes = () => ["video/webm;codecs=h264", "video/webm;codecs=vp8"];

		await expect(start(context)).rejects.toBe(denied);
		expect(attempt).toHaveBeenCalledOnce();
		expect(context.mediaRecorder.current).toBeNull();
		expect(writer.discard).toHaveBeenCalledOnce();
		expect(context.beginWebcamCapture).not.toHaveBeenCalled();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
	});

	it("starts the portal clock when the recorder confirms it is running", async () => {
		const context = createContext();
		const { pending, video, runPortalCountdown } = preparePortal(context);
		let finishCountdown!: (keepGoing: boolean) => void;
		runPortalCountdown.mockReturnValue(
			new Promise((resolve) => {
				finishCountdown = resolve;
			}),
		);
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.beginWebcamCapture).not.toHaveBeenCalled();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
		expect(runPortalCountdown).not.toHaveBeenCalled();
		video.dispatchEvent(new Event("loadeddata"));
		await vi.waitFor(() => expect(runPortalCountdown).toHaveBeenCalledOnce());
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		const clock = vi.spyOn(Date, "now").mockReturnValue(1500);
		finishCountdown(true);
		await vi.waitFor(() => expect(createWriter).toHaveBeenCalledOnce());
		const recorder = context.mediaRecorder.current;
		const earlyClock = context.resetRecordingClock.mock.calls.length;
		const earlyTelemetry = vi.mocked(window.electronAPI.setRecordingState).mock.calls.length;
		clock.mockReturnValue(1800);
		recorder.dispatchEvent(new Event("start"));
		await pending;
		expect(earlyClock).toBe(0);
		expect(earlyTelemetry).toBe(0);
		expect(recorder.state).toBe("recording");
		expect(context.resetRecordingClock).toHaveBeenCalledExactlyOnceWith(1800);
		expect(window.electronAPI.setRecordingState).toHaveBeenCalledExactlyOnceWith(
			true,
			1800,
			{ width: 1920, height: 1080 },
			"screen-stream",
		);
		expect(video.srcObject).toBeNull();
	});
	it.each([
		"cancelled",
		"stopped",
		"errored",
	])("discards a portal recorder %s before startup and leaves the editor closed", async (result) => {
		vi.useFakeTimers();
		const context = createContext();
		let cancelled = false;
		const { pending, video } = preparePortal(context, () => cancelled);
		const completion =
			result === "cancelled"
				? expect(pending).resolves.toBeUndefined()
				: expect(pending).rejects.toThrow(/No video frames/);
		video.dispatchEvent(new Event("loadeddata"));
		await vi.advanceTimersByTimeAsync(0);
		const recorder = context.mediaRecorder.current;
		expect(recorder.state).toBe("recording");
		if (result === "cancelled") {
			cancelled = true;
			recorder.dispatchEvent(new Event("start"));
		} else if (result === "stopped") {
			recorder.stop();
			recorder.dispatchEvent(new Event("stop"));
			await recorder.onstop?.();
		} else {
			recorder.dispatchEvent(new Event("error"));
		}
		await completion;
		expect(recorder.state).toBe("inactive");
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.screenWriter.current).toBeNull();
		expect(writer.cancel).toHaveBeenCalledOnce();
		expect(writer.discard).toHaveBeenCalledOnce();
		expect(context.openLoadingEditor).not.toHaveBeenCalled();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
	});
	it("keeps telemetry off when a full-screen window is restored during the portal query", async () => {
		const context = createContext();
		const { pending, video, track } = preparePortal(context);
		vi.mocked(window.electronAPI.canTrackPortalFrame).mockImplementationOnce(async () => {
			track.getSettings = () => ({ width: 900, height: 600, frameRate: 60 });
			return true;
		});
		video.dispatchEvent(new Event("loadeddata"));
		await vi.waitFor(() => expect(context.mediaRecorder.current).toBeTruthy());
		context.mediaRecorder.current.dispatchEvent(new Event("start"));
		await pending;
		expect(window.electronAPI.setRecordingState).toHaveBeenCalledWith(
			true,
			expect.any(Number),
			undefined,
			"screen-stream",
		);
	});
	it("uses the request timestamp when an active portal recorder has a delayed start event", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1000);
		const context = createContext();
		const { pending, video } = preparePortal(context);
		video.dispatchEvent(new Event("loadeddata"));
		await vi.advanceTimersByTimeAsync(0);
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2000);
		await pending;
		expect(context.resetRecordingClock).toHaveBeenCalledExactlyOnceWith(1000);
		expect(window.electronAPI.setRecordingState).toHaveBeenCalledExactlyOnceWith(
			true,
			1000,
			{ width: 1920, height: 1080 },
			"screen-stream",
		);
	});
	it("does not start when the portal countdown is cancelled", async () => {
		const context = createContext();
		const { pending, video, runPortalCountdown } = preparePortal(context);
		runPortalCountdown.mockResolvedValue(false);
		video.dispatchEvent(new Event("loadeddata"));
		await pending;
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
	});
	it("does not start when the portal track ends during the countdown", async () => {
		const context = createContext();
		const { pending, video, track, runPortalCountdown } = preparePortal(context);
		runPortalCountdown.mockImplementation(async () => {
			track.readyState = "ended";
			return true;
		});
		video.dispatchEvent(new Event("loadeddata"));
		await expect(pending).rejects.toThrow(/No video frames/);
		expect(context.mediaRecorder.current).toBeNull();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
	});
	it("does not start after cancellation even if a portal frame arrives", async () => {
		const context = createContext();
		let canceled = false;
		const { pending, video } = preparePortal(context, () => canceled);
		canceled = true;
		video.dispatchEvent(new Event("loadeddata"));
		await pending;
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		expect(video.srcObject).toBeNull();
	});
	it.each([
		"ended",
		"timed out",
	])("fails a portal stream that %s before a frame", async (reason) => {
		vi.useFakeTimers();
		const context = createContext();
		const { pending, track, video } = preparePortal(context);
		const failure = expect(pending).rejects.toThrow(/No video frames/);
		if (reason === "ended") track.dispatchEvent(new Event("ended"));
		else await vi.runAllTimersAsync();
		await failure;
		expect(context.mediaRecorder.current).toBeNull();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
		expect(video.srcObject).toBeNull();
	});
	it("does not start a webcam companion or recording clock when stream acquisition finished after cancellation", async () => {
		const context = createContext();
		context.webcamTimeOffsetMs.current = 123;
		await startBrowserRecorder(
			context as unknown as Parameters<typeof startBrowserRecorder>[0],
			{
				videoTrack: {
					getSettings: () => ({ width: 1920, height: 1080 }),
				} as MediaStreamTrack,
				systemAudioIncluded: false,
				startWasCancelled: () => true,
			},
		);
		expect(context.beginWebcamCapture).not.toHaveBeenCalled();
		expect(context.resetRecordingClock).not.toHaveBeenCalled();
		expect(context.webcamTimeOffsetMs.current).toBe(123);
		expect(context.mediaRecorder.current).toBeNull();
		expect(context.setRecording).not.toHaveBeenCalled();
		expect(window.electronAPI.setRecordingState).not.toHaveBeenCalled();
	});
	it("opens the loading editor while file persistence is still pending", async () => {
		let resolve!: (result: { success: boolean; path: string }) => void;
		writer.finish.mockReturnValue(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const context = await start();
		const stopped = context.mediaRecorder.current.onstop!();
		await vi.waitFor(() => expect(writer.finish).toHaveBeenCalledOnce());
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(context.setFinalizing).toHaveBeenCalledWith(true);
		resolve({ success: true, path: "/recordings/completed.webm" });
		await stopped;
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(context.finalizeRecordingSession).toHaveBeenCalledExactlyOnceWith(
			"/recordings/completed.webm",
			null,
		);
		expect(context.setFinalizing).toHaveBeenLastCalledWith(false);
	});
	it.each([
		"stop",
		"attach",
	])("keeps the saved screen recording when webcam %s fails", async (failure) => {
		const context = await start();
		const diagnostics = vi.fn();
		Object.assign(window.electronAPI, {
			recordOperationDiagnostic: diagnostics,
			setCurrentRecordingSession: vi
				.fn()
				.mockRejectedValue(new Error("Manifest unavailable")),
		});
		context.pendingWebcamPathPromise.current =
			failure === "stop"
				? Promise.reject(new Error("Webcam unavailable"))
				: Promise.resolve("/recordings/camera.webm");
		await context.mediaRecorder.current.onstop!();
		expect(context.finalizeRecordingSession).toHaveBeenCalledExactlyOnceWith(
			"/recordings/completed.webm",
			null,
		);
		expect(context.notifyRecordingFinalizationFailure).not.toHaveBeenCalled();
		expect(window.electronAPI.hudOverlayClose).toHaveBeenCalledOnce();
		expect(context.browserFinalizing.current).toBe(false);
		expect(diagnostics).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "recording.finalize-sidecars",
				outcome: "failed",
			}),
		);
	});
	it.each([
		"failed",
		"empty",
		"rejected",
	])("reports %s persistence to the loading editor without publishing invalid media", async (failure) => {
		if (failure === "rejected") writer.finish.mockRejectedValue(new Error("Disk unavailable"));
		else
			writer.finish.mockResolvedValue(
				failure === "empty" ? { success: true } : { success: false, message: "No frames" },
			);
		const context = await start();
		await context.mediaRecorder.current.onstop!();
		expect(context.notifyRecordingFinalizationFailure).toHaveBeenCalledOnce();
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		expect(context.setFinalizing).toHaveBeenLastCalledWith(false);
		expect(context.browserFinalizing.current).toBe(false);
	});
	it("discards canceled browser capture without opening or finalizing an editor session", async () => {
		const context = await start();
		writer.isCancelled = true;
		await context.mediaRecorder.current.onstop!();
		expect(writer.discard).toHaveBeenCalledOnce();
		expect(writer.finish).not.toHaveBeenCalled();
		expect(context.openLoadingEditor).not.toHaveBeenCalled();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		expect(context.setFinalizing).toHaveBeenLastCalledWith(false);
	});
});
