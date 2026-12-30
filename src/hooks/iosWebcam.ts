import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { CommittedIOSRecording } from "@/shared/iosCapture";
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
	let captured = false;
	let closed: Promise<string | null> | undefined;
	let offset = 0;
	// Start as soon as both signals arrive. Stop can follow the first frame in the same turn.
	function beginIfReady() {
		if (!prepared || origin === undefined || closed) return;
		camera.beginWebcamCapture();
		if (camera.webcamStartTime.current === null) return;
		captured = true;
		offset = camera.webcamStartTime.current - origin;
		camera.webcamTimeOffsetMs.current = offset;
		void camera.webcamWriter.current?.prepare().catch(warnWebcam);
	}
	void camera
		.prepareWebcamRecorder(sessionId)
		.then(() => {
			if (closed) return;
			prepared = true;
			beginIfReady();
		})
		.catch(warnWebcam);
	function close(discard = false) {
		if (closed) return closed;
		if (discard) camera.webcamWriter.current?.cancel();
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
		async attach(recording: CommittedIOSRecording) {
			const webcamPath = await close();
			if (recording.sessionId !== sessionId) return;
			// Never record after Stop to fill in a missing track on a very short take.
			if (origin === undefined || !prepared) {
				toast.warning(translate("notifications.webcamUnavailable", "Webcam unavailable"));
				return;
			}
			if (!captured || !webcamPath) return;
			try {
				const result = await window.electronAPI.setCurrentRecordingSession(
					{
						videoPath: recording.videoPath,
						webcamPath,
						timeOffsetMs: offset,
						hideOverlayCursorByDefault: recording.hideOverlayCursorByDefault,
						captureMetadata: recording.captureMetadata,
					},
					{ supplemental: true },
				);
				if (!result.success) throw new Error("Webcam session update failed");
			} catch (error) {
				warnWebcam(error);
			}
		},
	};
}
