import { describe, expect, it } from "vitest";
import { waterRippleWave, rippleDisplacement } from "./waterRipple";

describe("Water Ripple preview", () => {
	it("bends opposite sides of the crest in opposite directions and leaves distant pixels alone", () => {
		const wave = waterRippleWave(30, 0.5, 1);
		expect(rippleDisplacement(wave.radius - 6, wave)).toBeLessThan(0);
		expect(rippleDisplacement(wave.radius + 6, wave)).toBeGreaterThan(0);
		expect(rippleDisplacement(wave.radius, wave)).toBe(0);
		expect(rippleDisplacement(100, wave)).toBe(0);
	});
	it("has no displacement at click time, after fading or with distortion off", () => {
		for (const [progress, strength] of [
			[1, 1],
			[0, 1],
			[0.5, 0],
		]) {
			const wave = waterRippleWave(30, progress, strength);
			expect(Math.abs(rippleDisplacement(wave.radius + 6, wave))).toBe(0);
		}
	});
});
