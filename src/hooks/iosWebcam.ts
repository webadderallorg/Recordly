import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { useRecorderWebcam } from "./useRecorderWebcam";

export type IOSWebcam = Pick<
	ReturnType<typeof useRecorderWebcam>,
	| "prepareWebcamRecorder"
	| "beginWebcamCapture"
	| "stopWebcamRecorder"
	| "releaseWebcamCapture"
	| "webcamStartTime"
	| "webcamTimeOffsetMs"
	| "webcamWriter"
	| "webcamRecordingError"
> & {
	enabled: boolean;
	resetRecordingClock: (startedAt: number) => void;
};

function warnWebcam(error: unknown) {
	console.warn("Could not attach the device recording webcam:", error);
	toast.error(translate("notifications.webcamUnavailable", "Webcam unavailable"));
}

/** Own only the camera requested by this launch, never a take observed from another window. */
export function prepareIOSWebcam(camera: IOSWebcam, sessionId: string) {
	let origin: number | undefined;
	let prepared = false;
	let closed: Promise<string | null> | undefined;
	// Start as soon as both signals arrive. Stop can follow the first frame in the same turn.
	function beginIfReady() {
		if (!prepared || origin === undefined || closed) return;
		camera.beginWebcamCapture();
		if (camera.webcamStartTime.current === null) return;
		const offset = Math.max(0, Math.round(camera.webcamStartTime.current - origin));
		camera.webcamTimeOffsetMs.current = offset;
		// Main must know the offset before a quit or recovery can tear down this renderer.
		void camera.webcamWriter.current?.prepare(offset).catch(warnWebcam);
	}
	void camera
		.prepareWebcamRecorder(sessionId)
		.then(() => {
			if (closed) return;
			prepared = true;
			beginIfReady();
		})
		.catch(warnWebcam);
	function close(reason: "save" | "discard" | "release") {
		if (closed) return closed;
		if (reason === "discard") camera.webcamWriter.current?.cancel();
		if (reason === "save" && (origin === undefined || !prepared)) {
			toast.warning(translate("notifications.webcamUnavailable", "Webcam unavailable"));
		}
		// Invalidate a pending getUserMedia before it can start a late camera.
		if (camera.webcamStartTime.current === null) camera.releaseWebcamCapture();
		closed = camera.stopWebcamRecorder().catch((error) => {
			warnWebcam(error);
			return null;
		});
		return closed;
	}
	return {
		sessionId,
		begin(elapsedMs: number) {
			if (origin !== undefined || closed) return;
			origin = Date.now() - elapsedMs;
			camera.resetRecordingClock(origin);
			beginIfReady();
		},
		close,
	};
}
