import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import type { CommittedIOSRecording, IOSCaptureSnapshot } from "../shared/iosCapture";
import type { IOSCaptureAPI } from "../shared/iosCaptureAPI";
import type { IOSWebcam } from "./iosWebcam";
import {
	createIOSRecorderAdapter,
	EMPTY_IOS_SNAPSHOT,
	startIOSRecordingAfterCountdown,
	subscribeIOSPreview,
} from "./useIOSDeviceRecorder";

vi.mock("@/components/ui/toast", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));
export const phone = {
	sourceType: "ios-device" as const,
	id: "ios-device:phone",
	deviceToken: "phone",
	displayName: "Phone",
	generation: 1,
	deviceAudio: "available" as const,
};
function harness() {
	let current: IOSCaptureSnapshot = {
		...EMPTY_IOS_SNAPSHOT,
		sequence: 1,
		phase: "ready",
		sessionId: "session",
		source: phone,
		devices: [phone],
		format: { codedWidth: 10, codedHeight: 20 } as IOSCaptureSnapshot["format"],
		mode: "passthrough",
	};
	const api = {
		getSnapshot: vi.fn(async () => current),
		prepare: vi.fn(async () => current),
		start: vi.fn(async () => ({ ...current, sequence: 2, phase: "starting" as const })),
		stop: vi.fn(async () => ({})),
		cancel: vi.fn(async () => undefined),
		release: vi.fn(async () => undefined),
	};
	const adapter = createIOSRecorderAdapter(api as unknown as IOSCaptureAPI);
	adapter.accept(current);
	return {
		adapter,
		api,
		change: (patch: Partial<IOSCaptureSnapshot>) => {
			current = { ...current, ...patch };
			adapter.accept(current);
		},
	};
}
describe("native recorder adapter", () => {
	it("uses token and generation and main issued session identity", async () => {
		const { adapter, api } = harness();
		await adapter.prepare(phone, { deviceAudio: true, microphoneToken: null });
		await adapter.startPrepared();
		expect(api.prepare).toHaveBeenCalledWith({
			deviceToken: "phone",
			generation: 1,
			options: { deviceAudio: true, microphoneToken: null },
		});
		expect(api.start).toHaveBeenCalledWith("session");
		expect(adapter.getSnapshot().phase).toBe("starting");
	});
	it("deduplicates preparation until the controller releases the session", async () => {
		const { adapter, api, change } = harness();
		change({ phase: "idle", sessionId: null, source: null });
		const permission = Promise.withResolvers<IOSCaptureSnapshot>();
		api.prepare.mockReturnValueOnce(permission.promise);
		const options = { deviceAudio: true, microphoneToken: null };
		const old = adapter.prepare(phone, options);
		await Promise.resolve();
		change({ phase: "preparing", generation: 1, source: phone, sessionId: "old" });
		expect(adapter.prepare(phone, options)).toBe(old);
		change({ phase: "idle", source: null, sessionId: null });
		const fresh = adapter.prepare(phone, options);
		expect(fresh).not.toBe(old);
		permission.reject(new Error("INVALID_REQUEST"));
		await expect(old).rejects.toThrow("INVALID_REQUEST");
		await fresh;
		expect(api.prepare).toHaveBeenCalledTimes(2);
	});
	it("does not invent recording on accepted start or accept stale snapshots", async () => {
		const { adapter } = harness();
		await adapter.startPrepared();
		adapter.accept({ ...EMPTY_IOS_SNAPSHOT, sequence: 1, phase: "recording" });
		expect(adapter.getSnapshot().phase).toBe("starting");
	});
	it("coalesces double start and stop while starting without editor handoff", async () => {
		const { adapter, api } = harness();
		await Promise.all([adapter.startPrepared(), adapter.startPrepared()]);
		await Promise.all([adapter.stop(), adapter.stop()]);
		expect(api.start).toHaveBeenCalledTimes(1);
		expect(api.stop).toHaveBeenCalledTimes(1);
	});
	it("revalidates main readiness after countdown before start", async () => {
		const { adapter, api, change } = harness();
		change({ sequence: 2, phase: "failed", devices: [] });
		await expect(adapter.startPrepared()).rejects.toThrow("NO_VIDEO_SAMPLES");
		expect(api.start).not.toHaveBeenCalled();
	});
	it("does not release on unsubscribing/recreating a view", () => {
		const { adapter, api } = harness();
		const off = adapter.subscribe(vi.fn());
		off();
		expect(adapter.getSnapshot().phase).toBe("ready");
		expect(api.release).not.toHaveBeenCalled();
	});
});

describe("prepared device countdown", () => {
	it.each([0, 3, 5, 10])("uses configured %s second countdown before starting", async (delay) => {
		const countdown = vi.fn(async () => ({ success: true }));
		const start = vi.fn(async () => undefined);
		await startIOSRecordingAfterCountdown({
			delay,
			countdown,
			start,
			isCancelled: () => false,
			setActive: vi.fn(),
		});
		expect(countdown).toHaveBeenCalledTimes(delay === 0 ? 0 : 1);
		expect(start).toHaveBeenCalledTimes(1);
	});
	it("cancelled countdown keeps prepared capture and does not arm", async () => {
		const start = vi.fn();
		await startIOSRecordingAfterCountdown({
			delay: 3,
			countdown: async () => ({ success: true, cancelled: true }),
			start,
			isCancelled: () => false,
			setActive: vi.fn(),
		});
		expect(start).not.toHaveBeenCalled();
	});
	it("deselection during countdown prevents eventual start", async () => {
		let cancelled = false;
		const start = vi.fn();
		await startIOSRecordingAfterCountdown({
			delay: 3,
			countdown: async () => {
				cancelled = true;
				return { success: true };
			},
			start,
			isCancelled: () => cancelled,
			setActive: vi.fn(),
		});
		expect(start).not.toHaveBeenCalled();
	});
	it("honors cancellation during the final readiness check", async () => {
		const { adapter, api } = harness();
		let cancelled = false;
		api.getSnapshot.mockImplementationOnce(async () => {
			cancelled = true;
			return adapter.getSnapshot();
		});
		const isCancelled = () => cancelled;
		await startIOSRecordingAfterCountdown({
			delay: 3,
			countdown: async () => ({ success: true }),
			start: () => adapter.startPrepared("session", isCancelled),
			isCancelled,
			setActive: vi.fn(),
		});
		expect(api.getSnapshot).toHaveBeenCalledOnce();
		expect(api.start).not.toHaveBeenCalled();
		expect(adapter.getSnapshot().phase).toBe("ready");
	});
	it("does not start a replacement main session after a source change", async () => {
		const { adapter, api } = harness();
		api.getSnapshot.mockResolvedValue({ ...adapter.getSnapshot(), sessionId: "replacement" });
		await expect(adapter.startPrepared()).rejects.toThrow("INVALID_REQUEST");
		expect(api.start).not.toHaveBeenCalled();
	});
});

describe("disposable native previews", () => {
	it("drops stale/oversized frames and revokes previous and final URLs", () => {
		let receive!: Parameters<IOSCaptureAPI["onPreview"]>[0];
		const unsubscribe = vi.fn();
		const api = {
			onPreview: vi.fn((callback) => {
				receive = callback;
				return unsubscribe;
			}),
			setPreviewEnabled: vi.fn(async () => undefined),
		};
		const urls = {
			createObjectURL: vi.fn().mockReturnValueOnce("first").mockReturnValueOnce("second"),
			revokeObjectURL: vi.fn(),
		};
		const present = vi.fn();
		const off = subscribeIOSPreview(api as unknown as IOSCaptureAPI, 2, present, urls);
		receive({ generation: 1, sequence: 1, jpeg: new Uint8Array(1) });
		receive({ generation: 2, sequence: 2, jpeg: new Uint8Array(131073) });
		expect(present).not.toHaveBeenCalled();
		receive({ generation: 2, sequence: 3, jpeg: new Uint8Array(1) });
		receive({ generation: 2, sequence: 3, jpeg: new Uint8Array(1) });
		receive({ generation: 2, sequence: 4, jpeg: new Uint8Array(1) });
		expect(present.mock.calls).toEqual([["first"], ["second"]]);
		expect(urls.revokeObjectURL).toHaveBeenCalledWith("first");
		off();
		expect(urls.revokeObjectURL).toHaveBeenCalledWith("second");
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(api.setPreviewEnabled).toHaveBeenLastCalledWith(false);
	});
});

describe("iOS webcam companion", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});
	function paired() {
		const fixture = harness();
		const source = fixture.adapter.getSnapshot();
		const recording = {
			sessionId: source.sessionId!,
			videoPath: "/ios-session/recording.mov",
			captureMetadata: { sourceKind: "ios-device" },
			hideOverlayCursorByDefault: true,
		} as CommittedIOSRecording;
		const webcamPath = "/ios-session/ios-session-webcam.webm";
		const setCurrentRecordingSession = vi.fn().mockResolvedValue({ success: true });
		vi.stubGlobal("window", { electronAPI: { setCurrentRecordingSession } });
		const webcamStartTime = { current: null as number | null };
		const camera = {
			enabled: true as boolean,
			webcamRecordingError: null,
			prepareWebcamRecorder: vi.fn(async () => {}),
			webcamStartTime,
			webcamTimeOffsetMs: { current: 0 },
			webcamWriter: {
				current: {
					prepare: vi.fn().mockResolvedValue("stream"),
					cancel: vi.fn(),
				} as unknown as NonNullable<IOSWebcam["webcamWriter"]["current"]>,
			},
			beginWebcamCapture: vi.fn(() => {
				webcamStartTime.current = Date.now();
			}),
			stopWebcamRecorder: vi.fn(async () => webcamPath),
			releaseWebcamCapture: vi.fn(),
			resetRecordingClock: vi.fn(),
		} satisfies IOSWebcam;
		fixture.api.stop.mockResolvedValue(recording);
		const adapter = createIOSRecorderAdapter(
			fixture.api as unknown as IOSCaptureAPI,
			() => camera,
		);
		adapter.accept(source);
		let sequence = source.sequence + 1;
		function phase(phase: IOSCaptureSnapshot["phase"], elapsedMs = 0) {
			adapter.accept({ ...source, sequence: ++sequence, phase, elapsedMs });
		}
		return {
			adapter,
			camera,
			phase,
			recording,
			webcamPath,
			setCurrentRecordingSession,
			api: fixture.api,
		};
	}

	it("records only after native confirmation and pairs a delayed webcam with the exact saved take", async () => {
		const h = paired();
		const ready = Promise.withResolvers<void>();
		h.camera.prepareWebcamRecorder.mockReturnValue(ready.promise);
		const now = vi.spyOn(Date, "now").mockReturnValue(1000);
		await h.adapter.startPrepared();
		expect(h.camera.prepareWebcamRecorder).toHaveBeenCalledWith("session");
		expect(h.camera.beginWebcamCapture).not.toHaveBeenCalled();
		h.phase("recording", 10);
		now.mockReturnValue(1230);
		ready.resolve();
		await vi.waitFor(() => expect(h.camera.beginWebcamCapture).toHaveBeenCalledOnce());
		h.phase("recording", 240);
		const stop = h.adapter.stop();
		h.phase("stopping");
		h.phase("finalising");
		expect(await stop).toBe(h.recording);
		expect(h.api.stop).toHaveBeenCalledOnce();
		expect(h.camera.beginWebcamCapture).toHaveBeenCalledOnce();
		expect(h.camera.stopWebcamRecorder).toHaveBeenCalledOnce();
		expect(h.camera.webcamWriter.current.prepare).toHaveBeenCalledExactlyOnceWith(240);
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("starts a prepared camera even if stop immediately follows the first frame", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1000);
		const h = paired();
		await h.adapter.startPrepared();
		h.phase("recording");
		h.phase("stopping");
		await h.adapter.stop();
		expect(h.camera.beginWebcamCapture).toHaveBeenCalledBefore(h.camera.stopWebcamRecorder);
		expect(h.camera.webcamWriter.current.prepare).toHaveBeenCalledExactlyOnceWith(0);
	});

	it("warns about a committed take that ended before confirmation without filming after Stop", async () => {
		const h = paired();
		await h.adapter.startPrepared();
		h.phase("finalising");
		await h.adapter.stop();
		expect(h.camera.beginWebcamCapture).not.toHaveBeenCalled();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
		expect(toast.warning).toHaveBeenCalledWith("Webcam unavailable");
	});

	it.each([
		"finalising",
		"stopping",
		"recoveryAvailable",
	] as const)("flushes once on %s without requesting a second native stop", async (phase) => {
		const h = paired();
		await h.adapter.startPrepared();
		h.phase("recording", 40);
		h.phase(phase);
		expect(h.camera.stopWebcamRecorder).toHaveBeenCalledOnce();
		h.adapter.closeCamera();
		await Promise.resolve();
		expect(h.camera.webcamWriter.current.cancel).not.toHaveBeenCalled();
		expect(h.camera.stopWebcamRecorder).toHaveBeenCalledOnce();
		expect(h.api.stop).not.toHaveBeenCalled();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("flushes the writer while the native stop is waiting for the webcam", async () => {
		const h = paired();
		const saved = Promise.withResolvers<CommittedIOSRecording>();
		h.api.stop.mockReturnValue(saved.promise);
		await h.adapter.startPrepared();
		h.phase("recording");
		const stop = h.adapter.stop();
		await Promise.resolve();
		expect(h.camera.stopWebcamRecorder).toHaveBeenCalledOnce();
		saved.resolve(h.recording);
		expect(await stop).toBe(h.recording);
	});

	it("does not start a late camera or republish an older file when capture ends during camera preparation", async () => {
		const h = paired();
		const ready = Promise.withResolvers<void>();
		h.camera.prepareWebcamRecorder.mockReturnValue(ready.promise);
		await h.adapter.startPrepared();
		h.phase("recording");
		h.phase("stopping");
		ready.resolve();
		await h.adapter.stop();
		expect(h.camera.releaseWebcamCapture).toHaveBeenCalledOnce();
		expect(h.camera.beginWebcamCapture).not.toHaveBeenCalled();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("leaves recording active when the user declines discard and never links a different session", async () => {
		const h = paired();
		await h.adapter.startPrepared();
		h.phase("recording");
		await h.adapter.cancel(true);
		expect(h.camera.stopWebcamRecorder).not.toHaveBeenCalled();
		h.api.stop.mockResolvedValue({ ...h.recording, sessionId: "different" });
		await h.adapter.stop();
		expect(h.camera.stopWebcamRecorder).toHaveBeenCalledOnce();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("cancels webcam writes only after the device discard is confirmed", async () => {
		const h = paired();
		await h.adapter.startPrepared();
		h.phase("recording");
		await vi.waitFor(() => expect(h.camera.beginWebcamCapture).toHaveBeenCalledOnce());
		const writer = h.camera.webcamWriter.current;
		expect(writer.cancel).not.toHaveBeenCalled();
		h.adapter.accept({
			...h.adapter.getSnapshot(),
			sequence: 5,
			phase: "stopping",
			discarding: true,
		});
		expect(writer.cancel).toHaveBeenCalledBefore(h.camera.stopWebcamRecorder);
		expect(h.api.stop).not.toHaveBeenCalled();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("releases the camera on failed device start", async () => {
		const h = paired();
		h.api.start.mockRejectedValueOnce(new Error("DEVICE_DISCONNECTED"));
		await expect(h.adapter.startPrepared()).rejects.toThrow("DEVICE_DISCONNECTED");
		expect(h.camera.releaseWebcamCapture).toHaveBeenCalledOnce();
		expect(h.setCurrentRecordingSession).not.toHaveBeenCalled();
	});

	it("does not record webcam in observer windows or for disabled preferences", async () => {
		const h = paired();
		expect(h.adapter.capabilities.supportsWebcam).toBe(true);
		expect(harness().adapter.capabilities.supportsWebcam).toBe(false);
		h.phase("recording");
		h.phase("completed");
		expect(h.api.stop).not.toHaveBeenCalled();
		const disabled = paired();
		disabled.camera.enabled = false;
		await disabled.adapter.startPrepared();
		disabled.phase("recording");
		await disabled.adapter.stop();
		expect(disabled.camera.prepareWebcamRecorder).not.toHaveBeenCalled();
		expect(disabled.setCurrentRecordingSession).not.toHaveBeenCalled();
	});
});
