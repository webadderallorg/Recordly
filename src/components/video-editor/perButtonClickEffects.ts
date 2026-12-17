import {
	CURSOR_CLICK_EFFECT_BUTTONS,
	type CursorClickEffectButton,
	type CursorClickEffectOverride,
	type CursorPerButtonClickEffects,
} from "./types";

/** Every button the settings can edit. Left edits the shared click effect. */
export type ClickEffectEditableButton = "left" | CursorClickEffectButton;

/** What each button draws, as the settings panel shows it. */
export function getButtonClickEffects(
	shared: CursorClickEffectOverride,
	perButton: CursorPerButtonClickEffects,
): Record<ClickEffectEditableButton, CursorClickEffectOverride> {
	return {
		left: shared,
		right: perButton.buttons.right ?? shared,
		middle: perButton.buttons.middle ?? shared,
	};
}

/**
 * Turns per-button effects on or off. Buttons never edited start as copies of the
 * shared effect; edited buttons keep their settings, so turning it back on restores them.
 */
export function setPerButtonClickEffectsEnabled(
	perButton: CursorPerButtonClickEffects,
	enabled: boolean,
	shared: CursorClickEffectOverride,
): CursorPerButtonClickEffects {
	const buttons = { ...perButton.buttons };
	if (enabled) {
		for (const button of CURSOR_CLICK_EFFECT_BUTTONS) buttons[button] ??= shared;
	}
	return { enabled, buttons };
}

/** Applies a settings change to one right or middle button's own effect. */
export function editButtonClickEffect(
	perButton: CursorPerButtonClickEffects,
	button: CursorClickEffectButton,
	shared: CursorClickEffectOverride,
	change: Partial<CursorClickEffectOverride>,
): CursorPerButtonClickEffects {
	return {
		...perButton,
		buttons: {
			...perButton.buttons,
			[button]: { ...(perButton.buttons[button] ?? shared), ...change },
		},
	};
}

/**
 * Turning Advanced off pauses per-button effects, since their controls are only in Advanced.
 * Each button keeps its settings.
 */
export function pausePerButtonClickEffects(
	perButton: CursorPerButtonClickEffects,
): CursorPerButtonClickEffects {
	if (!perButton.enabled) return perButton;
	return { enabled: false, buttons: perButton.buttons, restoreWithAdvanced: true };
}

/** Turning Advanced back on resumes per-button effects that turning it off paused. */
export function resumePerButtonClickEffects(
	perButton: CursorPerButtonClickEffects,
): CursorPerButtonClickEffects {
	if (!perButton.restoreWithAdvanced) return perButton;
	return { enabled: true, buttons: perButton.buttons };
}
