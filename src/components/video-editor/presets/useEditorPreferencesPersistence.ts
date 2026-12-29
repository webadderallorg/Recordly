import { type MutableRefObject, useEffect, useLayoutEffect, useRef } from "react";
import { invalidateEditorBlurRetry } from "@/components/webcam/webcamBlurPreference";
import { desktopWallpaperPreference } from "@/lib/desktopWallpaper";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import {
	type EditorPreferences,
	type EditorPreferencesPatch,
	saveEditorPreferences,
} from "../editorPreferences";
import { isWindowsWindowRecording } from "../projectPersistenceUtils";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { CaptureSourceKind } from "../types";

type Input = {
	enabled: boolean;
	restoringPreferencesRef: MutableRefObject<boolean>;
	appearance: ReturnType<typeof useAppearanceState>;
	aspectRatio: AspectRatio;
	whisperExecutablePath: string | null;
	whisperModelPath: string | null;
	/** Which per-kind padding preference padding edits update; null leaves both unchanged. */
	captureSourceKind: CaptureSourceKind | null;
};

export function useEditorPreferencesPersistence({
	enabled,
	restoringPreferencesRef,
	appearance,
	aspectRatio,
	whisperExecutablePath,
	whisperModelPath,
	captureSourceKind,
}: Input) {
	const previousRef = useRef<
		(Partial<EditorPreferences> & { padding?: EditorPreferences["screenPadding"] }) | null
	>(null);
	// SliderControl flushes its last drag on passive unmount. A replacement
	// must invalidate that value before cleanup, without moving storage writes into layout.
	useLayoutEffect(() => {
		const previous = previousRef.current;
		if (
			restoringPreferencesRef.current ||
			!previous ||
			previous.webcam?.sourcePath !== appearance.webcam.sourcePath
		)
			invalidateEditorBlurRetry();
	}, [appearance.webcam, restoringPreferencesRef]);

	useEffect(() => {
		const current = {
			autoApplyFreshRecordingAutoZooms: appearance.autoApplyFreshRecordingAutoZooms,
			wallpaper: desktopWallpaperPreference(appearance.wallpaper),
			shadowIntensity: appearance.shadowIntensity,
			backgroundBlur: appearance.backgroundBlur,
			zoomMotionBlur: appearance.zoomMotionBlur,
			zoomMotionBlurTuning: appearance.zoomMotionBlurTuning,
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
			padding: appearance.padding,
			webcam: appearance.webcam,
			aspectRatio,
			whisperExecutablePath,
			whisperModelPath,
		};
		const previous = previousRef.current;
		previousRef.current = current;
		const restoring = restoringPreferencesRef.current;
		restoringPreferencesRef.current = false;
		if (!enabled || !previous || restoring) return;

		// Save only changed controls. Another editor or a restored project can have
		// different values for the rest of the controls, including webcam shadow.
		const changes: EditorPreferencesPatch = {};
		for (const key of Object.keys(current) as (keyof typeof current)[]) {
			if (key === "webcam") {
				const webcam = Object.fromEntries(
					Object.entries(current.webcam).filter(
						([field, value]) =>
							JSON.stringify(value) !==
							JSON.stringify(
								previous.webcam?.[field as keyof EditorPreferences["webcam"]],
							),
					),
				);
				if (Object.keys(webcam).length) changes.webcam = webcam;
			} else if (key === "padding") {
				if (
					captureSourceKind &&
					JSON.stringify(current.padding) !== JSON.stringify(previous.padding)
				) {
					changes[captureSourceKind === "window" ? "windowPadding" : "screenPadding"] =
						current.padding;
				}
			} else if (key === "borderRadius") {
				if (current.borderRadius !== previous.borderRadius) {
					changes[
						isWindowsWindowRecording(captureSourceKind) ? "windowBorderRadius" : key
					] = current.borderRadius;
				}
			} else if (JSON.stringify(current[key]) !== JSON.stringify(previous[key])) {
				Object.assign(changes, { [key]: current[key] });
			}
		}
		if (Object.keys(changes).length) saveEditorPreferences(changes);
	}, [
		enabled,
		restoringPreferencesRef,
		appearance.wallpaper,
		appearance.shadowIntensity,
		appearance.backgroundBlur,
		appearance.zoomMotionBlur,
		appearance.zoomMotionBlurTuning,
		appearance.connectZooms,
		appearance.autoApplyFreshRecordingAutoZooms,
		appearance.zoomInDurationMs,
		appearance.zoomInOverlapMs,
		appearance.zoomOutDurationMs,
		appearance.connectedZoomGapMs,
		appearance.connectedZoomDurationMs,
		appearance.zoomInEasing,
		appearance.zoomOutEasing,
		appearance.connectedZoomEasing,
		appearance.showCursor,
		appearance.loopCursor,
		appearance.alwaysUsePointerCursor,
		appearance.cursorStyle,
		appearance.cursorSize,
		appearance.cursorSmoothing,
		appearance.cursorSpringStiffnessMultiplier,
		appearance.cursorSpringDampingMultiplier,
		appearance.cursorSpringMassMultiplier,
		appearance.cameraSpringStiffnessMultiplier,
		appearance.cameraSpringDampingMultiplier,
		appearance.cameraSpringMassMultiplier,
		appearance.cursorMotionBlur,
		appearance.cursorClickEffect,
		appearance.cursorClickEffectColor,
		appearance.cursorPerButtonClickEffects,
		appearance.cursorClickEffectScale,
		appearance.cursorClickEffectOpacity,
		appearance.cursorClickEffectDurationMs,
		appearance.cursorClickBounce,
		appearance.cursorClickBounceDuration,
		appearance.cursorSway,
		appearance.cursorZoomScaling,
		appearance.cursorIdleHide,
		appearance.borderRadius,
		appearance.padding,
		appearance.webcam,
		aspectRatio,
		whisperExecutablePath,
		whisperModelPath,
		captureSourceKind,
	]);
}
