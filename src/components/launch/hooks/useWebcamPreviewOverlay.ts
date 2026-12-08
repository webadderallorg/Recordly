import {
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { getErrorMessage } from "@/hooks/recordingError";
import { acquireWebcamCapture, type WebcamCapture } from "../../../hooks/webcamCapture";
import {
	loadEditorPreferences,
	saveEditorPreferences,
} from "../../video-editor/editorPreferences";
import { canShowFloatingWebcamPreview } from "../floatingWebcamPreview";
import { useWebcamPreviewGeometry } from "./useWebcamPreviewGeometry";
import { useWebcamPreviewPointer } from "./useWebcamPreviewPointer";

export function useWebcamPreviewOverlay({
	webcamEnabled,
	webcamDeviceId,
	webcamRecordingError,
	showWebcamControls,
	webcamPopoverOpen,
	hudOverlayMousePassthroughSupported,
}: {
	webcamEnabled: boolean;
	webcamDeviceId?: string;
	webcamRecordingError?: string | null;
	showWebcamControls: boolean;
	webcamPopoverOpen: boolean;
	hudOverlayMousePassthroughSupported: boolean | null;
	hudBarRef: RefObject<HTMLDivElement | null>;
}) {
	const [editorMode, setEditorMode] = useState(true);
	useEffect(() => {
		let active = true;
		let receivedEvent = false;
		const unsubscribe = window.electronAPI.onEditorModeChanged((inEditor) => {
			receivedEvent = true;
			if (active) setEditorMode(inEditor);
		});
		void window.electronAPI
			.getEditorMode()
			.then((inEditor) => {
				if (active && !receivedEvent) setEditorMode(inEditor);
			})
			.catch(() => {
				/* Keep the camera off if editor mode is unknown. */
			});
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);
	const [webcamPreviewSettings, setWebcamPreviewSettings] = useState(
		() => loadEditorPreferences().webcam,
	);
	const webcamPreviewRoundness = webcamPreviewSettings.roundness;
	const webcamPreviewShape = webcamPreviewSettings.shape;
	const updateWebcamPreviewSettings = useCallback(
		(patch: Partial<typeof webcamPreviewSettings>) => {
			saveEditorPreferences({ webcam: patch });
			setWebcamPreviewSettings(loadEditorPreferences().webcam);
		},
		[],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Refresh saved camera settings when editor mode or webcam availability changes.
	useEffect(() => {
		setWebcamPreviewSettings(loadEditorPreferences().webcam);
	}, [editorMode, webcamEnabled]);
	const [showFloatingWebcamPreview, setShowFloatingWebcamPreviewState] = useState(true);
	const showFloatingWebcamPreviewRef = useRef(true);
	const floatingPreviewEditedRef = useRef(false);
	// Stays false until the saved choice is read, so a preview saved as hidden never flashes.
	const [floatingPreviewChoiceLoaded, setFloatingPreviewChoiceLoaded] = useState(false);
	// Restore the saved show/hide choice so it survives app restarts.
	useEffect(() => {
		if (typeof window.electronAPI?.getRecordingPreferences !== "function") {
			setFloatingPreviewChoiceLoaded(true);
			return;
		}
		void window.electronAPI.getRecordingPreferences().then(
			(result) => {
				setFloatingPreviewChoiceLoaded(true);
				if (floatingPreviewEditedRef.current || !result.success) return;
				if (typeof result.floatingWebcamPreviewVisible !== "boolean") return;
				showFloatingWebcamPreviewRef.current = result.floatingWebcamPreviewVisible;
				setShowFloatingWebcamPreviewState(result.floatingWebcamPreviewVisible);
			},
			() => {
				// Keep the default (shown) if saved preferences can't be read.
				setFloatingPreviewChoiceLoaded(true);
			},
		);
	}, []);
	/**
	 * Shows or hides the floating webcam preview and saves the choice.
	 * A toggle made before the saved choice loads wins over the saved value.
	 */
	const setShowFloatingWebcamPreview = useCallback((value: SetStateAction<boolean>) => {
		floatingPreviewEditedRef.current = true;
		setFloatingPreviewChoiceLoaded(true);
		const current = showFloatingWebcamPreviewRef.current;
		const next = typeof value === "function" ? value(current) : value;
		if (next === current) return;
		showFloatingWebcamPreviewRef.current = next;
		setShowFloatingWebcamPreviewState(next);
		void window.electronAPI?.setRecordingPreferences?.({ floatingWebcamPreviewVisible: next });
	}, []);
	const webcamPreviewRef = useRef<HTMLVideoElement | null>(null);
	const recordingWebcamPreviewRef = useRef<HTMLVideoElement | null>(null);
	const previewStreamRef = useRef<MediaStream | null>(null);
	const [previewFailure, setPreviewFailure] = useState<{
		deviceId: string | undefined;
		message: string;
	} | null>(null);
	const showRecordingWebcamPreview =
		webcamEnabled &&
		floatingPreviewChoiceLoaded &&
		canShowFloatingWebcamPreview(
			showFloatingWebcamPreview,
			hudOverlayMousePassthroughSupported,
		);
	const shouldStreamWebcamPreview =
		!editorMode &&
		webcamEnabled &&
		!webcamRecordingError &&
		(showRecordingWebcamPreview || (showWebcamControls && webcamPopoverOpen));
	const geometry = useWebcamPreviewGeometry({ showRecordingWebcamPreview });
	const pointer = useWebcamPreviewPointer({
		webcamEnabled,
		showRecordingWebcamPreview,
		geometry,
	});

	const attachPreviewStreamToNode = useCallback((videoElement: HTMLVideoElement | null) => {
		const previewStream = previewStreamRef.current;
		if (!videoElement || !previewStream || videoElement.srcObject === previewStream) {
			return;
		}

		videoElement.srcObject = previewStream;
		const playPromise = videoElement.play();
		if (playPromise) {
			playPromise.catch(() => {
				// Ignore autoplay interruptions while the preview element mounts.
			});
		}
	}, []);

	const setWebcamPreviewNode = useCallback(
		(node: HTMLVideoElement | null) => {
			webcamPreviewRef.current = node;
			attachPreviewStreamToNode(node);
		},
		[attachPreviewStreamToNode],
	);

	const setRecordingWebcamPreviewNode = useCallback(
		(node: HTMLVideoElement | null) => {
			recordingWebcamPreviewRef.current = node;
			attachPreviewStreamToNode(node);
		},
		[attachPreviewStreamToNode],
	);

	useEffect(() => {
		let mounted = true;
		let capture: WebcamCapture | undefined;
		setPreviewFailure(null);

		const startPreview = async () => {
			if (!shouldStreamWebcamPreview) {
				return;
			}

			try {
				capture = await acquireWebcamCapture(webcamDeviceId, "preview");

				if (!mounted) {
					capture.release();
					return;
				}

				previewStreamRef.current = capture.stream;
				attachPreviewStreamToNode(webcamPreviewRef.current);
				attachPreviewStreamToNode(recordingWebcamPreviewRef.current);
			} catch (error) {
				if (!mounted) return;
				console.warn("Failed to start live webcam preview:", error);
				setPreviewFailure({ deviceId: webcamDeviceId, message: getErrorMessage(error) });
			}
		};

		void startPreview();

		return () => {
			mounted = false;
			const previewNode = webcamPreviewRef.current;
			const recordingPreviewNode = recordingWebcamPreviewRef.current;
			const previewStream = previewStreamRef.current;

			[previewNode, recordingPreviewNode]
				.filter((node): node is HTMLVideoElement => Boolean(node))
				.forEach((videoElement) => {
					videoElement.pause();
					videoElement.srcObject = null;
				});
			capture?.release();
			if (previewStreamRef.current === previewStream) {
				previewStreamRef.current = null;
			}
		};
	}, [attachPreviewStreamToNode, shouldStreamWebcamPreview, webcamDeviceId]);

	return {
		editorMode,
		webcamPreviewError:
			webcamRecordingError ??
			(shouldStreamWebcamPreview && previewFailure?.deviceId === webcamDeviceId
				? (previewFailure?.message ?? null)
				: null),
		webcamPreviewRoundness,
		webcamPreviewShape,
		updateWebcamPreviewSettings,
		showFloatingWebcamPreview,
		setShowFloatingWebcamPreview,
		webcamPreviewOffset: geometry.webcamPreviewOffset,
		recordingWebcamPreviewContainerRef: geometry.recordingWebcamPreviewContainerRef,
		...pointer,
		setWebcamPreviewNode,
		setRecordingWebcamPreviewNode,
		showRecordingWebcamPreview,
	};
}
