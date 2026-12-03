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

it("keeps the established camera settings and shares one stream", async () => {
	const camera = fakeCamera("selected");
	camera.track.getCapabilities.mockReturnValue({ width: { max: 3840 }, height: { max: 2160 } });
	const getUserMedia = vi.fn().mockResolvedValue(camera.stream);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

	const [preview, recording] = await Promise.all([
		acquireWebcamCapture("selected", "preview"),
		acquireWebcamCapture("selected", "recording"),
	]);
	try {
		expect(preview.stream).toBe(camera.stream);
		expect(recording.stream).toBe(preview.stream);
		expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
			audio: false,
			video: {
				deviceId: { exact: "selected" },
				width: { ideal: 1280 },
				height: { ideal: 720 },
				frameRate: { ideal: 60, max: 60 },
			},
		});
		expect(camera.track.getCapabilities).not.toHaveBeenCalled();
		expect(camera.track.applyConstraints).not.toHaveBeenCalled();
		expect(recentWebcamStarts()?.at(-1)).toMatchObject({
			outcome: "succeeded",
			settings: { width: 1280, height: 720, frameRate: 60 },
		});
		preview.release();
		expect(camera.stop).not.toHaveBeenCalled();
	} finally {
		preview.release();
		recording.release();
	}
	expect(camera.stop).toHaveBeenCalledOnce();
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
	expect(getUserMedia).toHaveBeenCalledOnce();
	expect(getMediaPermissionStatus).toHaveBeenCalledExactlyOnceWith(true);
});
