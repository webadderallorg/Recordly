import { useEffect } from "react";
import { DEFAULT_CURSOR_CONFIG } from "./cursorRenderer";
import type { PlaybackProps } from "./playbackProps";
import type { usePlaybackState } from "./usePlaybackState";
export type usePlaybackCursorSettingsInput = Pick<
	ReturnType<typeof usePlaybackState> & PlaybackProps,
	| "cursorOverlayRef"
	| "cursorReady"
	| "cursorSize"
	| "cursorSmoothing"
	| "cursorSpringStiffnessMultiplier"
	| "cursorSpringDampingMultiplier"
	| "cursorSpringMassMultiplier"
	| "cursorMotionBlur"
	| "cursorClickEffect"
	| "cursorClickEffectColor"
	| "cursorPerButtonClickEffects"
	| "cursorClickEffectScale"
	| "cursorClickEffectOpacity"
	| "cursorClickEffectDurationMs"
	| "cursorClickBounce"
	| "cursorClickBounceDuration"
	| "cursorSway"
	| "cursorZoomScaling"
	| "cursorIdleHide"
	| "cursorStyle"
	| "requestPreviewRender"
	| "requestPausedFrameRefresh"
>;
export function usePlaybackCursorSettings(input: usePlaybackCursorSettingsInput) {
	const {
		cursorOverlayRef,
		cursorReady,
		cursorSize,
		cursorSmoothing,
		cursorSpringStiffnessMultiplier,
		cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier,
		cursorMotionBlur,
		cursorClickEffect,
		cursorClickEffectColor,
		cursorPerButtonClickEffects,
		cursorClickEffectScale,
		cursorClickEffectOpacity,
		cursorClickEffectDurationMs,
		cursorClickBounce,
		cursorClickBounceDuration,
		cursorSway,
		cursorZoomScaling,
		cursorIdleHide,
		cursorStyle,
		requestPreviewRender,
		requestPausedFrameRefresh,
	} = input;

	useEffect(() => {
		const overlay = cursorOverlayRef.current;
		if (!cursorReady || !overlay) return;
		overlay.setZoomScaling(cursorZoomScaling);
		// Cursor-only edits must preserve the paused camera spring position.
		requestPreviewRender();
	}, [cursorReady, cursorOverlayRef, cursorZoomScaling, requestPreviewRender]);

	useEffect(() => {
		const overlay = cursorOverlayRef.current;
		if (!cursorReady || !overlay) {
			return;
		}

		overlay.setDotRadius(DEFAULT_CURSOR_CONFIG.dotRadius * cursorSize);
		overlay.setSmoothingFactor(cursorSmoothing);
		overlay.setSpringTuning({
			stiffnessMultiplier: cursorSpringStiffnessMultiplier,
			dampingMultiplier: cursorSpringDampingMultiplier,
			massMultiplier: cursorSpringMassMultiplier,
		});
		overlay.setMotionBlur(cursorMotionBlur);
		overlay.setClickEffect(cursorClickEffect);
		overlay.setClickEffectColor(cursorClickEffectColor);
		overlay.setPerButtonClickEffects(cursorPerButtonClickEffects);
		overlay.setClickEffectScale(cursorClickEffectScale);
		overlay.setClickEffectOpacity(cursorClickEffectOpacity);
		overlay.setClickEffectDurationMs(cursorClickEffectDurationMs);
		overlay.setClickBounce(cursorClickBounce);
		overlay.setClickBounceDuration(cursorClickBounceDuration);
		overlay.setSway(cursorSway);
		overlay.setIdleHideSettings({
			enabled: cursorIdleHide.enabled,
			idleThresholdMs: cursorIdleHide.idleThresholdMs,
			fadeDelayMs: cursorIdleHide.fadeDelayMs,
			fadeDurationMs: cursorIdleHide.fadeDurationMs,
			movementTolerancePx: cursorIdleHide.movementTolerancePx,
		});
		requestPausedFrameRefresh();
	}, [
		cursorReady,
		requestPausedFrameRefresh,
		cursorOverlayRef,
		cursorSize,
		cursorSmoothing,
		cursorSpringStiffnessMultiplier,
		cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier,
		cursorMotionBlur,
		cursorClickEffect,
		cursorClickEffectColor,
		cursorPerButtonClickEffects,
		cursorClickEffectScale,
		cursorClickEffectOpacity,
		cursorClickEffectDurationMs,
		cursorClickBounce,
		cursorClickBounceDuration,
		cursorSway,
		cursorIdleHide.enabled,
		cursorIdleHide.idleThresholdMs,
		cursorIdleHide.fadeDelayMs,
		cursorIdleHide.fadeDurationMs,
		cursorIdleHide.movementTolerancePx,
	]);

	useEffect(() => {
		const overlay = cursorOverlayRef.current;
		if (!cursorReady || !overlay) return;
		overlay.setStyle(cursorStyle);
		overlay.reset();
		requestPausedFrameRefresh();
	}, [cursorReady, requestPausedFrameRefresh, cursorStyle, cursorOverlayRef]);
	return {};
}
