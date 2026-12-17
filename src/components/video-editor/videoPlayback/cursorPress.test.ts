import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import { getCursorPressState } from "./cursorPress";

const point = (
	timeMs: number,
	interactionType: CursorTelemetryPoint["interactionType"],
	mouseButton?: 1 | 2 | 3,
): CursorTelemetryPoint => ({ timeMs, cx: timeMs / 10000, cy: 0.5, interactionType, mouseButton });

describe("held cursor presses", () => {
	it("holds for an arbitrarily long drag and releases at the recorded up position", () => {
		const samples = [point(100, "click", 1), point(4000, "move"), point(5000, "mouseup", 1)];
		expect(getCursorPressState(samples, 50, 350).pressed).toBe(false);
		expect(getCursorPressState(samples, 4000, 350)).toMatchObject({
			pressed: true,
			bounceProgress: 1,
		});
		expect(getCursorPressState(samples, 5000, 350)).toMatchObject({
			pressed: false,
			bounceProgress: 1,
			releaseAgeMs: 0,
			sample: samples[2],
		});
		expect(getCursorPressState(samples, 5131.25, 350).bounceProgress).toBe(0.25);
		expect(getCursorPressState(samples, 5262.5, 350).bounceProgress).toBe(0);
		expect(getCursorPressState(samples, 5500, 350).bounceProgress).toBe(0);
		// Seeking backwards must reconstruct the held state.
		expect(getCursorPressState(samples, 2000, 350).pressed).toBe(true);
	});

	it("keeps another button held when one button is released", () => {
		const samples = [
			point(0, "click", 1),
			point(100, "right-click", 2),
			point(200, "mouseup", 2),
			point(1000, "mouseup", 1),
		];
		expect(getCursorPressState(samples, 500, 350)).toMatchObject({
			pressed: true,
			sample: samples[0],
		});
		expect(getCursorPressState(samples, 1000, 350)).toMatchObject({
			pressed: false,
			releaseAgeMs: 0,
			sample: samples[3],
		});
	});

	it("keeps explicit unmatched downs held through the end of recording", () => {
		const samples = [point(0, "middle-click", 3), point(5000, "move")];
		expect(getCursorPressState(samples, 4000, 350).pressed).toBe(true);
	});

	it("retains old unpaired click pulses and supports old paired down/up recordings", () => {
		expect(getCursorPressState([point(0, "click")], 1000, 350)).toMatchObject({
			pressed: false,
			bounceProgress: 0,
		});
		const samples = [point(0, "click"), point(3000, "mouseup")];
		expect(getCursorPressState(samples, 2000, 350).pressed).toBe(true);
		expect(getCursorPressState(samples, 3000, 350).pressed).toBe(false);
	});

	it.each([
		0, 5, 20, 85, 180, 229, 230, 231, 5000,
	])("releases a %d ms click exactly at mouse-up", (holdMs) => {
		const samples = [point(0, "click", 1), point(holdMs, "mouseup", 1)];
		const at = (ms: number) => getCursorPressState(samples, ms, 230).bounceProgress;
		expect(at(-1)).toBe(0);
		expect(at(Math.min(holdMs, 58))).toBe(1);
		expect(at(holdMs)).toBe(1);
		expect(at(holdMs + 1)).toBeLessThan(1);
		expect(at(holdMs + 173)).toBe(0);
	});

	it("handles quick and double clicks without losing the release or sticking", () => {
		const samples = [
			point(0, "click", 1),
			point(20, "mouseup", 1),
			point(100, "double-click", 1),
			point(150, "mouseup", 1),
		];
		expect(getCursorPressState(samples, 20, 350)).toMatchObject({
			pressed: false,
			releaseAgeMs: 0,
			sample: samples[1],
		});
		const at = (ms: number) => getCursorPressState(samples, ms, 350).bounceProgress;
		expect(at(275)).toBeLessThan(1);
		expect(at(100)).toBeCloseTo(at(99.999));
		expect(at(120)).toBeGreaterThan(at(100));
		expect(at(150)).toBe(1);
		expect(getCursorPressState(samples, 120, 350).pressed).toBe(true);
		expect(getCursorPressState(samples, 1000, 350)).toMatchObject({
			pressed: false,
			bounceProgress: 0,
		});
	});
});

it.each([
	40, 100,
])("keeps the preceding legacy pulse when seeking to another click at %d ms", (at) => {
	const first = point(0, "click");
	const continued = getCursorPressState([first], at, 350);
	const repeated = getCursorPressState([first, point(at, "click")], at, 350);
	expect(repeated.bounceProgress).toBeCloseTo(continued.bounceProgress);
});
