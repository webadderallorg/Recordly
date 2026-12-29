import { useCallback, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { agentCaptureFinished } from "./agentCapture";
import type { RecorderCoreContext } from "./recorderContext";
export function useRecorderEditorSession(
	context: Pick<
		RecorderCoreContext,
		| "setFinalizing"
		| "hideEditorOverlayCursorByDefault"
		| "webcamBackgroundBlur"
		| "captureSourceKind"
		| "webcamTimeOffsetMs"
	>,
) {
	const {
		setFinalizing,
		hideEditorOverlayCursorByDefault,
		webcamBackgroundBlur,
		captureSourceKind,
		webcamTimeOffsetMs,
	} = context;
	const recordingWebcamBlur = useRef(webcamBackgroundBlur);
	const loadingEditorOpen = useRef<Promise<boolean> | null>(null);

	const openLoadingEditor = useCallback(() => {
		if (loadingEditorOpen.current) return loadingEditorOpen.current;
		loadingEditorOpen.current =
			window.electronAPI
				.openLoadingRecordingEditor?.()
				.then((result) => result.success)
				.catch((error) => {
					console.warn("Could not open loading editor:", error);
					return false;
				}) ?? Promise.resolve(false);
		return loadingEditorOpen.current;
	}, []);

	const notifyRecordingFinalizationFailure = useCallback(
		async (message: string) => {
			setFinalizing(false);
			const loading = loadingEditorOpen.current;
			loadingEditorOpen.current = null;
			try {
				if (await loading) await window.electronAPI.finishRecordingEditor?.(message);
			} catch (error) {
				console.warn("Could not notify the loading editor:", error);
			}
			toast.error(message, { duration: 10000 });
		},
		[setFinalizing],
	);

	const logNativeCaptureDiagnostics = useCallback(async (context: string) => {
		if (typeof window.electronAPI?.getLastNativeCaptureDiagnostics !== "function") {
			return;
		}

		try {
			const result = await window.electronAPI.getLastNativeCaptureDiagnostics();
			if (result.success && result.diagnostics) {
				// Main persists the structured support event independently of the recorder window.
				const { backend, phase, timestamp } = result.diagnostics;
				console.info(`[NativeCaptureDiagnostics:${context}]`, backend, phase, timestamp);
			}
		} catch (error) {
			console.warn("Failed to load native capture diagnostics:", error);
		}
	}, []);

	const buildNativeCaptureFailureMessage = useCallback(
		async (context: string, fallbackMessage: string) => {
			if (typeof window.electronAPI?.getLastNativeCaptureDiagnostics !== "function") {
				return fallbackMessage;
			}

			try {
				const result = await window.electronAPI.getLastNativeCaptureDiagnostics();
				const diagnostics = result.success ? (result.diagnostics ?? null) : null;
				if (!diagnostics) {
					return fallbackMessage;
				}

				const details: string[] = [];
				if (diagnostics.error) {
					details.push(diagnostics.error);
				}
				if (diagnostics.outputPath && (diagnostics.fileSizeBytes ?? 0) > 0) {
					details.push(
						translate("notifications.savedFile", "Saved file: {{path}}", {
							path: diagnostics.outputPath,
						}),
					);
				}

				return details.length > 0
					? `${fallbackMessage} ${details.join(". ")}`
					: fallbackMessage;
			} catch (error) {
				console.warn(
					`[NativeCaptureDiagnostics:${context}] Could not read diagnostics:`,
					error,
				);
				return fallbackMessage;
			}
		},
		[],
	);

	const finalizeRecordingSession = useCallback(
		async (videoPath: string, webcamPath: string | null, adopt = true) => {
			const session = {
				webcamBackgroundBlur: recordingWebcamBlur.current,
				videoPath,
				webcamPath,
				timeOffsetMs: webcamTimeOffsetMs.current,
				hideOverlayCursorByDefault: hideEditorOverlayCursorByDefault.current,
				captureSourceKind: captureSourceKind.current,
			};
			if (!adopt) {
				loadingEditorOpen.current = null;
				try {
					await window.electronAPI.setCurrentRecordingSession(session, {
						supplemental: true,
					});
				} finally {
					setFinalizing(false);
				}
				agentCaptureFinished(videoPath);
				return;
			}
			const start = performance.now();
			console.log("[PERF:RENDERER] Finalize Session & Switch to Editor: STARTED");
			const shouldHideOverlayCursor = session.hideOverlayCursorByDefault;
			try {
				if (webcamPath) {
					await window.electronAPI.setCurrentRecordingSession(session);
				} else {
					await window.electronAPI.setCurrentVideoPath(videoPath, {
						hideOverlayCursorByDefault: shouldHideOverlayCursor,
						webcamBackgroundBlur: session.webcamBackgroundBlur,
						captureSourceKind: captureSourceKind.current,
					});
				}
			} catch (error) {
				console.error("Failed to persist recording session metadata:", error);

				try {
					await window.electronAPI.setCurrentVideoPath(videoPath, {
						hideOverlayCursorByDefault: shouldHideOverlayCursor,
						webcamBackgroundBlur: session.webcamBackgroundBlur,
						captureSourceKind: captureSourceKind.current,
					});
				} catch (fallbackError) {
					console.error("Failed to persist fallback video path:", fallbackError);
				}
			}

			agentCaptureFinished(videoPath);
			setFinalizing(false);
			if (await loadingEditorOpen.current) await window.electronAPI.finishRecordingEditor();
			else await window.electronAPI.switchToEditor();
			loadingEditorOpen.current = null;
			console.log(
				`[PERF:RENDERER] Finalize Session & Switch to Editor: COMPLETED in ${(performance.now() - start).toFixed(2)}ms`,
			);
		},
		[hideEditorOverlayCursorByDefault, captureSourceKind, webcamTimeOffsetMs, setFinalizing],
	);

	return {
		recordingWebcamBlur,
		openLoadingEditor,
		notifyRecordingFinalizationFailure,
		logNativeCaptureDiagnostics,
		buildNativeCaptureFailureMessage,
		finalizeRecordingSession,
	};
}
