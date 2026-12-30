import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordingFileWriter } from "./recordingFileWriter";
import type { NativeCaptureStopResult } from "./recordingNativeCleanup";
import { useRecorderEditorSession } from "./useRecorderEditorSession";
import { useRecorderStop } from "./useRecorderStop";

const commitLayoutEffect = vi.hoisted(() => vi.fn((effect: () => void) => effect()));
vi.mock("react", () => ({
	useLayoutEffect: commitLayoutEffect,
	useRef: <T>(current: T) => ({ current }),
	useCallback: <T>(callback: T) => callback,
}));
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));
function createContext() {
	const context = {
		recordingStartGeneration: { current: 1 },
		setPaused: vi.fn(),
		nativeScreenRecording: { current: true },
		nativeWarmStartActive: { current: false },
		setRecording: vi.fn(),
		discardActiveNativeCapture: vi.fn().mockResolvedValue(true),
		cleanupCapturedMedia: vi.fn(),
		stopMicFallbackRecorder: vi.fn().mockResolvedValue(null),
		stopWebcamRecorder: vi.fn().mockResolvedValue(null),
		nativeStopRequestInFlight: { current: false },
		setFinalizing: vi.fn(),
		microphoneFallback: { startDelayMs: 0, trackSettings: null },
		markRecordingResumed: vi.fn(),
		getRecordingDurationMs: () => 1000,
		nativeWindowsRecording: { current: false },
		openLoadingEditor: vi.fn(),
		logNativeCaptureDiagnostics: vi.fn(),
		recoverNativeRecordingSession: vi.fn().mockResolvedValue(null),
		buildNativeCaptureFailureMessage: vi.fn().mockResolvedValue("Could not finish"),
		isMacOS: true,
		notifyRecordingFinalizationFailure: vi.fn().mockResolvedValue(undefined),
		finalizeRecordingSession: vi.fn().mockResolvedValue(undefined),
		webcamTimeOffsetMs: { current: 0 },
		webcamBackgroundBlur: { enabled: true, amount: 17 },
		hideEditorOverlayCursorByDefault: { current: false },
		captureSourceKind: { current: "window" as "screen" | "window" },
		storeMicrophoneSidecar: vi.fn().mockResolvedValue(true),
		mediaRecorder: { current: null as MediaRecorder | null },
		screenWriter: { current: null as RecordingFileWriter | null },
		pendingWebcamPathPromise: { current: null as Promise<string | null> | null },
	};
	const session = useRecorderEditorSession(context);
	context.openLoadingEditor = vi.fn(session.openLoadingEditor);
	context.finalizeRecordingSession = vi.fn(session.finalizeRecordingSession);
	context.notifyRecordingFinalizationFailure = vi.fn(session.notifyRecordingFinalizationFailure);
	return { ...context, recordingWebcamBlur: session.recordingWebcamBlur };
}
const api = {
	stopNativeScreenRecording: vi.fn(),
	setRecordingState: vi.fn(),
	setCurrentRecordingSession: vi.fn(),
	hudOverlayClose: vi.fn(),
	setCurrentVideoPath: vi.fn(),
	openLoadingRecordingEditor: vi.fn(),
	finishRecordingEditor: vi.fn(),
	switchToEditor: vi.fn(),
	muxNativeWindowsRecording: vi.fn(),
	recordOperationDiagnostic: vi.fn(),
};
function stop(context: ReturnType<typeof createContext>) {
	useRecorderStop(
		context as unknown as Parameters<typeof useRecorderStop>[0],
	).stopRecording.current();
}
beforeEach(() => {
	vi.clearAllMocks();
	for (const call of Object.values(api)) call.mockResolvedValue({ success: true });
	vi.stubGlobal("window", { electronAPI: api });
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
describe("recording stop editor handoff", () => {
	it("persists a refused handoff without adopting it or finishing another editor", async () => {
		const context = createContext();
		await context.finalizeRecordingSession("/saved.mp4", "/camera.mp4", false);
		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith(
			expect.objectContaining({ videoPath: "/saved.mp4", webcamPath: "/camera.mp4" }),
			{ supplemental: true },
		);
		expect(api.switchToEditor).not.toHaveBeenCalled();
		expect(api.finishRecordingEditor).not.toHaveBeenCalled();
		expect(api.setCurrentVideoPath).not.toHaveBeenCalled();
	});
	it("still muxes Windows audio and saves the microphone if the editor handoff rejects", async () => {
		const context = createContext();
		context.nativeWindowsRecording.current = true;
		api.stopNativeScreenRecording.mockResolvedValue({ success: true, path: "/capture.mp4" });
		api.finishRecordingEditor.mockRejectedValue(new Error("Editor connection lost"));
		stop(context);
		await vi.waitFor(() => expect(api.hudOverlayClose).toHaveBeenCalledOnce());
		expect(context.storeMicrophoneSidecar).toHaveBeenCalledOnce();
		expect(api.muxNativeWindowsRecording).toHaveBeenCalledExactlyOnceWith(1000);
		expect(context.notifyRecordingFinalizationFailure).toHaveBeenCalledExactlyOnceWith(
			expect.stringContaining("/capture.mp4"),
		);
		expect(context.setFinalizing).toHaveBeenLastCalledWith(false);
	});
	it.each([
		"microphone",
		"mux",
	])("records a handled %s failure after opening the editor", async (task) => {
		const context = createContext();
		context.nativeWindowsRecording.current = task === "mux";
		context.storeMicrophoneSidecar.mockResolvedValue(task !== "microphone");
		api.stopNativeScreenRecording.mockResolvedValue({ success: true, path: "/capture.mp4" });
		api.muxNativeWindowsRecording.mockResolvedValue({ success: false, error: "Mux failed" });
		stop(context);
		await vi.waitFor(() => {
			expect(api.recordOperationDiagnostic).toHaveBeenCalledWith(
				expect.objectContaining({
					name: "recording.finalize-sidecars",
					phase: "finish",
					outcome: "failed",
				}),
			);
		});
		expect(api.finishRecordingEditor).toHaveBeenCalledOnce();
	});

	it("opens the loading editor before native stop settles and publishes the valid session once", async () => {
		let resolve!: (result: NativeCaptureStopResult) => void;
		api.stopNativeScreenRecording.mockReturnValue(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const context = createContext();
		stop(context);
		stop(context);
		expect(context.setFinalizing).toHaveBeenCalledWith(true);
		expect(api.stopNativeScreenRecording).toHaveBeenCalledOnce();
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(api.openLoadingRecordingEditor).toHaveBeenCalledOnce();
		expect(api.finishRecordingEditor).not.toHaveBeenCalled();
		expect(api.switchToEditor).not.toHaveBeenCalled();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		resolve({ success: true, path: "/recordings/completed.mp4" });
		await vi.waitFor(() =>
			expect(context.finalizeRecordingSession).toHaveBeenCalledExactlyOnceWith(
				"/recordings/completed.mp4",
				null,
			),
		);
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(api.openLoadingRecordingEditor).toHaveBeenCalledOnce();
		expect(api.finishRecordingEditor).toHaveBeenCalledOnce();
		expect(api.setCurrentVideoPath).toHaveBeenCalledWith(
			"/recordings/completed.mp4",
			expect.objectContaining({
				captureSourceKind: "window",
				webcamBackgroundBlur: context.webcamBackgroundBlur,
			}),
		);
		expect(context.openLoadingEditor.mock.invocationCallOrder[0]).toBeLessThan(
			context.finalizeRecordingSession.mock.invocationCallOrder[0],
		);
		await vi.waitFor(() => expect(api.hudOverlayClose).toHaveBeenCalledOnce());
	});
	it.each([
		"failed",
		"empty",
		"rejected",
	])("surfaces %s finalization in the loading editor without publishing invalid media", async (failure) => {
		if (failure === "rejected")
			api.stopNativeScreenRecording.mockRejectedValue(new Error("Capture connection lost"));
		else
			api.stopNativeScreenRecording.mockResolvedValue(
				failure === "empty" ? { success: true } : { success: false, error: "No frames" },
			);
		const context = createContext();
		stop(context);
		await vi.waitFor(() =>
			expect(context.notifyRecordingFinalizationFailure).toHaveBeenCalledOnce(),
		);
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(api.openLoadingRecordingEditor).toHaveBeenCalledOnce();
		expect(api.finishRecordingEditor).toHaveBeenCalledExactlyOnceWith("Could not finish");
		expect(api.switchToEditor).not.toHaveBeenCalled();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		expect(api.hudOverlayClose).not.toHaveBeenCalled();
		expect(context.setFinalizing).toHaveBeenLastCalledWith(false);
		expect(context.nativeStopRequestInFlight.current).toBe(false);
		expect(api.setRecordingState).toHaveBeenCalledWith(false);
	});
	it("discards canceled native countdown warm capture without opening an editor", async () => {
		const context = createContext();
		context.nativeWarmStartActive.current = true;
		stop(context);
		await vi.waitFor(() => expect(api.setRecordingState).toHaveBeenCalledWith(false));
		expect(context.discardActiveNativeCapture).toHaveBeenCalledOnce();
		expect(context.cleanupCapturedMedia).toHaveBeenCalledOnce();
		expect(context.openLoadingEditor).not.toHaveBeenCalled();
		expect(api.openLoadingRecordingEditor).not.toHaveBeenCalled();
		expect(api.finishRecordingEditor).not.toHaveBeenCalled();
		expect(api.switchToEditor).not.toHaveBeenCalled();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		expect(api.stopNativeScreenRecording).not.toHaveBeenCalled();
	});
	it("does not open anything on idle or failed-start cleanup without a recorder", () => {
		const context = createContext();
		context.nativeScreenRecording.current = false;
		stop(context);
		expect(context.openLoadingEditor).not.toHaveBeenCalled();
		expect(api.openLoadingRecordingEditor).not.toHaveBeenCalled();
		expect(api.finishRecordingEditor).not.toHaveBeenCalled();
		expect(api.switchToEditor).not.toHaveBeenCalled();
		expect(context.finalizeRecordingSession).not.toHaveBeenCalled();
		expect(api.hudOverlayClose).not.toHaveBeenCalled();
	});
	it("ignores tray Stop while a cancelled browser recording is still being discarded", async () => {
		let finishDiscard!: (result: { success: boolean }) => void;
		const fileApi = {
			openRecordingFileStream: vi
				.fn()
				.mockResolvedValue({ success: true, streamId: "cancelled-stream" }),
			appendRecordingFileStream: vi.fn().mockResolvedValue({ success: true }),
			closeRecordingFileStream: vi.fn(),
			discardRecordingFileStream: vi.fn().mockReturnValue(
				new Promise((resolve) => {
					finishDiscard = resolve;
				}),
			),
		};
		const writer = new RecordingFileWriter(fileApi, "cancelled.webm", "video/webm");
		writer.write(new Blob(["captured frame"]));
		await vi.waitFor(() => expect(fileApi.appendRecordingFileStream).toHaveBeenCalledOnce());
		// Cancel marks the writer before the asynchronous discard completes.
		writer.cancel();
		const discarding = writer.discard();
		await vi.waitFor(() => expect(fileApi.discardRecordingFileStream).toHaveBeenCalledOnce());
		const context = createContext();
		context.nativeScreenRecording.current = false;
		context.screenWriter.current = writer;
		const recorder = { state: "recording", requestData: vi.fn(), stop: vi.fn() };
		context.mediaRecorder.current = recorder as unknown as MediaRecorder;
		stop(context);
		expect(context.openLoadingEditor).not.toHaveBeenCalled();
		expect(api.openLoadingRecordingEditor).not.toHaveBeenCalled();
		expect(context.setFinalizing).not.toHaveBeenCalled();
		expect(recorder.stop).not.toHaveBeenCalled();
		finishDiscard({ success: true });
		await discarding;
	});
	it("opens the loading editor immediately when browser capture is stopped", () => {
		const context = createContext();
		context.nativeScreenRecording.current = false;
		const recorder = { state: "recording", requestData: vi.fn(), stop: vi.fn() };
		context.mediaRecorder.current = recorder as unknown as MediaRecorder;
		stop(context);
		expect(recorder.stop).toHaveBeenCalledOnce();
		expect(context.setFinalizing).toHaveBeenCalledWith(true);
		expect(context.openLoadingEditor).toHaveBeenCalledOnce();
		expect(api.openLoadingRecordingEditor).toHaveBeenCalledOnce();
		expect(api.finishRecordingEditor).not.toHaveBeenCalled();
		expect(api.switchToEditor).not.toHaveBeenCalled();
	});
});

it("publishes the Stop callback only after the render commits", () => {
	let commit!: () => void;
	commitLayoutEffect.mockImplementationOnce((effect) => {
		commit = effect;
	});
	const context = createContext();
	const { stopRecording } = useRecorderStop(context);
	stopRecording.current();
	expect(api.stopNativeScreenRecording).not.toHaveBeenCalled();
	commit();
	stopRecording.current();
	expect(api.stopNativeScreenRecording).toHaveBeenCalledOnce();
});

it("uses the take's launch settings in both late native sidecar updates", async () => {
	const context = createContext();
	const blur = context.webcamBackgroundBlur;
	context.webcamBackgroundBlur = { enabled: false, amount: 12 };
	context.stopWebcamRecorder.mockResolvedValue("/camera.mp4");
	api.stopNativeScreenRecording.mockResolvedValue({ success: true, path: "/take.mp4" });
	stop(context);
	await vi.waitFor(() => expect(api.setCurrentRecordingSession).toHaveBeenCalledTimes(2));
	expect(api.setCurrentVideoPath).toHaveBeenCalledWith(
		"/take.mp4",
		expect.objectContaining({ webcamBackgroundBlur: blur }),
	);
	for (const [session] of api.setCurrentRecordingSession.mock.calls)
		expect(session.webcamBackgroundBlur).toEqual(blur);
});
