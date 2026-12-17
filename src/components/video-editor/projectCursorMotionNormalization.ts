import { CURSOR_MOTION_PRESETS, resolveCursorMotionPresetId } from "./cursorMotionPresets";
import type { ProjectEditorState } from "./projectPersistenceTypes";
import { clamp, DEFAULT_MOTION_PRESET, isFiniteNumber } from "./projectPersistenceUtils";
import {
	DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	DEFAULT_CURSOR_CLICK_EFFECT_DURATION_MS,
	DEFAULT_CURSOR_CLICK_EFFECT_OPACITY,
	DEFAULT_CURSOR_CLICK_EFFECT_SCALE,
	DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
	DEFAULT_CURSOR_STYLE,
	normalizeCursorClickEffectColor,
	normalizeCursorPerButtonClickEffects,
} from "./types";

export function normalizeProjectCursorMotion(
	editor: Partial<ProjectEditorState>,
	normalizedZoomInDurationMs: number,
	normalizedZoomOutDurationMs: number,
) {
	const normalizedCursorStyle =
		typeof editor.cursorStyle === "string" && editor.cursorStyle.trim().length > 0
			? editor.cursorStyle === "mono"
				? "tahoe-inverted"
				: editor.cursorStyle
			: DEFAULT_CURSOR_STYLE;

	const normalizedMotionValues = {
		zoomInDurationMs: normalizedZoomInDurationMs,
		zoomOutDurationMs: normalizedZoomOutDurationMs,
		cursorSize: isFiniteNumber(editor.cursorSize)
			? clamp(editor.cursorSize, 0.5, 10)
			: DEFAULT_MOTION_PRESET.cursorSize,
		cursorSmoothing: isFiniteNumber(editor.cursorSmoothing)
			? clamp(editor.cursorSmoothing, 0, 2)
			: DEFAULT_MOTION_PRESET.cursorSmoothing,
		cursorSpringStiffnessMultiplier: isFiniteNumber(editor.cursorSpringStiffnessMultiplier)
			? clamp(editor.cursorSpringStiffnessMultiplier, 0.25, 3)
			: DEFAULT_MOTION_PRESET.cursorSpringStiffnessMultiplier,
		cursorSpringDampingMultiplier: isFiniteNumber(editor.cursorSpringDampingMultiplier)
			? clamp(editor.cursorSpringDampingMultiplier, 0.25, 3)
			: DEFAULT_MOTION_PRESET.cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier: isFiniteNumber(editor.cursorSpringMassMultiplier)
			? clamp(editor.cursorSpringMassMultiplier, 0.25, 3)
			: DEFAULT_MOTION_PRESET.cursorSpringMassMultiplier,
		cursorClickBounce: isFiniteNumber((editor as Partial<ProjectEditorState>).cursorClickBounce)
			? clamp((editor as Partial<ProjectEditorState>).cursorClickBounce as number, 0, 5)
			: DEFAULT_MOTION_PRESET.cursorClickBounce,
		cursorClickBounceDuration: isFiniteNumber(
			(editor as Partial<ProjectEditorState>).cursorClickBounceDuration,
		)
			? clamp(
					(editor as Partial<ProjectEditorState>).cursorClickBounceDuration as number,
					60,
					500,
				)
			: DEFAULT_MOTION_PRESET.cursorClickBounceDuration,
	};

	const normalizedCursorClickEffectScale = isFiniteNumber(
		(editor as Partial<ProjectEditorState>).cursorClickEffectScale,
	)
		? clamp((editor as Partial<ProjectEditorState>).cursorClickEffectScale as number, 0.5, 2)
		: DEFAULT_CURSOR_CLICK_EFFECT_SCALE;

	const normalizedCursorClickEffectOpacity = isFiniteNumber(
		(editor as Partial<ProjectEditorState>).cursorClickEffectOpacity,
	)
		? clamp((editor as Partial<ProjectEditorState>).cursorClickEffectOpacity as number, 0, 1)
		: DEFAULT_CURSOR_CLICK_EFFECT_OPACITY;

	const normalizedCursorClickEffectDurationMs = isFiniteNumber(
		(editor as Partial<ProjectEditorState>).cursorClickEffectDurationMs,
	)
		? clamp(
				(editor as Partial<ProjectEditorState>).cursorClickEffectDurationMs as number,
				120,
				1200,
			)
		: DEFAULT_CURSOR_CLICK_EFFECT_DURATION_MS;

	const normalizedCursorClickEffectColor = normalizeCursorClickEffectColor(
		(editor as Partial<ProjectEditorState>).cursorClickEffectColor,
		DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	);
	const normalizedCursorPerButtonClickEffects = normalizeCursorPerButtonClickEffects(
		(editor as Partial<ProjectEditorState>).cursorPerButtonClickEffects,
		DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
	);

	// A recorded path may already be eased. Preserve an explicit zero across
	// reloads without letting either independent switch change the zoom preset.
	const bounceOff = editor.cursorClickBounce === 0;
	const smoothingOff = editor.cursorSmoothing === 0;
	const preset =
		CURSOR_MOTION_PRESETS[
			resolveCursorMotionPresetId({
				...normalizedMotionValues,
				...(bounceOff && { cursorClickBounce: DEFAULT_MOTION_PRESET.cursorClickBounce }),
				...(smoothingOff && { cursorSmoothing: DEFAULT_MOTION_PRESET.cursorSmoothing }),
			})
		];
	const normalizedMotionPreset = {
		...preset,
		...(bounceOff && { cursorClickBounce: 0 }),
		...(smoothingOff && { cursorSmoothing: 0 }),
	};
	return {
		normalizedCursorStyle,
		normalizedCursorClickEffectScale,
		normalizedCursorClickEffectOpacity,
		normalizedCursorClickEffectDurationMs,
		normalizedCursorClickEffectColor,
		normalizedCursorPerButtonClickEffects,
		normalizedMotionPreset,
	};
}
