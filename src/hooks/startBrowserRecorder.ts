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

async function startScreenRecorder(
	stream: MediaStream,
	videoTrack: MediaStreamTrack,
	mimeTypes: string[],
	bitrates: { videoBitsPerSecond: number; audioBitsPerSecond: number | undefined },
	waitForStart: boolean,
	timestamp: number,
	startWasCancelled: () => boolean,
) {
	const startWithType = async (mimeType?: string) => {
		const recorder = new MediaRecorder(
			stream,
			createBrowserRecordingOptions({ ...bitrates, mimeType }),
		);
		// Bind storage before video starts so slow file creation cannot drop the
		// first clicks. Each codec attempt owns and cleans up its own output.
		const recordingBlobType = recorder.mimeType || mimeType || "video/webm";

		const writer = new RecordingFileWriter(
			window.electronAPI,
			`${RECORDING_FILE_PREFIX}${timestamp}${getVideoExtensionForMimeType(recordingBlobType)}`,
			recordingBlobType,
			(message) => {
				toast.error(message);
				if (recorder.state !== "inactive") recorder.stop();
			},
		);

		const streamId = await writer.prepare();
		if (
			!streamId ||
			startWasCancelled() ||
			videoTrack.readyState === "ended" ||
			stream.active === false
		) {
			await writer.discard();
			if (startWasCancelled()) return null;
			throw Error(
				writer.failureMessage ||
					translate(
						"notifications.noFrames",
						"No video frames were captured. Please record again.",
					),
			);
		}
		const requestedAt = Date.now();
		const portalStart = waitForStart ? observeRecorderStart(recorder, requestedAt) : undefined;
		try {
			recorder.start(RECORDER_TIMESLICE_MS);
		} catch (error) {
			portalStart?.cancel();
			await writer.discard();
			throw error;
		}
		return { recorder, mimeType, requestedAt, portalStart, writer, streamId };
	};

	for (const mimeType of mimeTypes.slice(0, -1)) {
		try {
			return await startWithType(mimeType);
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
		frameAvailable = await waitForBrowserCaptureFrame(videoTrack, startWasCancelled);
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
	const settings = videoTrack.getSettings();
	// After the first frame this is the shared surface's real size. Main matches
	// it to a display, since Electron labels every portal stream as a window.
	const frameSize =
		settings.width && settings.height
			? { width: settings.width, height: settings.height }
			: undefined;
	let {
		width = DEFAULT_WIDTH,
		height = DEFAULT_HEIGHT,
		frameRate = TARGET_FRAME_RATE,
	} = settings;

	width = Math.floor(width / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;
	height = Math.floor(height / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;

	const canTrack =
		runPortalCountdown &&
		frameSize &&
		(await window.electronAPI?.canTrackPortalFrame?.(frameSize).catch(() => false));
	if (startWasCancelled()) return;
	const videoBitsPerSecond = computeBitrate(width, height);
	const capturedStream = stream.current!;
	const hasAudio = capturedStream.getAudioTracks().length > 0;
	const audioBitsPerSecond = hasAudio
		? systemAudioIncluded
			? AUDIO_BITRATE_SYSTEM
			: AUDIO_BITRATE_VOICE
		: undefined;
	const started = await startScreenRecorder(
		capturedStream,
		videoTrack,
		getMimeTypes(),
		{
			audioBitsPerSecond,
			videoBitsPerSecond,
		},
		Boolean(runPortalCountdown),
		recordingSessionTimestamp.current ?? Date.now(),
		startWasCancelled,
	);
	if (!started) return;
	const { recorder, mimeType, requestedAt, portalStart, writer, streamId } = started;

	console.log(
		`Recording at ${width}x${height} @ ${frameRate ?? TARGET_FRAME_RATE}fps using ${mimeType ?? "browser default"} / ${Math.round(
			videoBitsPerSecond / BITS_PER_MEGABIT,
		)} Mbps`,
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
	let stoppedDuringStartup = false;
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
		let pendingTake: string | undefined;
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
				pendingTake = finalVideoPath;
				window.electronAPI.setRecordingSidecarsPending(finalVideoPath, true);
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
						const result = await window.electronAPI.setCurrentRecordingSession(
							{
								videoPath: finalVideoPath,
								webcamPath,
								timeOffsetMs: webcamTimeOffsetMs.current,
								hideOverlayCursorByDefault:
									hideEditorOverlayCursorByDefault.current,
								captureSourceKind: captureSourceKind.current,
							},
							{ supplemental: true },
						);
						if (!result.success)
							throw new Error("Could not attach the webcam recording.");
					}
					supplemental.finish("succeeded");
				} catch (error) {
					supplemental.finish("failed");
					console.warn("Could not attach the webcam recording:", error);
					toast.error(translate("notifications.webcamUnavailable", "Webcam unavailable"));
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
			if (pendingTake) {
				window.electronAPI.setRecordingSidecarsPending(pendingTake, false);
				window.electronAPI.hudOverlayClose?.();
			}
			browserFinalizing.current = false;
			setFinalizing(false);
		}
	};
	recorder.onstop = () => {
		if (!recordingStarted) {
			stoppedDuringStartup = true;
			return;
		}
		return finalize();
	};
	recorder.onerror = () => {
		setRecording(false);
	};
	const startedAt = portalStart ? await portalStart.startedAt : requestedAt;
	if (startWasCancelled() || startedAt === null) {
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
	if (stoppedDuringStartup) return finalize();
	if (recorder.state === "inactive") return;
	beginWebcamCapture();
	webcamTimeOffsetMs.current =
		webcamStartTime.current === null ? 0 : webcamStartTime.current - clockStartedAt;
	setRecording(true);
	activated = true;
	try {
		const current = portalStart && canTrack ? videoTrack.getSettings() : undefined;
		const stable =
			current && current.width === frameSize?.width && current.height === frameSize?.height;
		await window.electronAPI?.setRecordingState(
			true,
			clockStartedAt,
			stable ? frameSize : undefined,
			streamId,
		);
	} catch (stateError) {
		console.warn("Failed to notify main process that recording started:", stateError);
	}
}
