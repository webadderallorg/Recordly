export const LINUX_PORTAL_SOURCE_ID = "screen:linux-portal";

/** A dismissed portal is terminal: audio fallback must not reopen the chooser. */
export function isCapturePermissionDismissed(error: unknown): boolean {
	return (
		error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")
	);
}

// Without a portal restore token, Chromium opens a second portal session when
// capture starts, so the system picker can still be waiting for the user here.
// The track ends if that picker is dismissed; this cap only bounds a stalled stream.
const FIRST_PORTAL_FRAME_TIMEOUT_MS = 60_000;
const START_CANCEL_POLL_MS = 100;

export async function waitForBrowserCaptureFrame(
	track: MediaStreamTrack,
	startWasCancelled: () => boolean = () => false,
): Promise<boolean> {
	if (track.readyState === "ended" || startWasCancelled()) return false;
	const video = document.createElement("video");
	video.muted = true;
	const events = new AbortController();
	let timeout: ReturnType<typeof setTimeout> | undefined;
	let cancelPoll: ReturnType<typeof setInterval> | undefined;
	try {
		return await new Promise<boolean>((resolve) => {
			const unavailable = () => resolve(false);
			const listenerOptions = { once: true, signal: events.signal };
			video.addEventListener("loadeddata", () => resolve(true), listenerOptions);
			video.addEventListener("error", unavailable, listenerOptions);
			track.addEventListener("ended", unavailable, listenerOptions);
			timeout = setTimeout(unavailable, FIRST_PORTAL_FRAME_TIMEOUT_MS);
			// Cancelling startup only bumps a generation, so check it while the picker is open.
			cancelPoll = setInterval(() => {
				if (startWasCancelled()) unavailable();
			}, START_CANCEL_POLL_MS);
			video.srcObject = new MediaStream([track]);
			void video.play().catch(unavailable);
		});
	} finally {
		clearTimeout(timeout);
		clearInterval(cancelPoll);
		events.abort();
		video.srcObject = null;
	}
}

export async function acquireBrowserScreenCapture({
	request,
	audio,
	usePortal,
	onAudioFallback,
}: {
	request: (audio: boolean) => Promise<MediaStream>;
	audio: boolean;
	usePortal: boolean;
	onAudioFallback: () => void;
}): Promise<MediaStream> {
	let stream: MediaStream;
	try {
		stream = await request(audio);
	} catch (error) {
		if (!audio || (usePortal && isCapturePermissionDismissed(error))) throw error;
		onAudioFallback();
		return request(false);
	}
	if (audio && stream.getAudioTracks().length === 0) onAudioFallback();
	return stream;
}
