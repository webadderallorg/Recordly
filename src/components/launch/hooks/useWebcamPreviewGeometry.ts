import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { clampHudOffsetToViewport } from "../hudViewportBounds";

export const DEFAULT_WEBCAM_PREVIEW_OFFSET = { x: 0, y: 0 };

/** Keeps the independent floating camera inside the viewport. */
export function useWebcamPreviewGeometry({
	showRecordingWebcamPreview,
}: {
	showRecordingWebcamPreview: boolean;
}) {
	const [webcamPreviewOffset, setWebcamPreviewOffset] = useState(DEFAULT_WEBCAM_PREVIEW_OFFSET);
	const webcamPreviewOffsetRef = useRef(DEFAULT_WEBCAM_PREVIEW_OFFSET);
	const recordingWebcamPreviewContainerRef = useRef<HTMLDivElement | null>(null);
	const getDockBounds = useCallback(() => {
		const rect = recordingWebcamPreviewContainerRef.current?.getBoundingClientRect();
		return rect ? new DOMRect(rect.left, rect.top, rect.width, rect.height) : null;
	}, []);
	const keepDockInsideViewport = useCallback(() => {
		const container = recordingWebcamPreviewContainerRef.current;
		const bounds = getDockBounds();
		if (!container || !bounds) return;
		const nextOffset = clampHudOffsetToViewport(webcamPreviewOffsetRef.current, bounds, {
			width: window.innerWidth,
			height: window.innerHeight,
		});
		if (
			nextOffset.x === webcamPreviewOffsetRef.current.x &&
			nextOffset.y === webcamPreviewOffsetRef.current.y
		)
			return;
		webcamPreviewOffsetRef.current = nextOffset;
		container.style.transform = `translate(${nextOffset.x}px, ${nextOffset.y}px)`;
		setWebcamPreviewOffset(nextOffset);
	}, [getDockBounds]);
	useLayoutEffect(() => {
		if (!showRecordingWebcamPreview) return;
		keepDockInsideViewport();
		const observer = new ResizeObserver(keepDockInsideViewport);
		if (recordingWebcamPreviewContainerRef.current)
			observer.observe(recordingWebcamPreviewContainerRef.current);
		window.addEventListener("resize", keepDockInsideViewport);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", keepDockInsideViewport);
		};
	}, [showRecordingWebcamPreview, keepDockInsideViewport]);

	return {
		webcamPreviewOffset,
		setWebcamPreviewOffset,
		webcamPreviewOffsetRef,
		recordingWebcamPreviewContainerRef,
		getDockBounds,
		keepDockInsideViewport,
	};
}
