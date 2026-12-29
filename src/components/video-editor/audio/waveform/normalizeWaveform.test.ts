import { describe, expect, it } from "vitest";
import { normalizeWaveform } from "./normalizeWaveform";

describe("waveform normalization in the peak worker", () => {
	it("retains silence and handles an empty buffer", () => {
		const silent = new Float32Array(200);
		normalizeWaveform(silent);
		expect(silent).toEqual(new Float32Array(200));
		expect(() => normalizeWaveform(new Float32Array(0))).not.toThrow();
	});

	it("falls back to the maximum for sparse peaks without reordering them", () => {
		const peaks = new Float32Array(1_000);
		peaks[82] = 0.125;
		peaks[12] = 0.25;
		normalizeWaveform(peaks);
		expect(peaks[82]).toBe(0.5);
		expect(peaks[12]).toBe(1);
		expect(peaks[999]).toBe(0);
	});

	it("clips isolated spikes at the same percentile as the previous renderer", () => {
		const peaks = Float32Array.from({ length: 150_399 }, (_, i) => ((i * 13) % 31) / 64);
		peaks[0] = 2;
		const sorted = [...peaks].sort((a, b) => a - b);
		const scale = sorted[Math.floor(sorted.length * 0.995)];
		const expected = peaks.map((value) => Math.min(1, value / scale));
		normalizeWaveform(peaks);
		expect(peaks.every((peak, i) => peak === expected[i])).toBe(true);
	});
});
