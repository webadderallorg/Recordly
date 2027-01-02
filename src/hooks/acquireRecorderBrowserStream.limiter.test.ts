import { describe, expect, it } from "vitest";
import { createRecorderMixLimiter } from "./acquireRecorderBrowserStream";

function fakeParam(value = 0) {
	return { value };
}

describe("createRecorderMixLimiter", () => {
	it("creates a fast compressor that keeps the summed mix below full scale", () => {
		const limiter = createRecorderMixLimiter({
			createDynamicsCompressor: () =>
				({
					threshold: fakeParam(),
					knee: fakeParam(),
					ratio: fakeParam(),
					attack: fakeParam(),
					release: fakeParam(),
				}) as unknown as DynamicsCompressorNode,
		}) as unknown as {
			threshold: { value: number };
			ratio: { value: number };
			attack: { value: number };
			knee: { value: number };
		};

		expect(limiter.threshold.value).toBe(-3);
		expect(limiter.ratio.value).toBeGreaterThanOrEqual(10);
		expect(limiter.attack.value).toBeLessThanOrEqual(0.01);
		expect(limiter.knee.value).toBe(0);
	});
});
