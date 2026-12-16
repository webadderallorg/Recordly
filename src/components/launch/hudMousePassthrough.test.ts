import { describe, expect, it } from "vitest";

import {
	HUD_INTERACTIVE_SELECTOR,
	isHudInteractiveElement,
	isHudInteractivePoint,
	mergeHudInteractiveBounds,
	shouldRestoreHudMousePassthroughAfterDrag,
} from "./hudMousePassthrough";

const hudBounds = { left: 100, top: 200, right: 300, bottom: 260 };

describe("mergeHudInteractiveBounds", () => {
	it("returns null when there are no interactive bounds", () => {
		expect(mergeHudInteractiveBounds([null, undefined])).toBeNull();
	});

	it("merges the dropdown, bar, and webcam preview bounds", () => {
		expect(
			mergeHudInteractiveBounds([
				{ left: 120, top: 220, right: 260, bottom: 320 },
				{ left: 100, top: 200, right: 300, bottom: 260 },
				{ left: 140, top: 280, right: 340, bottom: 430 },
			]),
		).toEqual({ left: 100, top: 200, right: 340, bottom: 430 });
	});
	const interactiveElement = {
		closest: (selector: string) =>
			selector === HUD_INTERACTIVE_SELECTOR ? interactiveElement : null,
	} as unknown as Element;
	const passiveElement = {
		closest: () => null,
	} as unknown as Element;

	it("treats only elements inside the interactive selector as interactive", () => {
		expect(isHudInteractiveElement(interactiveElement)).toBe(true);
		expect(isHudInteractiveElement(passiveElement)).toBe(false);
		expect(isHudInteractiveElement(null)).toBe(false);
	});

	it("checks every element under the pointer so modal overlays do not hide HUD controls", () => {
		const doc = {
			elementsFromPoint: () => [passiveElement, interactiveElement],
			elementFromPoint: () => passiveElement,
		} as unknown as Document;
		expect(isHudInteractivePoint(100, 200, doc)).toBe(true);
	});

	it("returns false for transparent regions and non-finite coordinates", () => {
		const doc = {
			elementsFromPoint: () => [passiveElement],
			elementFromPoint: () => passiveElement,
		} as unknown as Document;
		expect(isHudInteractivePoint(100, 200, doc)).toBe(false);
		expect(isHudInteractivePoint(Number.NaN, 200, doc)).toBe(false);
	});
});

describe("shouldRestoreHudMousePassthroughAfterDrag", () => {
	it("keeps the HUD interactive when the pointer is still inside the HUD", () => {
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 180, 230)).toBe(false);
	});

	it("keeps the HUD interactive when the pointer ends on the HUD edge", () => {
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 100, 200)).toBe(false);
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 300, 260)).toBe(false);
	});

	it("restores passthrough when the pointer ends outside the HUD", () => {
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 99, 230)).toBe(true);
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 180, 199)).toBe(true);
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 301, 230)).toBe(true);
		expect(shouldRestoreHudMousePassthroughAfterDrag(hudBounds, 180, 261)).toBe(true);
	});

	it("restores passthrough when no HUD bounds are available", () => {
		expect(shouldRestoreHudMousePassthroughAfterDrag(null, 180, 230)).toBe(true);
	});
});
