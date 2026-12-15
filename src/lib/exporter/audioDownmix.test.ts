import { describe, expect, it } from "vitest";
import { downmixToStereo } from "./audioDownmix";

function constant(value: number, frames = 4) {
	return new Float32Array(frames).fill(value);
}

describe("downmixToStereo", () => {
	it("returns mono and stereo unchanged", () => {
		const mono = [constant(0.5)];
		const stereo = [constant(0.1), constant(0.2)];
		expect(downmixToStereo(mono)).toBe(mono);
		expect(downmixToStereo(stereo)).toBe(stereo);
	});

	it("keeps center and surrounds of 5.1 and drops the LFE", () => {
		// L, R, C, LFE, SL, SR
		const [left, right] = downmixToStereo([
			constant(0.1),
			constant(0.2),
			constant(0.4),
			constant(0.9),
			constant(0.3),
			constant(0.5),
		]);
		expect(left[0]).toBeCloseTo(0.1 + Math.SQRT1_2 * (0.4 + 0.3), 6);
		expect(right[0]).toBeCloseTo(0.2 + Math.SQRT1_2 * (0.4 + 0.5), 6);
	});

	it("averages quad front and surround pairs", () => {
		const [left, right] = downmixToStereo([
			constant(0.2),
			constant(0.4),
			constant(0.6),
			constant(0.8),
		]);
		expect(left[0]).toBeCloseTo(0.4, 6);
		expect(right[0]).toBeCloseTo(0.6, 6);
	});

	it("does not lose content that only exists in the extra channels", () => {
		const silent = constant(0);
		const [left, right] = downmixToStereo([silent, silent, constant(0.5)]);
		expect(left[0]).toBeGreaterThan(0);
		expect(right[0]).toBeGreaterThan(0);
	});
});
