import { withMediaDeadline } from "../lib/exporter/mediaDeadline";
import { beginWebcamStartup, type WebcamStartupCaller } from "../lib/feedback/webcamDiagnostics";

export interface WebcamCapture {
	stream: MediaStream;
	release: () => void;
}

interface ActiveWebcam {
	request: Promise<MediaStream>;
	stream?: MediaStream;
	users: Set<() => boolean>;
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
	isCurrent: () => boolean = () => true,
): Promise<WebcamCapture> {
	if (!isCurrent()) throw new DOMException("Camera no longer requested", "AbortError");
	if (deviceId === "default") deviceId = undefined;
	let capture = activeWebcams.get(deviceId);
	if (capture?.stream && deviceId) {
		// A camera that stood in for this selection must not keep satisfying it,
		// because the selected camera may have come back since.
		const openedDeviceId = readWebcamSettings(capture.stream)?.deviceId;
		if (openedDeviceId && openedDeviceId !== deviceId) {
			activeWebcams.delete(deviceId);
			capture = undefined;
		}
	}
	if (!capture && deviceId) {
		capture = [...activeWebcams.values()].find(
			(candidate) =>
				candidate.stream?.active &&
				readWebcamSettings(candidate.stream)?.deviceId === deviceId,
		);
		const defaultCapture = activeWebcams.get(undefined);
		if (!capture && defaultCapture && !defaultCapture.stream) {
			const pendingDefault = await retainWebcam(defaultCapture, isCurrent).catch(
				() => undefined,
			);
			if (
				pendingDefault?.stream.active &&
				readWebcamSettings(pendingDefault.stream)?.deviceId === deviceId
			) {
				return pendingDefault;
			}
			pendingDefault?.release();
			return acquireWebcamCapture(deviceId, caller, isCurrent);
		}
	}
	if (!capture || capture.stream?.active === false) {
		const users = new Set<() => boolean>();
		capture = {
			request: openWebcam(deviceId, caller, () =>
				Array.from(users).some((current) => current()),
			),
			users,
		};
		activeWebcams.set(deviceId, capture);
	}
	return retainWebcam(capture, isCurrent);
}

async function openWebcam(
	deviceId: string | undefined,
	caller: WebcamStartupCaller | undefined,
	stillRequested: () => boolean,
) {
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
		// The native mode keeps whatever mode the driver could start, so the
		// resolution upgrade below would only take that mode away again.
		let nativeMode = false;
		// The camera that actually opened, which the resolution upgrade reopens.
		let openedDeviceId = deviceId;
		try {
			stream = await requestWebcamStream(openedDeviceId);
		} catch (error) {
			if (!(error instanceof DOMException) || !stillRequested()) throw error;
			// A saved camera that no longer exists, because it was unplugged or
			// re-enumerated under a new device ID, rejects the deviceId constraint.
			// Fall back to the default camera instead of losing preview and recording.
			if (
				openedDeviceId &&
				error.name === "OverconstrainedError" &&
				(error as OverconstrainedError).constraint === "deviceId"
			) {
				diagnostic.defaultCameraRetry(error);
				openedDeviceId = undefined;
				try {
					stream = await requestWebcamStream(undefined);
					// Pin the camera that opened, so a default that changes during
					// the resolution probe cannot swap the camera on a reopen.
					openedDeviceId = readWebcamSettings(stream)?.deviceId || undefined;
				} catch (retryError) {
					if (!(retryError instanceof DOMException) || !stillRequested())
						throw retryError;
					stream = await openNativeMode(retryError, undefined, diagnostic);
					nativeMode = true;
				}
			} else {
				stream = await openNativeMode(error, openedDeviceId, diagnostic);
				nativeMode = true;
			}
		}
		const track = nativeMode ? undefined : stream.getVideoTracks?.()[0];
		const attempt =
			!nativeMode && stillRequested() ? await requestMaximumResolution(track) : undefined;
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
				if (!stillRequested())
					throw new DOMException("Camera no longer requested", "AbortError");
				stream = await requestWebcamStream(openedDeviceId);
			}
		}
		diagnostic.succeeded(stream);
		return stream;
	} catch (error) {
		diagnostic.failed(error);
		throw error;
	}
}

async function openNativeMode(
	error: DOMException,
	deviceId: string | undefined,
	diagnostic: ReturnType<typeof beginWebcamStartup>,
) {
	const rejectedMode =
		error.name === "OverconstrainedError" &&
		["frameRate", "width", "height"].includes((error as OverconstrainedError).constraint);
	// Chromium reports a driver startup timeout as AbortError. Other aborts
	// (for example, closing the preview) should not reopen the camera.
	const startupTimeout =
		error.name === "AbortError" && error.message === "Timeout starting video source";
	if (error.name !== "NotReadableError" && !rejectedMode && !startupTimeout) throw error;
	// Some drivers advertise a mode they cannot start. Keep the camera selection
	// and leave the working mode alone if the driver can start it.
	diagnostic.nativeModeRetry(error);
	return navigator.mediaDevices.getUserMedia({
		audio: false,
		video: deviceId ? { deviceId: { exact: deviceId } } : true,
	});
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

async function retainWebcam(
	shared: ActiveWebcam,
	isCurrent: () => boolean,
): Promise<WebcamCapture> {
	// Each acquisition owns one entry, even if two callers share a predicate.
	const current = () => isCurrent();
	shared.users.add(current);

	const release = () => {
		if (!shared.users.delete(current) || shared.users.size !== 0) return;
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
