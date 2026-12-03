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
const initialWebcamSettings = { width: 1280, height: 720, idealFrameRate: 60, maxFrameRate: 60 };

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
				candidate.stream.getVideoTracks()[0]?.getSettings().deviceId === deviceId,
		);
		const defaultCapture = activeWebcams.get(undefined);
		if (!capture && defaultCapture && !defaultCapture.stream) {
			const pendingDefault = await retainWebcam(defaultCapture).catch(() => undefined);
			if (
				pendingDefault?.stream.active &&
				pendingDefault.stream.getVideoTracks()[0]?.getSettings().deviceId === deviceId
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
		const stream = await requestWebcamStream(deviceId);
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
