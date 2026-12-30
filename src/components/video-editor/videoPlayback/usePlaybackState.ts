import { useCallback, useState } from "react";
import type { PlaybackProps } from "./playbackProps";
import { createPortraitPan, type PortraitPanMask } from "./portraitPan";
import { usePreviewCaptionState } from "./usePreviewCaptionState";
import { usePreviewMediaState } from "./usePreviewMediaState";
import { usePreviewMotionState } from "./usePreviewMotionState";
import { usePreviewRedactionState } from "./usePreviewRedactionState";
import { usePreviewSceneState } from "./usePreviewSceneState";
import { usePreviewWebcamState } from "./usePreviewWebcamState";
export function usePlaybackState(input: PlaybackProps) {
	const media = usePreviewMediaState(input);
	const scene = usePreviewSceneState();
	const webcam = usePreviewWebcamState(input);
	const caption = usePreviewCaptionState();
	const motion = usePreviewMotionState(input);
	const redaction = usePreviewRedactionState(input, scene.appRef);
	const [pan] = useState(createPortraitPan);
	const {
		cursorTelemetryRef,
		zoomSmoothnessRef,
		zoomInDurationMsRef,
		zoomOutDurationMsRef,
		cameraSpringStiffnessMultiplierRef,
		cameraSpringDampingMultiplierRef,
		cameraSpringMassMultiplierRef,
	} = motion;
	const { clipRegionsRef, timelineTimeRef, requestPausedFrameRefresh } = media;
	const { zoomRegionsRef } = scene;
	// Layout also runs on paused resizes, when there is no new ticker sample.
	const applyPortraitPan = useCallback(
		(mask: PortraitPanMask, sprite: { x: number }) => {
			if (!mask.portraitSource) return;
			let pending = false;
			const sample = pan(
				mask,
				sprite,
				{
					cursorTelemetry: cursorTelemetryRef.current,
					clipRegions: clipRegionsRef.current,
					zoomRegions: zoomRegionsRef.current,
					zoomSmoothness: zoomSmoothnessRef.current,
					zoomInDurationMs: zoomInDurationMsRef.current,
					zoomOutDurationMs: zoomOutDurationMsRef.current,
					cameraSpringStiffnessMultiplier: cameraSpringStiffnessMultiplierRef.current,
					cameraSpringDampingMultiplier: cameraSpringDampingMultiplierRef.current,
					cameraSpringMassMultiplier: cameraSpringMassMultiplierRef.current,
				},
				timelineTimeRef.current * 1000,
				() => {
					pending = true;
					requestPausedFrameRefresh();
				},
			);
			return pending ? null : sample;
		},
		[
			pan,
			requestPausedFrameRefresh,
			cursorTelemetryRef,
			clipRegionsRef,
			zoomRegionsRef,
			zoomSmoothnessRef,
			timelineTimeRef,
			zoomInDurationMsRef,
			zoomOutDurationMsRef,
			cameraSpringStiffnessMultiplierRef,
			cameraSpringDampingMultiplierRef,
			cameraSpringMassMultiplierRef,
		],
	);
	return { applyPortraitPan, ...media, ...scene, ...webcam, ...caption, ...motion, ...redaction };
}
