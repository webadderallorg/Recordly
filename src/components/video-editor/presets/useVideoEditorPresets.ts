import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import { saveEditorBlurPreference } from "@/components/webcam/webcamBlurPreference";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import {
	type EditorPresetSnapshot,
	getDefaultEditorPresetSnapshot,
	loadEditorPresets,
} from "../editorPreferences";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import type { CaptureSourceKind } from "../types";
import { useEditorPresets } from "./useEditorPresets";

type Input = {
	t: Parameters<typeof useEditorPresets>[0]["t"];
	appearance: ReturnType<typeof useAppearanceState>;
	timeline: ReturnType<typeof useTimelineState>;
	aspectRatio: AspectRatio;
	setAspectRatio: Dispatch<SetStateAction<AspectRatio>>;
	captureSourceKind: CaptureSourceKind | null;
};

export function useVideoEditorPresets({
	t,
	appearance,
	timeline,
	aspectRatio,
	setAspectRatio,
	captureSourceKind,
}: Input) {
	const [editorPresets, setEditorPresets] = useState(() => loadEditorPresets());
	const { defaultWallpaper } = appearance;
	const defaultSnapshot = useMemo(
		() => getDefaultEditorPresetSnapshot(captureSourceKind, defaultWallpaper),
		[captureSourceKind, defaultWallpaper],
	);

	const currentSnapshot = useMemo<EditorPresetSnapshot>(
		() => ({
			wallpaper: appearance.wallpaper,
			shadowIntensity: appearance.shadowIntensity,
			backgroundBlur: appearance.backgroundBlur,
			zoomMotionBlur: appearance.zoomMotionBlur,
			zoomMotionBlurTuning: { ...appearance.zoomMotionBlurTuning },
			connectZooms: appearance.connectZooms,
			zoomInDurationMs: appearance.zoomInDurationMs,
			zoomInOverlapMs: appearance.zoomInOverlapMs,
			zoomOutDurationMs: appearance.zoomOutDurationMs,
			connectedZoomGapMs: appearance.connectedZoomGapMs,
			connectedZoomDurationMs: appearance.connectedZoomDurationMs,
			zoomInEasing: appearance.zoomInEasing,
			zoomOutEasing: appearance.zoomOutEasing,
			connectedZoomEasing: appearance.connectedZoomEasing,
			showCursor: appearance.showCursor,
			loopCursor: appearance.loopCursor,
			alwaysUsePointerCursor: appearance.alwaysUsePointerCursor,
			cursorStyle: appearance.cursorStyle,
			cursorSize: appearance.cursorSize,
			cursorSmoothing: appearance.cursorSmoothing,
			cursorSpringStiffnessMultiplier: appearance.cursorSpringStiffnessMultiplier,
			cursorSpringDampingMultiplier: appearance.cursorSpringDampingMultiplier,
			cursorSpringMassMultiplier: appearance.cursorSpringMassMultiplier,
			cameraSpringStiffnessMultiplier: appearance.cameraSpringStiffnessMultiplier,
			cameraSpringDampingMultiplier: appearance.cameraSpringDampingMultiplier,
			cameraSpringMassMultiplier: appearance.cameraSpringMassMultiplier,
			cursorMotionBlur: appearance.cursorMotionBlur,
			cursorClickEffect: appearance.cursorClickEffect,
			cursorClickEffectColor: appearance.cursorClickEffectColor,
			cursorPerButtonClickEffects: appearance.cursorPerButtonClickEffects,
			cursorClickEffectScale: appearance.cursorClickEffectScale,
			cursorClickEffectOpacity: appearance.cursorClickEffectOpacity,
			cursorClickEffectDurationMs: appearance.cursorClickEffectDurationMs,
			cursorClickBounce: appearance.cursorClickBounce,
			cursorClickBounceDuration: appearance.cursorClickBounceDuration,
			cursorSway: appearance.cursorSway,
			cursorZoomScaling: appearance.cursorZoomScaling,
			cursorIdleHide: appearance.cursorIdleHide,
			borderRadius: appearance.borderRadius,
			borderRadiusUnit: "percent",
			padding: { ...appearance.padding },
			cropRegion: { ...appearance.cropRegion },
			webcam: (({
				sourcePath: _sourcePath,
				hideAfterMs: _hideAfterMs,
				visibleRanges: _visibleRanges,
				loop: _loop,
				...settings
			}) => settings)(appearance.webcam),
			aspectRatio,
			autoCaptionSettings: { ...timeline.autoCaptionSettings },
		}),
		[appearance, timeline.autoCaptionSettings, aspectRatio],
	);

	const applySnapshot = useCallback(
		(snapshot: EditorPresetSnapshot, options?: { useDefaultWallpaper: boolean }) => {
			if (options?.useDefaultWallpaper) appearance.resetWallpaper();
			else appearance.setWallpaper(snapshot.wallpaper);
			appearance.setShadowIntensity(snapshot.shadowIntensity);
			appearance.setBackgroundBlur(snapshot.backgroundBlur);
			appearance.setZoomMotionBlur(snapshot.zoomMotionBlur);
			appearance.setZoomMotionBlurTuning({ ...snapshot.zoomMotionBlurTuning });
			appearance.setConnectZooms(snapshot.connectZooms);
			appearance.setZoomInDurationMs(snapshot.zoomInDurationMs);
			appearance.setZoomInOverlapMs(snapshot.zoomInOverlapMs);
			appearance.setZoomOutDurationMs(snapshot.zoomOutDurationMs);
			appearance.setConnectedZoomGapMs(snapshot.connectedZoomGapMs);
			appearance.setConnectedZoomDurationMs(snapshot.connectedZoomDurationMs);
			appearance.setZoomInEasing(snapshot.zoomInEasing);
			appearance.setZoomOutEasing(snapshot.zoomOutEasing);
			appearance.setConnectedZoomEasing(snapshot.connectedZoomEasing);
			appearance.setShowCursor(snapshot.showCursor);
			appearance.setLoopCursor(snapshot.loopCursor);
			appearance.setAlwaysUsePointerCursor(snapshot.alwaysUsePointerCursor);
			appearance.setCursorStyle(snapshot.cursorStyle);
			appearance.setCursorSize(snapshot.cursorSize);
			appearance.setCursorSmoothing(snapshot.cursorSmoothing);
			appearance.setCursorSpringStiffnessMultiplier(snapshot.cursorSpringStiffnessMultiplier);
			appearance.setCursorSpringDampingMultiplier(snapshot.cursorSpringDampingMultiplier);
			appearance.setCursorSpringMassMultiplier(snapshot.cursorSpringMassMultiplier);
			appearance.setCameraSpringStiffnessMultiplier(snapshot.cameraSpringStiffnessMultiplier);
			appearance.setCameraSpringDampingMultiplier(snapshot.cameraSpringDampingMultiplier);
			appearance.setCameraSpringMassMultiplier(snapshot.cameraSpringMassMultiplier);
			appearance.setCursorMotionBlur(snapshot.cursorMotionBlur);
			appearance.setCursorClickEffect(snapshot.cursorClickEffect);
			appearance.setCursorClickEffectColor(snapshot.cursorClickEffectColor);
			appearance.setCursorPerButtonClickEffects(snapshot.cursorPerButtonClickEffects);
			appearance.setCursorClickEffectScale(snapshot.cursorClickEffectScale);
			appearance.setCursorClickEffectOpacity(snapshot.cursorClickEffectOpacity);
			appearance.setCursorClickEffectDurationMs(snapshot.cursorClickEffectDurationMs);
			appearance.setCursorClickBounce(snapshot.cursorClickBounce);
			appearance.setCursorClickBounceDuration(snapshot.cursorClickBounceDuration);
			appearance.setCursorSway(snapshot.cursorSway);
			appearance.setCursorZoomScaling(snapshot.cursorZoomScaling);
			appearance.setCursorIdleHide(snapshot.cursorIdleHide);
			appearance.setBorderRadius(snapshot.borderRadius);
			appearance.setPadding({ ...snapshot.padding });
			appearance.setCropRegion({ ...snapshot.cropRegion });
			const webcam = snapshot.webcam;
			if (webcam) {
				const blur = webcam.backgroundBlur;
				const previous = appearance.webcam.backgroundBlur;
				if (
					blur &&
					(blur.enabled !== previous?.enabled || blur.amount !== previous?.amount)
				) {
					void saveEditorBlurPreference(blur);
				}
				appearance.setWebcam((current) => ({
					...webcam,
					backgroundBlur: blur ?? current.backgroundBlur,
					sourcePath: current.sourcePath,
					hideAfterMs: current.hideAfterMs,
					visibleRanges: current.visibleRanges,
					loop: current.loop,
				}));
			}
			setAspectRatio(snapshot.aspectRatio);
			timeline.setAutoCaptionSettings({ ...snapshot.autoCaptionSettings });
		},
		[appearance, timeline, setAspectRatio],
	);

	const actions = useEditorPresets({
		t,
		currentSnapshot,
		defaultSnapshot,
		applySnapshot,
		editorPresets,
		setEditorPresets,
	});
	return {
		editorPresets,
		...actions,
	};
}
