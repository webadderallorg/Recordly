import type { MouseEventHandler } from "react";
import { getWebcamClipPath } from "../video-editor/webcamOverlay";
import type { useWebcamPreviewOverlay } from "./hooks/useWebcamPreviewOverlay";
import styles from "./LaunchWindow.module.css";
import { WebcamUnavailable } from "./WebcamUnavailable";

/** Renders the floating camera independently from the recording controls. */
export function FloatingWebcamPreviewView({
	preview,
	finishHudTransition,
	handleHudMouseEnter,
	handleHudMouseLeave,
	title,
}: {
	preview: ReturnType<typeof useWebcamPreviewOverlay>;
	finishHudTransition: () => void;
	handleHudMouseEnter: () => void;
	handleHudMouseLeave: MouseEventHandler<HTMLDivElement>;
	title: string;
}) {
	const {
		recordingWebcamPreviewContainerRef,
		webcamPreviewOffset,
		webcamPreviewRoundness,
		webcamPreviewShape,
		handleWebcamPreviewPointerDown,
		handleWebcamPreviewPointerOver,
		handleWebcamPreviewPointerLeave,
		handleWebcamPreviewPointerMove,
		handleWebcamPreviewPointerUp,
		setRecordingWebcamPreviewNode,
		webcamPreviewError,
	} = preview;

	return (
		<div
			ref={recordingWebcamPreviewContainerRef}
			onPointerDownCapture={finishHudTransition}
			data-floating-webcam-preview
			data-floating-webcam-shape={webcamPreviewShape}
			className={`${styles.recordingWebcamPreview} ${styles.electronNoDrag} pointer-events-auto`}
			data-hud-interactive
			title={title}
			style={{
				transform: `translate(${webcamPreviewOffset.x}px, ${webcamPreviewOffset.y}px)`,
			}}
			onMouseEnter={handleHudMouseEnter}
			onMouseLeave={handleHudMouseLeave}
			onPointerDown={handleWebcamPreviewPointerDown}
			onPointerOver={handleWebcamPreviewPointerOver}
			onPointerLeave={handleWebcamPreviewPointerLeave}
			onPointerMove={handleWebcamPreviewPointerMove}
			onPointerUp={handleWebcamPreviewPointerUp}
			onPointerCancel={handleWebcamPreviewPointerUp}
			onLostPointerCapture={handleWebcamPreviewPointerUp}
		>
			<div
				className="absolute inset-0"
				style={{ filter: "drop-shadow(0 3px 10px rgb(0 0 0 / 0.14))" }}
			>
				{webcamPreviewError ? (
					<WebcamUnavailable error={webcamPreviewError} floating />
				) : (
					<video
						ref={setRecordingWebcamPreviewNode}
						className={styles.recordingWebcamPreviewVideo}
						muted
						playsInline
						style={{
							transform: "scaleX(-1)",
							clipPath: getWebcamClipPath(
								webcamPreviewRoundness,
								230,
								230,
								webcamPreviewShape,
							),
						}}
					/>
				)}
			</div>
		</div>
	);
}
