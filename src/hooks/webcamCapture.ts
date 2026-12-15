import { withMediaDeadline } from "../lib/exporter/mediaDeadline";
import { beginWebcamStartup, type WebcamStartupCaller } from "../lib/feedback/webcamDiagnostics";

export interface WebcamCapture {
	stream: MediaStream;
	release: () => void;
}

interface ActiveWebcam {
	request: Promise<MediaStream>;
	stream?: MediaStream;
	users: number;
}

const activeWebcams = new Map<string | undefined, ActiveWebcam>();
const resolutionTimeoutMs = 2_000;
const initialWebcamSettings = { width: 1280, height: 720, idealFrameRate: 60, maxFrameRate: 60 };

export function readWebcamSettings(stream: MediaStream) {
	try {
		return stream.getVideoTracks?.()[0]?.getSettings?.();
	} catch {
		// Unreadable settings prevent device matching, but the stream can still record.
		return undefined;
	}
}

export async function acquireWebcamCapture(
	deviceId?: string,
	caller?: WebcamStartupCaller,
): Promise<WebcamCapture> {
	if (deviceId === "default") deviceId = undefined;
	let capture = activeWebcams.get(deviceId);
	if (!capture && deviceId) {
		capture = [...activeWebcams.values()].find(
			(candidate) =>
				candidate.stream?.active &&
				readWebcamSettings(candidate.stream)?.deviceId === deviceId,
		);
		const defaultCapture = activeWebcams.get(undefined);
		if (!capture && defaultCapture && !defaultCapture.stream) {
			const pendingDefault = await retainWebcam(defaultCapture).catch(() => undefined);
			if (
				pendingDefault?.stream.active &&
				readWebcamSettings(pendingDefault.stream)?.deviceId === deviceId
			) {
				return pendingDefault;
			}
			pendingDefault?.release();
			return acquireWebcamCapture(deviceId, caller);
		}
	}
	if (!capture || capture.stream?.active === false) {
		capture = {
			request: openWebcam(deviceId, caller),
			users: 0,
		};
		activeWebcams.set(deviceId, capture);
	}
	return retainWebcam(capture);
}

async function openWebcam(deviceId: string | undefined, caller: WebcamStartupCaller | undefined) {
	let activeStreams = 0;
	let pendingOpens = 0;
	for (const capture of activeWebcams.values()) {
		if (!capture.stream) pendingOpens++;
		else if (capture.stream.active) activeStreams++;
	}
	const diagnostic = beginWebcamStartup(
		{ caller, requested: initialWebcamSettings, activeStreams, pendingOpens },
		deviceId,
	);
	try {
		let stream: MediaStream;
		try {
			stream = await requestWebcamStream(deviceId);
		} catch (error) {
			if (!(error instanceof DOMException)) throw error;
			const rejectedMode =
				error.name === "OverconstrainedError" &&
				["frameRate", "width", "height"].includes(
					(error as OverconstrainedError).constraint,
				);
			// Chromium reports a driver startup timeout as AbortError. Other aborts
			// (for example, closing the preview) should not reopen the camera.
			const startupTimeout =
				error.name === "AbortError" && error.message === "Timeout starting video source";
			if (error.name !== "NotReadableError" && !rejectedMode && !startupTimeout) throw error;
			// Some drivers advertise a mode they cannot start. Keep the user's camera
			// selection and leave the working mode alone if the driver can start it.
			diagnostic.nativeModeRetry(error);
			stream = await navigator.mediaDevices.getUserMedia({
				audio: false,
				video: deviceId ? { deviceId: { exact: deviceId } } : true,
			});
			diagnostic.succeeded(stream);
			return stream;
		}
		const track = stream.getVideoTracks?.()[0];
		const attempt = await requestMaximumResolution(track);
		if (attempt) {
			// A timed-out upgrade can still finish later, so discard that stream.
			const needsReopen = attempt.timedOut || !stream.active || track?.readyState === "ended";
			diagnostic.resolutionAttempt(
				attempt.target,
				needsReopen ? "reopen-initial" : attempt.applied ? "applied" : "retained-initial",
				"error" in attempt ? attempt.error : undefined,
			);
			if (needsReopen) {
				stream.getTracks().forEach((track) => track.stop());
				stream = await requestWebcamStream(deviceId);
			}
		}
		diagnostic.succeeded(stream);
		return stream;
	} catch (error) {
		diagnostic.failed(error);
		throw error;
	}
}

function requestWebcamStream(deviceId?: string) {
	const { width, height, idealFrameRate, maxFrameRate } = initialWebcamSettings;
	return navigator.mediaDevices.getUserMedia({
		audio: false,
		video: {
			...(deviceId && { deviceId: { exact: deviceId } }),
			width: { ideal: width },
			height: { ideal: height },
			frameRate: { ideal: idealFrameRate, max: maxFrameRate },
		},
	});
}

async function requestMaximumResolution(track: MediaStreamTrack | undefined) {
	if (!track?.applyConstraints) return;
	let capabilities: MediaTrackCapabilities | undefined;
	let initial: MediaTrackSettings | undefined;
	try {
		capabilities = track.getCapabilities?.();
		initial = track.getSettings?.();
	} catch {
		return;
	}
	const width = capabilities?.width?.max;
	const height = capabilities?.height?.max;
	if (!width || !height || (width <= (initial?.width ?? 0) && height <= (initial?.height ?? 0))) {
		return;
	}
	const target = { width, height };
	// Prefer resolution first. Width and height maxima can describe different modes.
	const constraints = {
		width: { ideal: width },
		height: { ideal: height },
		resizeMode: { exact: "none" },
		frameRate: { max: initialWebcamSettings.maxFrameRate },
	};
	try {
		await withMediaDeadline(() => track.applyConstraints(constraints), {
			timeoutMs: resolutionTimeoutMs,
			message: "Webcam resolution change timed out",
		});
		return { target, applied: true, timedOut: false };
	} catch (error) {
		const timedOut = error instanceof DOMException && error.name === "TimeoutError";
		return { target, applied: false, timedOut, error };
	}
}

async function retainWebcam(shared: ActiveWebcam): Promise<WebcamCapture> {
	shared.users++;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		shared.users--;
		if (shared.users !== 0) return;
		for (const [id, webcam] of activeWebcams) {
			if (webcam === shared) activeWebcams.delete(id);
		}
		shared.stream?.getTracks().forEach((track) => track.stop());
	};

	try {
		shared.stream = await shared.request;
		return { stream: shared.stream, release };
	} catch (error) {
		release();
		throw error;
	}
}
