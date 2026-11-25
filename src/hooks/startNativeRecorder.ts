import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { RecorderContext } from "./recorderContext";
export async function startNativeRecorder(
	context: Pick<
		RecorderContext,
		| "systemAudioEnabled"
		| "microphoneEnabled"
		| "microphoneDeviceId"
		| "nativeScreenRecording"
		| "nativeWindowsRecording"
		| "nativeWarmStartActive"
		| "discardActiveNativeCapture"
		| "cleanupCapturedMedia"
		| "stopWebcamRecorder"
		| "logNativeCaptureDiagnostics"
		| "hasShownNativeWindowsFallbackToast"
		| "setRecording"
		| "setCountdownActive"
		| "countdownDelay"
		| "microphoneFallback"
		| "beginWebcamCapture"
		| "resetRecordingClock"
		| "webcamTimeOffsetMs"
		| "webcamStartTime"
		| "stopMicFallbackRecorder"
	>,
	{
		selectedSource,
		useNativeWindowsCapture,
		useNativeLinuxPortalCapture = false,
		micLabel,
		shouldWarmStartNativeCapture,
		shouldPostStartCountdown = false,
		startWasCancelled,
		webcamReady,
	}: {
		selectedSource: ProcessedDesktopSource;
		useNativeWindowsCapture: boolean;
		useNativeLinuxPortalCapture?: boolean;
		micLabel?: string;
		shouldWarmStartNativeCapture: boolean;
		shouldPostStartCountdown?: boolean;
		startWasCancelled: () => boolean;
		/** Webcam opening runs while ScreenCaptureKit starts; await before beginning its capture. */
		webcamReady?: Promise<void>;
	},
) {
	const {
		systemAudioEnabled,
		microphoneEnabled,
		microphoneDeviceId,
		nativeScreenRecording,
		nativeWindowsRecording,
		nativeWarmStartActive,
		discardActiveNativeCapture,
		cleanupCapturedMedia,
		stopWebcamRecorder,
		logNativeCaptureDiagnostics,
		hasShownNativeWindowsFallbackToast,
		setRecording,
		setCountdownActive,
		countdownDelay,
		microphoneFallback,
		beginWebcamCapture,
		resetRecordingClock,
		webcamTimeOffsetMs,
		webcamStartTime,
		stopMicFallbackRecorder,
	} = context;

	const startCountdown = () => {
		setCountdownActive(true);
		return window.electronAPI
			.startCountdown(countdownDelay)
			.catch((error: unknown) => ({
				success: false,
				cancelled: false,
				error: error instanceof Error ? error.message : String(error),
			}))
			.finally(() => setCountdownActive(false));
	};
	// Show the countdown immediately and let ScreenCaptureKit warm up underneath it.
	let countdown: ReturnType<typeof startCountdown> | null = shouldWarmStartNativeCapture
		? startCountdown()
		: null;

	try {
		const nativeResult = await window.electronAPI.startNativeScreenRecording(selectedSource, {
			capturesSystemAudio: systemAudioEnabled,
			capturesMicrophone: microphoneEnabled,
			microphoneDeviceId,
			microphoneLabel: micLabel,
			...(shouldPostStartCountdown ? { startLinuxCapturePaused: true } : {}),
		});
		if (nativeResult.success && startWasCancelled()) {
			nativeScreenRecording.current = true;
			nativeWindowsRecording.current = useNativeWindowsCapture;
			nativeWarmStartActive.current = shouldWarmStartNativeCapture;
			await discardActiveNativeCapture();
			cleanupCapturedMedia();
			await stopWebcamRecorder();
			return "finished";
		}
		if (!nativeResult.success) {
			if (useNativeWindowsCapture) {
				if (nativeResult.windowUnavailable) {
					void logNativeCaptureDiagnostics("start-native-screen-recording");
					return "source-unavailable";
				}
				console.warn(
					"Native Windows capture failed, falling back to browser capture:",
					nativeResult.error ?? nativeResult.message,
				);
				void logNativeCaptureDiagnostics("start-native-screen-recording");
				if (!hasShownNativeWindowsFallbackToast.current) {
					hasShownNativeWindowsFallbackToast.current = true;
					toast.warning(
						translate(
							"notifications.windowsStartFailed",
							"Native Windows capture failed to start. Falling back to browser capture.",
						),
					);
				}
			} else if (useNativeLinuxPortalCapture) {
				const reason = nativeResult.error ?? nativeResult.message ?? "";
				if (nativeResult.captureCancelled) {
					setRecording(false);
					cleanupCapturedMedia();
					await stopWebcamRecorder();
					return "failed";
				}
				console.warn(
					"Native Linux portal capture failed, falling back to browser capture:",
					reason,
				);
			} else if (!nativeResult.userNotified) {
				throw new Error(
					nativeResult.error ??
						nativeResult.message ??
						"Failed to start native screen recording",
				);
			} else {
				setRecording(false);
				cleanupCapturedMedia();
				await stopWebcamRecorder();
				return "failed";
			}
		}

		if (nativeResult.success) {
			nativeScreenRecording.current = true;
			nativeWindowsRecording.current = useNativeWindowsCapture;
			// The capture is already writing frames. Hold it until the countdown and the
			// webcam (which can take seconds to open) are ready, so the file starts when
			// the recording UI and desktop dimming appear rather than seconds earlier.
			// Linux portal capture (shouldPostStartCountdown) already starts paused.
			const waitForWebcam =
				!shouldWarmStartNativeCapture &&
				!shouldPostStartCountdown &&
				!(await hasSettled(webcamReady));
			let holdingCapture = shouldPostStartCountdown;
			if (shouldWarmStartNativeCapture || shouldPostStartCountdown || waitForWebcam) {
				nativeWarmStartActive.current = true;
			}
			if (shouldWarmStartNativeCapture || waitForWebcam) {
				const pauseResult = await window.electronAPI.pauseNativeScreenRecording();
				if (startWasCancelled()) {
					return "finished";
				}
				if (pauseResult.success) {
					holdingCapture = true;
				} else if (shouldWarmStartNativeCapture) {
					throw new Error(
						pauseResult.error ??
							pauseResult.message ??
							"Failed to pause native capture before countdown",
					);
				} else {
					console.warn(
						"Could not hold native capture while the webcam opens:",
						pauseResult.error ?? pauseResult.message,
					);
					nativeWarmStartActive.current = false;
				}
			}

			if (shouldWarmStartNativeCapture || shouldPostStartCountdown) {
				const countdownResult = await (countdown ?? startCountdown());
				countdown = null;
				if (!countdownResult.success || countdownResult.cancelled || startWasCancelled()) {
					if (!startWasCancelled()) {
						await discardActiveNativeCapture();
					}
					cleanupCapturedMedia();
					await stopWebcamRecorder();
					return "finished";
				}
			}

			if (holdingCapture) {
				await webcamReady;
				if (startWasCancelled()) {
					return "finished";
				}
				const resumeResult = await window.electronAPI.resumeNativeScreenRecording();
				if (startWasCancelled()) {
					return "finished";
				}
				if (!resumeResult.success) {
					throw new Error(
						resumeResult.error ??
							resumeResult.message ??
							"Failed to resume native capture",
					);
				}
				nativeWarmStartActive.current = false;
			}
			if (startWasCancelled()) {
				return "finished";
			}

			// The screen is capturing again, so stamp its start before beginning the webcam.
			const mainStartedAt = Date.now();
			microphoneFallback.resetStartDelay();
			resetRecordingClock(mainStartedAt);
			const startWebcam = async () => {
				await webcamReady;
				if (startWasCancelled()) return;
				beginWebcamCapture();
				webcamTimeOffsetMs.current =
					webcamStartTime.current === null ? 0 : webcamStartTime.current - mainStartedAt;
			};

			// When native mic capture is unavailable or explicitly bypassed,
			// record mic via browser getUserMedia as a sidecar file.
			const startMicrophone = async () => {
				if (!nativeResult.microphoneFallbackRequired || !microphoneEnabled) return true;
				if (useNativeWindowsCapture) {
					await window.electronAPI
						.beginWindowsRecordingCursorCapture?.()
						.catch((error) => {
							console.warn("Could not start early Windows cursor capture:", error);
						});
					if (startWasCancelled()) return false;
				}
				void logNativeCaptureDiagnostics("start-browser-microphone-fallback");
				console.info("Using browser microphone processing for this recording.");
				return microphoneFallback.start({
					microphoneDeviceId,
					mainStartedAt,
					startWasCancelled,
				});
			};
			const [microphoneStarted] = await Promise.all([startMicrophone(), startWebcam()]);
			if (!microphoneStarted || startWasCancelled()) {
				await stopMicFallbackRecorder();
				await stopWebcamRecorder();
				cleanupCapturedMedia();
				return "finished";
			}

			if (nativeResult.systemAudioCaptureUnavailable) {
				toast.warning(
					translate(
						"notifications.systemAudioUnavailable",
						"System audio is not available for this source. Recording will continue without system audio.",
					),
					{ id: "recording-system-audio-unavailable", duration: 10000 },
				);
			}

			setRecording(true);
			try {
				await window.electronAPI?.setRecordingState(true);
			} catch (stateError) {
				console.warn(
					"Failed to notify main process that native recording started:",
					stateError,
				);
			}

			return "finished";
		}

		if (countdown) {
			const result = await countdown;
			countdown = null;
			if (startWasCancelled()) return "finished";
			if (result.cancelled) {
				cleanupCapturedMedia();
				await stopWebcamRecorder();
				return "finished";
			}
			if (!result.success) return "browser-fallback-needs-countdown";
		}
		return "browser-fallback";
	} finally {
		if (countdown) {
			// Startup ended early; stop the countdown that was running alongside it.
			await window.electronAPI.cancelCountdown().catch(() => undefined);
			await countdown;
		}
	}
}

/** Whether a promise has already settled, checked after one event-loop turn. */
function hasSettled(promise: Promise<unknown> | undefined) {
	if (!promise) return Promise.resolve(true);
	return Promise.race([
		promise.then(
			() => true,
			() => true,
		),
		new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
	]);
}
