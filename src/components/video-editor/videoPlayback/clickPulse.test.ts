import { describe, expect, it } from "vitest";
import { normalizeProjectEditor } from "../projectPersistence";
import type { CursorTelemetryPoint } from "../types";
import { clickPulse } from "./clickPulse";
import { getCursorVisualState } from "./cursorVisualState";

describe("click pulses", () => {
	it("opens the center of Ripple while the rim expands and thins", () => {
		const [start] = clickPulse("ripple", 1);
		const [mid] = clickPulse("ripple", 0.5);
		expect(start.radius - start.width / 2).toBe(0);
		expect(mid.radius - mid.width / 2).toBeGreaterThan(start.radius + start.width / 2);
		expect(mid.width).toBeLessThan(start.width);
	});

	const samples: CursorTelemetryPoint[] = [
		{ timeMs: 100, cx: 0.5, cy: 0.5, mouseButton: 1, interactionType: "click" },
	];
	it.each([
		"ripple",
		"ink",
	] as const)("restores %s and replays it when seeking during a held click", (effect) => {
		const editor = normalizeProjectEditor({ cursorClickEffect: effect });
		expect(editor.cursorClickEffect).toBe(effect);
		const frame = (ms: number) =>
			clickPulse(
				effect,
				getCursorVisualState(samples, ms, 350, 600, "tahoe", 1, effect).clickProgress,
			);
		const early = frame(160);
		expect(early.length).toBeGreaterThan(0);
		expect(frame(250)).not.toEqual(early);
		expect(frame(1000)).toEqual([]);
		expect(frame(160)).toEqual(early);
	});
});

describe("click effect timing", () => {
	const down: CursorTelemetryPoint = {
		timeMs: 100,
		cx: 0.2,
		cy: 0.3,
		mouseButton: 1,
		interactionType: "click",
	};
	const up: CursorTelemetryPoint = {
		timeMs: 1600,
		cx: 0.8,
		cy: 0.7,
		mouseButton: 1,
		interactionType: "mouseup",
	};

	it.each([
		"echo",
		"spotlight",
		"ripple",
		"ink",
		"burst",
		"water-ripple",
	] as const)("plays %s continuously at press and again at release after 1.5 seconds", (effect) => {
		const samples = [down, up, { timeMs: 1700, cx: 0.1, cy: 0.5 }];
		const at = (ms: number) => getCursorVisualState(samples, ms, 350, 600, "tahoe", 1, effect);
		expect(at(100).clickProgress).toBe(1);
		expect(at(200).clickProgress).toBeLessThan(at(150).clickProgress);
		expect(at(1599).clickProgress).toBe(0);
		expect(at(1600).clickProgress).toBe(1);
		expect(at(1700).clickSample).toBe(up);
		expect(at(1700).clickProgress).toBe(at(200).clickProgress);
		expect(at(2200).clickProgress).toBe(0);
		expect(at(200).clickSample).toBe(down);
	});

	it("does not replay on release after 1499 ms", () => {
		const samples = [down, { ...up, timeMs: 1599 }];
		const state = getCursorVisualState(samples, 1650, 350, 600, "tahoe", 1, "echo");
		expect(state.clickProgress).toBe(0);
		expect(state.clickSample).toBe(down);
	});
});
