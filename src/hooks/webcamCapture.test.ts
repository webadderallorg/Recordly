import { afterEach, expect, it, vi } from "vitest";
import { buildErrorReport } from "../lib/feedback/errorReporting";
import { recentWebcamStarts } from "../lib/feedback/webcamDiagnostics";
import { acquireWebcamCapture } from "./webcamCapture";

function fakeCamera(deviceId: string) {
	const stop = vi.fn();
	const settings = { deviceId, width: 1280, height: 720, frameRate: 60 };
	const track = {
		stop,
		readyState: "live" as MediaStreamTrackState,
		getSettings: vi.fn(() => ({ ...settings })),
		getCapabilities: vi.fn<() => MediaTrackCapabilities>(),
		applyConstraints: vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>(),
	};
	const stream = {
		get active() {
			return track.readyState === "live";
		},
		getTracks: () => [track],
		getVideoTracks: () => [track],
	} as unknown as MediaStream;
	return { stream, stop, track, settings };
}

afterEach(() => vi.unstubAllGlobals());

it("targets the highest reported resolution once for the shared preview and recording stream", async () => {
	const camera = fakeCamera("selected");
	const openingMode = Promise.withResolvers<void>();
	camera.track.getCapabilities.mockReturnValue({ width: { max: 3840 }, height: { max: 2160 } });
	camera.track.applyConstraints.mockImplementation(async () => {
		await openingMode.promise;
		Object.assign(camera.settings, { width: 3840, height: 2160, frameRate: 30 });
	});
	const getUserMedia = vi.fn().mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const preview = acquireWebcamCapture("selected", "preview");
	const recording = acquireWebcamCapture("selected", "recording");
	openingMode.resolve();
	const [previewCapture, recordingCapture] = await Promise.all([preview, recording]);
	try {
		expect(recordingCapture.stream).toBe(previewCapture.stream);
		expect(getUserMedia).toHaveBeenCalledOnce();
		expect(camera.track.applyConstraints).toHaveBeenCalledExactlyOnceWith({
			width: { ideal: 3840 },
			height: { ideal: 2160 },
			frameRate: { max: 60 },
			resizeMode: { exact: "none" },
		});
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			resolutionAttempt: { width: 3840, height: 2160, outcome: "applied" },
			settings: { width: 3840, height: 2160, frameRate: 30 },
		});
	} finally {
		previewCapture.release();
		recordingCapture.release();
	}
	expect(camera.stop).toHaveBeenCalledOnce();
});

it.each([
	false,
	true,
])("recovers when the resolution change rejects (track ended: %s)", async (ended) => {
	const camera = fakeCamera("selected");
	const fallback = fakeCamera("selected");
	camera.track.getCapabilities.mockReturnValue({ width: { max: 1920 }, height: { max: 1080 } });
	camera.track.applyConstraints.mockImplementation(async () => {
		if (ended) camera.track.readyState = "ended";
		throw new DOMException("High resolution rejected", "OverconstrainedError");
	});
	const getUserMedia = vi
		.fn()
		.mockResolvedValueOnce(camera.stream)
		.mockResolvedValueOnce(fallback.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const capture = await acquireWebcamCapture();
	try {
		expect(capture.stream).toBe(ended ? fallback.stream : camera.stream);
		expect(getUserMedia).toHaveBeenCalledTimes(ended ? 2 : 1);
		if (ended) {
			expect(camera.stop).toHaveBeenCalledOnce();
			expect(getUserMedia).toHaveBeenLastCalledWith({
				audio: false,
				video: {
					width: { ideal: 1280 },
					height: { ideal: 720 },
					frameRate: { ideal: 60, max: 60 },
				},
			});
		}
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			resolutionAttempt: {
				outcome: ended ? "reopen-initial" : "retained-initial",
				errorName: "OverconstrainedError",
			},
			settings: { width: 1280, height: 720 },
		});
	} finally {
		capture.release();
	}
});

it("releases a stalled resolution change and reopens with the original camera request", async () => {
	vi.useFakeTimers();
	const camera = fakeCamera("selected");
	const fallback = fakeCamera("selected");
	camera.track.getCapabilities.mockReturnValue({ width: { max: 1920 }, height: { max: 1080 } });
	const pendingChange = Promise.withResolvers<void>();
	camera.track.applyConstraints.mockReturnValue(pendingChange.promise);
	const getUserMedia = vi
		.fn()
		.mockResolvedValueOnce(camera.stream)
		.mockResolvedValueOnce(fallback.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	try {
		const opening = acquireWebcamCapture("selected");
		await vi.advanceTimersByTimeAsync(0);
		await vi.runAllTimersAsync();
		const capture = await opening;
		try {
			expect(capture.stream).toBe(fallback.stream);
			expect(camera.stop).toHaveBeenCalledOnce();
			expect(getUserMedia).toHaveBeenCalledTimes(2);
			expect(getUserMedia.mock.calls[1]).toEqual(getUserMedia.mock.calls[0]);
			expect(recentWebcamStarts()?.at(-1)).toMatchObject({
				outcome: "succeeded",
				resolutionAttempt: { outcome: "reopen-initial", errorName: "TimeoutError" },
			});
			pendingChange.resolve();
		} finally {
			capture.release();
		}
	} finally {
		vi.useRealTimers();
	}
});

it("keeps the camera open when optional diagnostics cannot read its settings", async () => {
	const camera = fakeCamera("selected");
	camera.track.getSettings.mockImplementation(() => {
		throw new Error("Camera settings unavailable");
	});
	const getUserMedia = vi.fn().mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const capture = await acquireWebcamCapture();
	try {
		expect(capture.stream).toBe(camera.stream);
		expect(getUserMedia).toHaveBeenCalledOnce();
		expect(camera.stop).not.toHaveBeenCalled();
	} finally {
		capture.release();
	}
	expect(camera.stop).toHaveBeenCalledOnce();
});

it.each([
	"matching",
	"different",
	"unavailable",
] as const)("handles the pending default camera (%s) before opening an explicit device", async (defaultResult) => {
	const selectedCamera = fakeCamera("selected");
	const defaultCamera = defaultResult === "matching" ? selectedCamera : fakeCamera("other");
	const openingDefault = Promise.withResolvers<MediaStream>();
	const getUserMedia = vi
		.fn()
		.mockReturnValueOnce(openingDefault.promise)
		.mockResolvedValue(selectedCamera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const initial = acquireWebcamCapture();
	const releaseInitial = initial.then(
		(capture) => capture.release(),
		() => undefined,
	);
	const explicit = acquireWebcamCapture("selected");
	const secondExplicit = acquireWebcamCapture("selected");
	const requestsWhilePending = getUserMedia.mock.calls.length;

	if (defaultResult === "unavailable") {
		openingDefault.reject(new DOMException("Camera disconnected", "NotFoundError"));
	} else {
		openingDefault.resolve(defaultCamera.stream);
	}
	const [first, second] = await Promise.all([explicit, secondExplicit, releaseInitial]);
	try {
		expect(requestsWhilePending).toBe(1);
		expect(first.stream).toBe(selectedCamera.stream);
		expect(second.stream).toBe(first.stream);
		expect(getUserMedia).toHaveBeenCalledTimes(defaultResult === "matching" ? 1 : 2);
		if (defaultResult !== "matching") {
			expect(getUserMedia).toHaveBeenLastCalledWith({
				audio: false,
				video: expect.objectContaining({ deviceId: { exact: "selected" } }),
			});
			expect(defaultCamera.stop).toHaveBeenCalledTimes(defaultResult === "different" ? 1 : 0);
		}
		first.release();
		expect(selectedCamera.stop).not.toHaveBeenCalled();
	} finally {
		first.release();
		second.release();
	}
	expect(selectedCamera.stop).toHaveBeenCalledOnce();
});

it("releases a pending default preview even if its device ID cannot be read", async () => {
	const camera = fakeCamera("default");
	camera.track.getSettings.mockImplementation(() => {
		throw new Error("No device settings");
	});
	const selected = fakeCamera("selected");
	const getUserMedia = vi
		.fn()
		.mockResolvedValueOnce(camera.stream)
		.mockResolvedValue(selected.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const preview = acquireWebcamCapture();
	const recording = acquireWebcamCapture("selected");
	(await preview).release();
	const capture = await recording;
	try {
		expect(capture.stream).toBe(selected.stream);
		expect(camera.stop).toHaveBeenCalledOnce();
	} finally {
		capture.release();
	}
});

it.each([
	new DOMException("Could not start video source", "NotReadableError"),
	new DOMException("Timeout starting video source", "AbortError"),
	Object.assign(new DOMException("Unsupported mode", "OverconstrainedError"), {
		constraint: "frameRate",
	}),
])("shares the selected camera in its native mode after $name", async (failure) => {
	const camera = fakeCamera("selected");
	camera.track.getCapabilities.mockReturnValue({ width: { max: 1920 }, height: { max: 1080 } });
	const getUserMedia = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const [preview, recording] = await Promise.all([
		acquireWebcamCapture("selected", "preview"),
		acquireWebcamCapture("selected", "recording"),
	]);
	try {
		expect(getUserMedia).toHaveBeenCalledTimes(2);
		expect(getUserMedia).toHaveBeenLastCalledWith({
			video: { deviceId: { exact: "selected" } },
			audio: false,
		});
		expect(camera.track.applyConstraints).not.toHaveBeenCalled();
		expect(preview.stream).toBe(recording.stream);
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			outcome: "succeeded",
			nativeModeRetryAfter: failure.name,
		});
	} finally {
		preview.release();
		recording.release();
	}
	expect(camera.stop).toHaveBeenCalledOnce();
});

it.each([
	"NotAllowedError",
	"AbortError",
	"NotFoundError",
	"OverconstrainedError",
	"SecurityError",
])("does not retry %s", async (name) => {
	const error = new DOMException("Camera unavailable", name);
	const getUserMedia = vi.fn().mockRejectedValue(error);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	await expect(acquireWebcamCapture("selected")).rejects.toBe(error);
	expect(getUserMedia).toHaveBeenCalledOnce();
});

it.each([
	false,
	true,
])("only retries a closed preview when recording still needs it: %s", async (recording) => {
	const camera = fakeCamera("selected");
	const opening = Promise.withResolvers<MediaStream>();
	const getUserMedia = vi
		.fn()
		.mockReturnValueOnce(opening.promise)
		.mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	let mounted = true;
	const preview = acquireWebcamCapture("selected", "preview", () => mounted);
	const recorder = recording ? acquireWebcamCapture("selected", "recording") : undefined;
	mounted = false;
	const timeout = new DOMException("Timeout starting video source", "AbortError");
	opening.reject(timeout);
	if (!recorder) {
		await expect(preview).rejects.toBe(timeout);
		expect(getUserMedia).toHaveBeenCalledOnce();
		return;
	}
	(await preview).release();
	const active = await recorder;
	expect(getUserMedia).toHaveBeenCalledTimes(2);
	expect(camera.stop).not.toHaveBeenCalled();
	active.release();
	expect(camera.stop).toHaveBeenCalledOnce();
});

it("includes a Windows webcam startup failure and available device evidence in the report", async () => {
	const error = new DOMException("Could not start video source", "NotReadableError");
	const getUserMedia = vi.fn().mockRejectedValue(error);
	const enumerateDevices = vi.fn().mockResolvedValue([
		{ kind: "audioinput", deviceId: "microphone" },
		{ kind: "videoinput", deviceId: "private-camera-id", label: "Private camera label" },
	]);
	const getMediaPermissionStatus = vi
		.fn()
		.mockResolvedValue({ success: true, camera: "granted" });
	vi.stubGlobal("navigator", {
		platform: "Win32",
		userAgent: "Electron",
		mediaDevices: { getUserMedia, enumerateDevices },
	});
	vi.stubGlobal("window", { electronAPI: { getMediaPermissionStatus } });

	await expect(acquireWebcamCapture("private-camera-id", "preview")).rejects.toBe(error);
	const { logs } = await buildErrorReport(error.message, "webcam");
	expect(JSON.parse(logs).webcamStarts.at(-1)).toMatchObject({
		caller: "preview",
		selection: "explicit",
		requested: { width: 1280, height: 720, idealFrameRate: 60, maxFrameRate: 60 },
		activeStreams: 0,
		pendingOpens: 0,
		outcome: "failed",
		elapsedMs: expect.any(Number),
		errorName: "NotReadableError",
		osPermission: "granted",
		visibleVideoInputs: 1,
		selectedCameraVisible: true,
	});
	for (const value of ["private-camera-id", "Private camera label", "microphone"]) {
		expect(logs).not.toContain(value);
	}
	expect(getUserMedia).toHaveBeenCalledTimes(2);
	expect(getMediaPermissionStatus).toHaveBeenCalledExactlyOnceWith(true);
});

it("falls back to the default camera when the saved camera no longer exists", async () => {
	const camera = fakeCamera("default-camera");
	const missing = Object.assign(new DOMException("Unknown camera", "OverconstrainedError"), {
		constraint: "deviceId",
	});
	const getUserMedia = vi.fn().mockRejectedValueOnce(missing).mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const capture = await acquireWebcamCapture("unplugged-camera", "preview");
	try {
		expect(capture.stream).toBe(camera.stream);
		expect(getUserMedia).toHaveBeenCalledTimes(2);
		expect(getUserMedia).toHaveBeenLastCalledWith({
			audio: false,
			video: {
				width: { ideal: 1280 },
				height: { ideal: 720 },
				frameRate: { ideal: 60, max: 60 },
			},
		});
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			outcome: "succeeded",
			selection: "explicit",
			defaultCameraRetryAfter: "OverconstrainedError",
			selectedCameraVisible: false,
		});
	} finally {
		capture.release();
	}
	expect(camera.stop).toHaveBeenCalledOnce();
});

it("still targets the highest resolution after falling back to the default camera", async () => {
	const camera = fakeCamera("default-camera");
	camera.track.getCapabilities.mockReturnValue({ width: { max: 3840 }, height: { max: 2160 } });
	camera.track.applyConstraints.mockImplementation(async () => {
		Object.assign(camera.settings, { width: 3840, height: 2160 });
	});
	const missing = Object.assign(new DOMException("Unknown camera", "OverconstrainedError"), {
		constraint: "deviceId",
	});
	const getUserMedia = vi.fn().mockRejectedValueOnce(missing).mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const capture = await acquireWebcamCapture("unplugged-camera", "preview");
	try {
		expect(camera.track.applyConstraints).toHaveBeenCalledExactlyOnceWith({
			width: { ideal: 3840 },
			height: { ideal: 2160 },
			frameRate: { max: 60 },
			resizeMode: { exact: "none" },
		});
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			outcome: "succeeded",
			defaultCameraRetryAfter: "OverconstrainedError",
			resolutionAttempt: { width: 3840, height: 2160, outcome: "applied" },
		});
	} finally {
		capture.release();
	}
});

it("retries the selected camera instead of sharing the camera that stood in for it", async () => {
	const fallback = fakeCamera("default-camera");
	const selected = fakeCamera("selected-camera");
	const missing = Object.assign(new DOMException("Unknown camera", "OverconstrainedError"), {
		constraint: "deviceId",
	});
	const getUserMedia = vi
		.fn()
		.mockRejectedValueOnce(missing)
		.mockResolvedValueOnce(fallback.stream)
		.mockResolvedValue(selected.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const preview = await acquireWebcamCapture("selected-camera", "preview");
	try {
		expect(preview.stream).toBe(fallback.stream);
		// The camera has come back, so recording must not reuse the stand-in.
		const recording = await acquireWebcamCapture("selected-camera", "recording");
		try {
			expect(recording.stream).toBe(selected.stream);
			expect(getUserMedia).toHaveBeenCalledTimes(3);
		} finally {
			recording.release();
		}
	} finally {
		preview.release();
	}
});

it("recovers in the native mode when the default camera cannot start either", async () => {
	const camera = fakeCamera("default-camera");
	const missing = Object.assign(new DOMException("Unknown camera", "OverconstrainedError"), {
		constraint: "deviceId",
	});
	const busy = new DOMException("Could not start video source", "NotReadableError");
	const getUserMedia = vi
		.fn()
		.mockRejectedValueOnce(missing)
		.mockRejectedValueOnce(busy)
		.mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	const capture = await acquireWebcamCapture("unplugged-camera", "preview");
	try {
		expect(getUserMedia).toHaveBeenCalledTimes(3);
		expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: true });
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			outcome: "succeeded",
			defaultCameraRetryAfter: "OverconstrainedError",
			nativeModeRetryAfter: "NotReadableError",
		});
	} finally {
		capture.release();
	}
});

it("keeps rejecting an unknown camera when no camera was selected", async () => {
	const missing = Object.assign(new DOMException("Unknown camera", "OverconstrainedError"), {
		constraint: "deviceId",
	});
	const getUserMedia = vi.fn().mockRejectedValue(missing);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
	await expect(acquireWebcamCapture()).rejects.toBe(missing);
	expect(getUserMedia).toHaveBeenCalledOnce();
});
