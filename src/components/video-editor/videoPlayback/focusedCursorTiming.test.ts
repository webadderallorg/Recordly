import { describe, expect, it } from "vitest";
import { CURSOR_MOTION_PRESETS } from "../cursorMotionPresets";
import type { CursorTelemetryPoint } from "../types";
import { interpolateCursorPosition } from "./cursorPosition";
import { SmoothedCursorState } from "./smoothedCursorState";

function cursor() {
	const p = CURSOR_MOTION_PRESETS.focused;
	return new SmoothedCursorState({
		smoothingFactor: p.cursorSmoothing,
		springTuning: {
			stiffnessMultiplier: p.cursorSpringStiffnessMultiplier,
			dampingMultiplier: p.cursorSpringDampingMultiplier,
			massMultiplier: p.cursorSpringMassMultiplier,
		},
		trailLength: 0,
	});
}

describe.each([30, 60, 120])("Focused timing at %i fps", (fps) => {
	const frame = 1000 / fps;
	it.each([1, 3, 8])("glides through a %i px move without crossing the endpoint", (px) => {
		const state = cursor();
		state.update(0.5, 0.5, 0);
		const end = 0.5 + px / 1920;
		for (let i = 1; i <= fps; i++) {
			const last = state.x;
			state.update(end, 0.5, i * frame);
			expect(state.x).toBeGreaterThanOrEqual(last);
			expect(state.x).toBeLessThanOrEqual(end);
			if (i === 1) expect(state.x).toBeLessThan(end);
		}
		expect(state.x).toBe(end);
	});

	it("stays within the path through rapid reversals and settles", () => {
		const state = cursor();
		state.update(0.2, 0.8, 0);
		for (let i = 1; i <= fps; i++) {
			const x = i <= 6 && i % 2 ? 0.8 : 0.2;
			state.update(x, 1 - x, i * frame);
			expect(state.x).toBeGreaterThanOrEqual(0.2);
			expect(state.x).toBeLessThanOrEqual(0.8);
			expect(state.y).toBeCloseTo(1 - state.x);
		}
		expect(state.x).toBe(0.2);
	});

	it.each([0, 7, 50, 100, 200])("lands on the first click frame after a %i ms pause", (delay) => {
		const state = cursor();
		const end = { cx: 900 / 1920, cy: 0.7 };
		const samples: CursorTelemetryPoint[] = [
			{ timeMs: 0, cx: 300 / 1920, cy: 0.2 },
			{ timeMs: 300, ...end },
			{ timeMs: 300 + delay, ...end, interactionType: "click" },
		];
		let last = 0;
		for (let i = 0; i <= Math.ceil((300 + delay) / frame) + 3; i++) {
			const time = i * frame;
			const target = interpolateCursorPosition(samples, time)!;
			state.update(target.cx, target.cy, time, samples);
			expect(state.x).toBeGreaterThanOrEqual(last);
			expect(state.x).toBeLessThanOrEqual(target.cx);
			if (delay === 0 && i === fps * 0.3) {
				// The landing frame should not have to make up a full spring's lag.
				expect((state.x - last) * 1920).toBeLessThan(1.25 * (600 / (fps * 0.3)));
			}
			if (time >= 300 + delay) {
				expect(state.x * 1920).toBeCloseTo(900);
				expect(state.y).toBe(end.cy);
			}
			last = state.x;
		}
	});
});

it.each([
	"click",
	"double-click",
	"right-click",
	"middle-click",
] as const)("lands on a cropped %s between frames before following a drag", (interactionType) => {
	const state = cursor();
	const crop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
	const samples = [{ timeMs: 107, cx: 0.625, cy: 0.375, interactionType }];
	state.update(0.2, 0.8, 100, samples, crop);
	state.update(0.9, 0.1, 116, samples, crop);
	expect([state.x, state.y]).toEqual([0.75, 0.25]);
	state.update(0.9, 0.1, 116, samples, crop);
	expect([state.x, state.y]).toEqual([0.75, 0.25]);
	state.update(0.9, 0.1, 132, samples, crop);
	expect(state.x).toBeGreaterThan(0.75);
	expect(state.y).toBeLessThan(0.25);
});
