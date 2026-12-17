import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { waitForBrowserCaptureFrame } from "./browserScreenCapture";
import {
	AUDIO_BITRATE_SYSTEM,
	AUDIO_BITRATE_VOICE,
	BITS_PER_MEGABIT,
	CODEC_ALIGNMENT,
	computeBitrate,
	createBrowserRecordingOptions,
	DEFAULT_HEIGHT,
	DEFAULT_WIDTH,
	RECORDER_TIMESLICE_MS,
	RECORDING_FILE_PREFIX,
	TARGET_FRAME_RATE,
} from "./recorderCaptureOptions";
import type { RecorderContext } from "./recorderContext";
import { RecordingFileWriter } from "./recordingFileWriter";
import { getVideoExtensionForMimeType } from "./recordingMimeType";

const PORTAL_RECORDER_START_TIMEOUT_MS = 2000;

function observeRecorderStart(recorder: MediaRecorder, requestedAt: number) {
	const events = new AbortController();
	const cancel = () => events.abort();
	const startedAt = new Promise<number | null>((resolve) => {
		const timeout = setTimeout(() => {
			// Keep the existing clock if Chromium is recording but its event is delayed.
			if (recorder.state === "recording") resolve(requestedAt);
			cancel();
		}, PORTAL_RECORDER_START_TIMEOUT_MS);
		events.signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timeout);
				resolve(null);
			},
			{ once: true },
		);
		const options = { once: true, signal: events.signal };
		recorder.addEventListener(
			"start",
			() => {
				resolve(Date.now());
				cancel();
			},
			options,
		);
		recorder.addEventListener("error", cancel, options);
		recorder.addEventListener("stop", cancel, options);
	});
	return { startedAt, cancel };
}

function startScreenRecorder(
	stream: MediaStream,
	videoTrack: MediaStreamTrack,
	mimeTypes: string[],
	bitrates: { videoBitsPerSecond: number; audioBitsPerSecond: number | undefined },
	waitForStart: boolean,
) {
	const startWithType = (mimeType?: string) => {
		const recorder = new MediaRecorder(
			stream,
			createBrowserRecordingOptions({ ...bitrates, mimeType }),
		);
		const requestedAt = Date.now();
		const portalStart = waitForStart ? observeRecorderStart(recorder, requestedAt) : undefined;
		try {
			recorder.start(RECORDER_TIMESLICE_MS);
		} catch (error) {
			portalStart?.cancel();
			throw error;
		}
		return { recorder, mimeType, requestedAt, portalStart };
	};

	for (const mimeType of mimeTypes.slice(0, -1)) {
		try {
			return startWithType(mimeType);
		} catch (error) {
			if (
				stream.active === false ||
				videoTrack.readyState === "ended" ||
				!(error instanceof DOMException) ||
				(error.name !== "NotSupportedError" && error.name !== "InvalidStateError")
			) {
				throw error;
			}
			console.warn(
				`Could not start the screen recorder with ${mimeType}, trying another codec:`,
				error,
			);
		}
	}

	return startWithType(mimeTypes[mimeTypes.length - 1]);
}

export async function startBrowserRecorder(
	context: Pick<
		RecorderContext,
		| "getMimeTypes"
		| "stream"
		| "recordingSessionTimestamp"
		| "screenWriter"
		| "mediaRecorder"
		| "browserFinalizing"
		| "setFinalizing"
		| "openLoadingEditor"
		| "setRecording"
		| "cleanupCapturedMedia"
		| "getRecordingDurationMs"
		| "notifyRecordingFinalizationFailure"
		| "finalizeRecordingSession"
		| "pendingWebcamPathPromise"
		| "resolvedWebcamPath"
		| "webcamTimeOffsetMs"
		| "hideEditorOverlayCursorByDefault"
		| "captureSourceKind"
		| "beginWebcamCapture"
		| "resetRecordingClock"
		| "webcamStartTime"
	>,
	{
		videoTrack,
		systemAudioIncluded,
		startWasCancelled,
		runPortalCountdown,
	}: {
		videoTrack: MediaStreamTrack;
		systemAudioIncluded: boolean;
		startWasCancelled: () => boolean;
		runPortalCountdown?: () => Promise<boolean>;
	},
) {
	const {
		getMimeTypes,
		stream,
		recordingSessionTimestamp,
		screenWriter,
		mediaRecorder,
		browserFinalizing,
		setFinalizing,
		openLoadingEditor,
		setRecording,
		cleanupCapturedMedia,
		getRecordingDurationMs,
		notifyRecordingFinalizationFailure,
		finalizeRecordingSession,
		pendingWebcamPathPromise,
		resolvedWebcamPath,
		webcamTimeOffsetMs,
		hideEditorOverlayCursorByDefault,
		captureSourceKind,
		beginWebcamCapture,
		resetRecordingClock,
		webcamStartTime,
	} = context;
	if (startWasCancelled()) return;
	let frameAvailable = true;
	if (runPortalCountdown) {
		frameAvailable = await waitForBrowserCaptureFrame(videoTrack);
		if (startWasCancelled()) return;
		if (frameAvailable && videoTrack.readyState !== "ended") {
			const continueRecording = await runPortalCountdown();
			if (!continueRecording || startWasCancelled()) return;
		}
	}
	if (!frameAvailable || videoTrack.readyState === "ended")
		throw Error(
			translate(
				"notifications.noFrames",
				"No video frames were captured. Please record again.",
			),
		);
	let {
		displaySurface,
		width = DEFAULT_WIDTH,
		height = DEFAULT_HEIGHT,
		frameRate = TARGET_FRAME_RATE,
	} = videoTrack.getSettings();

	width = Math.floor(width / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;
	height = Math.floor(height / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;

	const videoBitsPerSecond = computeBitrate(width, height);
	const capturedStream = stream.current!;
	const hasAudio = capturedStream.getAudioTracks().length > 0;
	const audioBitsPerSecond = hasAudio
		? systemAudioIncluded
			? AUDIO_BITRATE_SYSTEM
			: AUDIO_BITRATE_VOICE
		: undefined;
	const { recorder, mimeType, requestedAt, portalStart } = startScreenRecorder(
		capturedStream,
		videoTrack,
		getMimeTypes(),
		{
			audioBitsPerSecond,
			videoBitsPerSecond,
		},
		Boolean(runPortalCountdown),
	);

	console.log(
		`Recording at ${width}x${height} @ ${frameRate ?? TARGET_FRAME_RATE}fps using ${mimeType ?? "browser default"} / ${Math.round(
			videoBitsPerSecond / BITS_PER_MEGABIT,
		)} Mbps`,
	);

	const recordingBlobType = recorder.mimeType || mimeType || "video/webm";
	const timestamp = recordingSessionTimestamp.current ?? Date.now();
	const writer = new RecordingFileWriter(
		window.electronAPI,
		`${RECORDING_FILE_PREFIX}${timestamp}${getVideoExtensionForMimeType(recordingBlobType)}`,
		recordingBlobType,
		(message) => {
			toast.error(message);
			if (recorder.state !== "inactive") recorder.stop();
		},
	);
	screenWriter.current = writer;
	mediaRecorder.current = recorder;
	recorder.ondataavailable = (event) => writer.write(event.data);
	// A monitor resize ends a crop even if its microphone track stays live.
	if (hasAudio)
		videoTrack.addEventListener(
			"ended",
			() => {
				if (recorder.state !== "inactive") recorder.stop();
			},
			{ once: true },
		);
	let recordingStarted = false;
	let stoppedDuringPreparation = false;
	let activated = false;
	const finalize = async () => {
		const operation = beginAppOperation("recording.browser-finalize");
		// Also covers MediaRecorder stopping itself after a write/encoder failure.
		browserFinalizing.current = true;
		setFinalizing(true);
		setRecording(false);
		// Also covers a browser recorder that stops itself before its final write.
		if (!writer.isCancelled) openLoadingEditor();
		await window.electronAPI
			.setRecordingState(false, undefined, undefined, activated ? streamId : undefined)
			.catch((error) => console.warn("Could not reset recording state", error));
		cleanupCapturedMedia();
		if (writer.isCancelled) {
			operation.finish("cancelled");
			try {
				await writer.discard();
			} finally {
				browserFinalizing.current = false;
				setFinalizing(false);
			}
			return;
		}
		try {
			operation.step("finish-file");
			const videoResult = await writer.finish(getRecordingDurationMs(Date.now()));
			if (!videoResult.success) {
				operation.finish("failed");
				console.error("Failed to store video:", videoResult.message);
				await notifyRecordingFinalizationFailure(
					videoResult.message ||
						translate(
							"notifications.saveRecordingFailed",
							"Failed to save the recording.",
						),
				);
				return;
			}

			if (videoResult.path) {
				operation.step("editor-handoff");
				const finalVideoPath = videoResult.path;
				// 1. Launch editor immediately (Optimistic UI)
				await finalizeRecordingSession(finalVideoPath, null);
				operation.finish("succeeded");

				// Once the editor has the screen recording, a missing webcam must
				// not turn that successful handoff into a recording failure.
				const supplemental = beginAppOperation("recording.finalize-sidecars");
				try {
					const webcamPath = pendingWebcamPathPromise.current
						? await pendingWebcamPathPromise.current
						: resolvedWebcamPath.current;
					if (webcamPath) {
						const result = await window.electronAPI.setCurrentRecordingSession({
							videoPath: finalVideoPath,
							webcamPath,
							timeOffsetMs: webcamTimeOffsetMs.current,
							hideOverlayCursorByDefault: hideEditorOverlayCursorByDefault.current,
							captureSourceKind: captureSourceKind.current,
						});
						if (!result.success)
							throw new Error("Could not attach the webcam recording.");
					}
					supplemental.finish("succeeded");
				} catch (error) {
					supplemental.finish("failed");
					console.warn("Could not attach the webcam recording:", error);
					toast.error(translate("notifications.webcamUnavailable", "Webcam unavailable"));
				} finally {
					window.electronAPI.hudOverlayClose?.();
				}
			} else {
				operation.finish("failed");
				await notifyRecordingFinalizationFailure(
					translate("notifications.saveRecordingFailed", "Failed to save the recording."),
				);
			}
		} catch (error) {
			operation.finish("failed");
			console.error("Error saving recording:", error);
			const message = error instanceof Error ? error.message : String(error);
			await notifyRecordingFinalizationFailure(
				translate(
					"notifications.finalizeRecordingError",
					"Failed to finalize the recording. {{error}}",
					{ error: message },
				),
			);
		} finally {
			await pendingWebcamPathPromise.current?.catch((error) =>
				console.warn("Webcam finalization failed", error),
			);
			browserFinalizing.current = false;
			setFinalizing(false);
		}
	};
	recorder.onstop = () => {
		if (!recordingStarted) {
			stoppedDuringPreparation = true;
			return;
		}
		return finalize();
	};
	recorder.onerror = () => {
		setRecording(false);
	};
	// Bind the screen file before enabling input. A short recording can
	// stop before the first MediaRecorder chunk reaches the writer.
	const startedAt = portalStart ? await portalStart.startedAt : requestedAt;
	const streamId =
		startedAt !== null && !startWasCancelled() && recorder.state !== "inactive"
			? await writer.prepare()
			: undefined;
	if (!streamId || startWasCancelled() || startedAt === null) {
		writer.cancel();
		recorder.ondataavailable = null;
		recorder.onstop = null;
		recorder.onerror = null;
		if (recorder.state !== "inactive") recorder.stop();
		mediaRecorder.current = null;
		screenWriter.current = null;
		await writer.discard();
		if (startWasCancelled()) return;
		if (writer.failureMessage) throw new Error(writer.failureMessage);
		throw new Error(
			translate(
				"notifications.noFrames",
				"No video frames were captured. Please record again.",
			),
		);
	}

	recordingStarted = true;
	const clockStartedAt = startedAt ?? requestedAt;
	resetRecordingClock(clockStartedAt);
	// Inactive can precede the final dataavailable and stop events. Replay only
	// an already delivered stop, otherwise let onstop drain those last chunks.
	if (stoppedDuringPreparation) return finalize();
	if (recorder.state === "inactive") return;
	beginWebcamCapture();
	webcamTimeOffsetMs.current =
		webcamStartTime.current === null ? 0 : webcamStartTime.current - clockStartedAt;
	setRecording(true);
	activated = true;
	try {
		await window.electronAPI?.setRecordingState(
			true,
			clockStartedAt,
			Boolean(portalStart && displaySurface === "monitor"),
			streamId,
		);
	} catch (stateError) {
		console.warn("Failed to notify main process that recording started:", stateError);
	}
}
