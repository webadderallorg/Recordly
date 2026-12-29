import { describe, expect, it } from "vitest";
import {
	editButtonClickEffect,
	getButtonClickEffects,
	pausePerButtonClickEffects,
	resumePerButtonClickEffects,
	setPerButtonClickEffectsEnabled,
} from "../perButtonClickEffects";
import { normalizeProjectEditor } from "../projectPersistence";
import {
	type CursorPerButtonClickEffects,
	type CursorTelemetryPoint,
	DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
	normalizeCursorPerButtonClickEffects,
	type ResolvedClickEffect,
	resolveClickEffectForButton,
} from "../types";
import { getCursorVisualState } from "./cursorVisualState";

const point = (
	timeMs: number,
	interactionType: CursorTelemetryPoint["interactionType"],
	mouseButton?: 1 | 2 | 3,
): CursorTelemetryPoint => ({ timeMs, cx: 0.5, cy: 0.5, interactionType, mouseButton });

const shared: ResolvedClickEffect = {
	effect: "ripple",
	color: "#9CA3AF",
	scale: 1.2,
	opacity: 0.8,
	durationMs: 600,
	bounce: 2.5,
	bounceDurationMs: 230,
};

const perButton: CursorPerButtonClickEffects = {
	enabled: true,
	buttons: {
		right: { ...shared, effect: "burst", color: "#EF4444", scale: 1.8, bounce: 0 },
		middle: { ...shared, effect: "echo", color: "#22C55E", bounceDurationMs: 400 },
	},
};

describe("per-button click effects", () => {
	it("gives right and middle clicks all of their own press settings", () => {
		expect(resolveClickEffectForButton(shared, perButton, 2)).toEqual(perButton.buttons.right);
		expect(resolveClickEffectForButton(shared, perButton, 3)).toEqual(perButton.buttons.middle);
	});

	it("always uses the shared effect for the left button", () => {
		expect(resolveClickEffectForButton(shared, perButton, 1)).toBe(shared);
	});

	it("uses the shared effect for every button while turned off or not set", () => {
		const off = { ...perButton, enabled: false };
		expect(resolveClickEffectForButton(shared, off, 2)).toBe(shared);
		expect(resolveClickEffectForButton(shared, { enabled: true, buttons: {} }, 3)).toBe(shared);
		expect(resolveClickEffectForButton(shared, undefined, 2)).toBe(shared);
	});

	it("draws each press with the effect of the button that made it", () => {
		const samples = [
			point(0, "click", 1),
			point(100, "mouseup", 1),
			point(1000, "right-click", 2),
			point(1100, "mouseup", 2),
		];
		const resolve = (button: number) => resolveClickEffectForButton(shared, perButton, button);
		const at = (timeMs: number) =>
			getCursorVisualState(samples, timeMs, 350, 600, "tahoe", 1, "ripple", resolve);
		expect(at(50).clickButton).toBe(1);
		expect(at(1050).clickButton).toBe(2);
		// Both effects stay at the press even after release.
		expect(at(1150).clickSample).toBe(samples[2]);
		expect(at(150).clickSample).toBe(samples[0]);
		// The right button has its bounce turned off; the left keeps the shared bounce.
		expect(at(1050).bounceScale).toBe(1);
		expect(at(100).bounceScale).toBeCloseTo(0.8);
		expect(at(50).clickBounce).toBe(2.5);
	});

	it("times each button's bounce with its own bounce speed", () => {
		// A single click pulse (no recorded release), as older recordings store it.
		const samples = [point(0, "middle-click")];
		const resolve = (button: number) => resolveClickEffectForButton(shared, perButton, button);
		const middle = getCursorVisualState(
			samples,
			300,
			230,
			600,
			"tahoe",
			2.5,
			"ripple",
			resolve,
		);
		const sharedOnly = getCursorVisualState(samples, 300, 230, 600, "tahoe", 2.5, "ripple");
		expect(sharedOnly.bounceScale).toBe(1);
		expect(middle.bounceScale).toBeLessThan(1);
		expect(getCursorVisualState(samples, 0, 230, 600, "tahoe", 0, "echo").clickProgress).toBe(
			1,
		);
	});

	it("recognizes right clicks in recordings made before buttons were recorded", () => {
		const at = (samples: CursorTelemetryPoint[]) =>
			getCursorVisualState(samples, 50, 350, 600, "tahoe", 1, "ripple").clickButton;
		expect(at([point(0, "right-click")])).toBe(2);
		expect(at([point(0, "middle-click")])).toBe(3);
		expect(at([point(0, "click")])).toBe(1);
	});

	it("keeps saved overrides when turned off so turning it back on restores them", () => {
		const off = normalizeCursorPerButtonClickEffects({ ...perButton, enabled: false });
		expect(off).toEqual({ enabled: false, buttons: perButton.buttons });
	});

	it("repairs invalid saved settings", () => {
		expect(normalizeCursorPerButtonClickEffects("#EF4444")).toEqual(
			DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
		);
		expect(
			normalizeCursorPerButtonClickEffects({
				enabled: "yes",
				buttons: { right: { effect: "sparkle", color: "red" }, back: { effect: "burst" } },
			}),
		).toEqual({
			enabled: false,
			buttons: {
				right: {
					effect: "none",
					color: "#9CA3AF",
					scale: 1,
					opacity: 1,
					durationMs: 600,
					bounce: 1.5,
					bounceDurationMs: 230,
				},
			},
		});
		expect(
			normalizeCursorPerButtonClickEffects({
				enabled: true,
				buttons: { middle: { ...shared, scale: 9, opacity: -1, bounceDurationMs: 5 } },
			}).buttons.middle,
		).toMatchObject({ scale: 2, opacity: 0, bounceDurationMs: 60 });
	});

	it("is off by default in projects and survives a save", () => {
		expect(normalizeProjectEditor({}).cursorPerButtonClickEffects).toEqual(
			DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
		);
		expect(
			normalizeProjectEditor({ cursorPerButtonClickEffects: perButton })
				.cursorPerButtonClickEffects,
		).toEqual(perButton);
	});
});

describe("per-button settings editing", () => {
	const left = { ...shared, color: "#3B82F6" };

	it("starts unedited buttons as copies of the shared effect when turned on", () => {
		expect(
			setPerButtonClickEffectsEnabled(DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS, true, left),
		).toEqual({ enabled: true, buttons: { right: left, middle: left } });
	});

	it("restores each button's own effect after being turned off and on", () => {
		const off = setPerButtonClickEffectsEnabled(perButton, false, left);
		expect(getButtonClickEffects(left, { ...off, enabled: true }).right).toEqual(
			perButton.buttons.right,
		);
		expect(setPerButtonClickEffectsEnabled(off, true, left)).toEqual(perButton);
	});

	it("edits only the chosen button", () => {
		const edited = editButtonClickEffect(perButton, "middle", left, { color: "#F59E0B" });
		expect(edited.buttons.middle).toEqual({ ...perButton.buttons.middle, color: "#F59E0B" });
		expect(edited.buttons.right).toBe(perButton.buttons.right);
	});

	it("shows the shared effect for the left button and any unset button", () => {
		expect(getButtonClickEffects(left, { enabled: true, buttons: {} })).toEqual({
			left,
			right: left,
			middle: left,
		});
	});
});

describe("Advanced mode and per-button effects", () => {
	it("pauses per-button effects when Advanced is turned off and resumes them when it's turned back on", () => {
		const paused = pausePerButtonClickEffects(perButton);
		expect(paused).toEqual({
			enabled: false,
			buttons: perButton.buttons,
			restoreWithAdvanced: true,
		});
		expect(resolveClickEffectForButton(shared, paused, 2)).toBe(shared);
		expect(resumePerButtonClickEffects(paused)).toEqual(perButton);
	});

	it("leaves per-button effects alone when they weren't on", () => {
		const off = { ...perButton, enabled: false };
		expect(pausePerButtonClickEffects(off)).toBe(off);
		expect(resumePerButtonClickEffects(off)).toBe(off);
	});

	it("forgets the paused state once the switch is used by hand", () => {
		const paused = pausePerButtonClickEffects(perButton);
		const manuallyOff = setPerButtonClickEffectsEnabled(paused, false, shared);
		expect(manuallyOff.restoreWithAdvanced).toBeUndefined();
		expect(resumePerButtonClickEffects(manuallyOff)).toBe(manuallyOff);
	});

	it("keeps the paused state when the project is saved and reopened", () => {
		const paused = pausePerButtonClickEffects(perButton);
		expect(normalizeCursorPerButtonClickEffects(paused)).toEqual(paused);
		expect(
			normalizeCursorPerButtonClickEffects({ ...perButton, restoreWithAdvanced: true }),
		).toEqual(perButton);
	});
});
