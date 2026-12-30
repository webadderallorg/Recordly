import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { isFixedRegionSource } from "@/shared/captureSourceKind";
import { acquireRecorderBrowserStream } from "./acquireRecorderBrowserStream";
import { isCapturePermissionDismissed, LINUX_PORTAL_SOURCE_ID } from "./browserScreenCapture";
import type { RecorderContext } from "./recorderContext";
import { startBrowserRecorder } from "./startBrowserRecorder";
import { startNativeRecorder } from "./startNativeRecorder";
export function useRecorderStartup(context: RecorderContext) {
	const {
		startInFlight,
		recordingActive,
		browserFinalizing,
		nativeScreenRecording,
		pendingNativeDiscardGeneration,
		recordingStartGeneration,
		hasPromptedForReselect,
		pendingStart,
		setStarting,
		prepareRecordingStart,
		cleanupCapturedMedia,
		stopWebcamRecorder,
		countdownDelay,
		setCountdownActive,
		resetRecordingClock,
		setRecording,
		discardActiveNativeCapture,
		stopMicFallbackRecorder,
	} = context;
	const startRecording = async () => {
		if (startInFlight.current || recordingActive.current || browserFinalizing.current) {
			return;
		}
		// Do not advance past a failed native discard while the HUD can still retry it.
		if (
			nativeScreenRecording.current &&
			pendingNativeDiscardGeneration.current === recordingStartGeneration.current
		) {
			toast.error(
				translate(
					"notifications.discardIncomplete",
					"The recording could not be fully discarded. Try again before starting another take.",
				),
			);
			return;
		}
		const operation = beginAppOperation("recording.start");
		const startGeneration = recordingStartGeneration.current + 1;
		recordingStartGeneration.current = startGeneration;
		const startWasCancelled = () => recordingStartGeneration.current !== startGeneration;
		let startupFailed = false;
		const startupWasAborted = () => startupFailed || startWasCancelled();
		let usingLinuxPortal = false;
		const runCountdown = async () => {
			if (countdownDelay <= 0) return true;
			operation.step("countdown");
			setCountdownActive(true);
			try {
				const result = await window.electronAPI.startCountdown(countdownDelay);
				if (startWasCancelled()) return false;
				if (!result.success || result.cancelled) {
					cleanupCapturedMedia();
					await stopWebcamRecorder();
					return false;
				}
			} finally {
				setCountdownActive(false);
			}
			resetRecordingClock(Date.now());
			return true;
		};

		let hudSourceSelectionActive = false;
		const setHudSourceSelectionActive = (active: boolean) => {
			if (hudSourceSelectionActive === active) {
				return;
			}

			hudSourceSelectionActive = active;
			window.electronAPI?.hudOverlaySetSourceSelectionActive?.(active);
		};

		hasPromptedForReselect.current = false;
		startInFlight.current = true;
		let finishStart!: () => void;
		pendingStart.current = new Promise<void>((resolve) => {
			finishStart = resolve;
		});
		setStarting(true);
		let sessionReservationToken: string | undefined;
		let reselectSource = false;

		try {
			operation.step("reserve-session");
			const reservation = await window.electronAPI.reserveRecordingSession();
			if (!reservation.success) {
				operation.finish("blocked");
				toast.error(reservation.message);
				return;
			}
			sessionReservationToken = reservation.token;
			if (startWasCancelled()) return;
			operation.step("prepare-source");
			const preparedStart = await prepareRecordingStart();
			if (!preparedStart || startWasCancelled()) {
				cleanupCapturedMedia();
				await stopWebcamRecorder();
				return;
			}

			const {
				selectedSource,
				useNativeMacScreenCapture,
				useNativeWindowsCapture,
				useNativeLinuxPortalCapture = false,
				micLabel,
				webcamReady,
			} = preparedStart;
			usingLinuxPortal = selectedSource.id === LINUX_PORTAL_SOURCE_ID;
			const useNativeCapture =
				useNativeMacScreenCapture || useNativeWindowsCapture || useNativeLinuxPortalCapture;
			const usesFixedWindowsRegion =
				useNativeWindowsCapture && isFixedRegionSource(selectedSource);
			const shouldWarmStartNativeCapture =
				(useNativeMacScreenCapture ||
					(useNativeWindowsCapture && !usesFixedWindowsRegion)) &&
				countdownDelay > 0;
			const shouldPostStartCountdown = useNativeLinuxPortalCapture && countdownDelay > 0;
			if (
				!usingLinuxPortal &&
				!useNativeLinuxPortalCapture &&
				!shouldWarmStartNativeCapture &&
				!(await runCountdown())
			)
				return;

			let nativeWindowsCaptureStartFailed = false;

			if (useNativeCapture) {
				operation.step(
					useNativeWindowsCapture
						? "windows-native"
						: useNativeLinuxPortalCapture
							? "linux-portal-native"
							: "mac-native",
				);
				const outcome = await startNativeRecorder(context, {
					selectedSource,
					useNativeWindowsCapture,
					useNativeLinuxPortalCapture,
					micLabel,
					shouldWarmStartNativeCapture,
					shouldPostStartCountdown,
					startWasCancelled: startupWasAborted,
					webcamReady,
				});
				if (outcome === "source-unavailable") {
					startupFailed = true;
					reselectSource = !startWasCancelled();
					operation.finish(reselectSource ? "failed" : "cancelled");
					return;
				}
				if (outcome === "failed") {
					operation.finish(startWasCancelled() ? "cancelled" : "failed");
					return;
				}
				if (outcome === "finished" || startWasCancelled()) return;
				if (
					outcome === "browser-fallback-needs-countdown" ||
					(useNativeLinuxPortalCapture && !usingLinuxPortal)
				) {
					if (!(await runCountdown())) return;
				} else if (shouldWarmStartNativeCapture) {
					resetRecordingClock(Date.now());
				}
				nativeWindowsCaptureStartFailed = useNativeWindowsCapture;
			}

			if (startWasCancelled()) return;
			operation.step(usingLinuxPortal ? "portal-capture" : "browser-capture");
			// Chromium cannot target a WASAPI endpoint. Never substitute default playback
			// when native capture was unavailable or failed for an explicit output.
			let browserContext = context;
			if (
				preparedStart.platform === "win32" &&
				context.systemAudioEnabled &&
				context.systemAudioDeviceId &&
				context.systemAudioDeviceId !== "default"
			) {
				browserContext = { ...context, systemAudioEnabled: false };
				toast.warning(
					translate(
						"notifications.systemAudioUnavailable",
						"System audio is not available for this source. Recording will continue without system audio.",
					),
					{ id: "recording-system-audio-unavailable", duration: 10000 },
				);
			}
			// The webcam opens while the screen stream is acquired; both must be ready to record.
			const [{ videoTrack, systemAudioIncluded }] = await Promise.all([
				acquireRecorderBrowserStream(browserContext, {
					selectedSource,
					nativeWindowsCaptureStartFailed,
				}),
				webcamReady,
			]);
			operation.step("start-browser-recorder");
			await startBrowserRecorder(context, {
				videoTrack,
				systemAudioIncluded,
				startWasCancelled: startupWasAborted,
				runPortalCountdown: usingLinuxPortal ? runCountdown : undefined,
			});
		} catch (error) {
			startupFailed = true;
			const missingWaylandScreenCast =
				!startWasCancelled() &&
				usingLinuxPortal &&
				(await window.electronAPI.isWaylandScreenCastMissing?.().catch(() => false));
			const portalDismissed = usingLinuxPortal && isCapturePermissionDismissed(error);
			operation.finish(startWasCancelled() || portalDismissed ? "cancelled" : "failed");
			if (!startWasCancelled() && (missingWaylandScreenCast || !portalDismissed)) {
				console.error("Failed to start recording:", error);
				if (missingWaylandScreenCast) {
					alert(
						translate(
							"notifications.waylandScreenCastMissing",
							"Screen recording on Wayland needs a ScreenCast portal. Install the screen-sharing portal for your desktop, or switch to an X11 session and try again.",
						),
					);
				} else {
					alert(
						error instanceof Error
							? translate(
									"notifications.startRecordingError",
									"Failed to start recording: {{error}}",
									{ error: error.message },
								)
							: translate(
									"notifications.startRecordingFailed",
									"Failed to start recording",
								),
					);
				}
			}
			setRecording(false);
		} finally {
			operation.finish(recordingActive.current ? "succeeded" : "cancelled");
			try {
				if (startupWasAborted()) {
					try {
						await discardActiveNativeCapture();
					} finally {
						cleanupCapturedMedia();
						await Promise.allSettled([
							stopMicFallbackRecorder(),
							stopWebcamRecorder(),
							// This also restores the Windows cursor hidden during browser startup.
							window.electronAPI.setRecordingState(false),
						]);
					}
				}
			} catch (error) {
				console.warn("Failed to clean up recording startup:", error);
			}
			try {
				await window.electronAPI.finishRecordingStartup();
			} catch (error) {
				console.warn("Failed to release recording startup protection:", error);
			}
			setHudSourceSelectionActive(false);
			if (sessionReservationToken) {
				window.electronAPI.releaseRecordingStartup(sessionReservationToken);
			}
			startInFlight.current = false;
			pendingStart.current = null;
			setStarting(false);
			finishStart();
			if (reselectSource && !startWasCancelled()) {
				toast.error(
					translate("notifications.selectSource", "Please select a source to record"),
				);
				try {
					await window.electronAPI.openSourceSelector();
				} catch (error) {
					console.warn("Could not reopen the recording source selector:", error);
				}
			}
		}
	};
	return { startRecording };
}
