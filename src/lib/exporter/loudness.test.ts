import { describe, expect, it } from "vitest";
import {
	computeLoudnessGainDb,
	dbToLinear,
	getKWeightingCoefficients,
	interSamplePeak,
	LoudnessMeter,
	LoudnessNormalizer,
	measureIntegratedLoudness,
	normalizeExportLoudnessNormalization,
	resolveExportLoudnessTargetLufs,
} from "./loudness";

const SAMPLE_RATE = 48_000;
// The independent 32× reconstruction can measure slightly higher peaks
// than the 16× limiter, especially at abrupt transitions to or from silence.
const TRUE_PEAK_TOLERANCE_DB = 0.1;
const REFERENCE_PEAK_LIMIT = dbToLinear(-1 + TRUE_PEAK_TOLERANCE_DB);

function sine(frequency: number, amplitudeDb: number, seconds: number, sampleRate = SAMPLE_RATE) {
	const amplitude = dbToLinear(amplitudeDb);
	const data = new Float32Array(Math.round(seconds * sampleRate));
	for (let index = 0; index < data.length; index += 1) {
		data[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate);
	}
	return data;
}

function peak(data: Float32Array) {
	let max = 0;
	for (const value of data) max = Math.max(max, Math.abs(value));
	return max;
}

// Independent reference: 32x oversampling with a long windowed-sinc, skipping
// the buffer edges where the reconstruction has no neighbours.
function referenceTruePeak(data: Float32Array, factor = 32, halfTaps = 48) {
	const kernels = Array.from({ length: factor }, (_, step) =>
		Array.from({ length: 2 * halfTaps }, (_, index) => {
			const distance = step / factor - (index - halfTaps + 1);
			const x = Math.PI * distance;
			const sinc = distance === 0 ? 1 : Math.sin(x) / x;
			return sinc * (0.5 + 0.5 * Math.cos((Math.PI * distance) / halfTaps));
		}),
	);
	let max = 0;
	for (let frame = halfTaps; frame < data.length - halfTaps; frame += 1) {
		for (const kernel of kernels) {
			let value = 0;
			for (let index = 0; index < kernel.length; index += 1) {
				value += data[frame + index - halfTaps + 1] * kernel[index];
			}
			max = Math.max(max, Math.abs(value));
		}
	}
	return max;
}

describe("getKWeightingCoefficients", () => {
	it("matches the BS.1770 reference coefficients at 48 kHz", () => {
		const [shelf, highPass] = getKWeightingCoefficients(48_000);
		expect(shelf.b0).toBeCloseTo(1.53512485958697, 6);
		expect(shelf.b1).toBeCloseTo(-2.69169618940638, 6);
		expect(shelf.b2).toBeCloseTo(1.19839281085285, 6);
		expect(shelf.a1).toBeCloseTo(-1.69065929318241, 6);
		expect(shelf.a2).toBeCloseTo(0.73248077421585, 6);
		expect(highPass.a1).toBeCloseTo(-1.99004745483398, 6);
		expect(highPass.a2).toBeCloseTo(0.99007225036621, 6);
	});
});

describe("LoudnessMeter", () => {
	it("measures a stereo 1 kHz sine at -20 dBFS as about -20 LUFS", () => {
		const tone = sine(1000, -20, 5);
		expect(measureIntegratedLoudness([tone, tone], SAMPLE_RATE)).toBeCloseTo(-20, 1);
	});

	it("measures a 1 kHz sine in one stereo channel 3 dB lower", () => {
		const tone = sine(1000, -20, 5);
		const silence = new Float32Array(tone.length);
		expect(measureIntegratedLoudness([tone, silence], SAMPLE_RATE)).toBeCloseTo(-23.01, 1);
	});

	it("meters mono as one encoded channel", () => {
		const tone = sine(1000, -20, 5);
		expect(measureIntegratedLoudness([tone], SAMPLE_RATE)).toBeCloseTo(-23.01, 1);
	});

	it("gives the same result when audio arrives in uneven chunks", () => {
		const tone = sine(1000, -23, 4, 44_100);
		const meter = new LoudnessMeter(44_100, 2);
		for (let offset = 0; offset < tone.length; offset += 7_777) {
			const part = tone.subarray(offset, offset + 7_777);
			meter.addPlanar([part, part]);
		}
		expect(meter.getIntegratedLoudness()).toBeCloseTo(
			measureIntegratedLoudness([tone, tone], 44_100),
			6,
		);
		expect(meter.getIntegratedLoudness()).toBeCloseTo(-23, 1);
	});

	it("ignores gated silence between speech-like bursts", () => {
		const burst = sine(1000, -20, 3);
		const gap = new Float32Array(SAMPLE_RATE * 3);
		const signal = new Float32Array(burst.length * 2 + gap.length);
		signal.set(burst, 0);
		signal.set(gap, burst.length);
		signal.set(burst, burst.length + gap.length);
		expect(measureIntegratedLoudness([signal, signal], SAMPLE_RATE)).toBeCloseTo(-20, 0);
	});

	it("reports -Infinity for silence and for clips shorter than one block", () => {
		const silence = new Float32Array(SAMPLE_RATE * 2);
		expect(measureIntegratedLoudness([silence, silence], SAMPLE_RATE)).toBe(
			Number.NEGATIVE_INFINITY,
		);
		const short = sine(1000, -20, 0.3);
		expect(measureIntegratedLoudness([short, short], SAMPLE_RATE)).toBe(
			Number.NEGATIVE_INFINITY,
		);
	});
});

describe("computeLoudnessGainDb", () => {
	it("moves measured loudness to the target", () => {
		expect(computeLoudnessGainDb(-26, -14)).toBe(12);
		expect(computeLoudnessGainDb(-10, -16)).toBe(-6);
	});

	it("leaves silence untouched and caps large boosts", () => {
		expect(computeLoudnessGainDb(Number.NEGATIVE_INFINITY, -14)).toBe(0);
		expect(computeLoudnessGainDb(Number.NaN, -14)).toBe(0);
		expect(computeLoudnessGainDb(-60, -14, 30)).toBe(30);
	});
});

describe("LoudnessNormalizer", () => {
	it("preserves continuous stereo limiting through batch and render boundaries", async () => {
		const left = sine(997, -20, 2);
		const right = sine(800, -20, 2);
		for (const frame of [16384, 32768, 49200]) left[frame - 1] = right[frame] = 0.8;
		const expected = [left.slice(), right.slice()];
		const gain = dbToLinear(10);
		new LoudnessNormalizer(SAMPLE_RATE, gain).processInPlace(expected);
		const actual = [left, right];
		const normalizer = new LoudnessNormalizer(SAMPLE_RATE, gain);
		const cut = 49200;
		const next = actual.map((c) => c.subarray(cut));
		await normalizer.processInBatches(
			actual.map((c) => c.subarray(0, cut)),
			next.map((c) => c.slice(0, LoudnessNormalizer.lookaheadFrames(SAMPLE_RATE))),
			() => false,
		);
		await normalizer.processInBatches(next, undefined, () => false);
		expect(
			actual.every((channel, i) =>
				channel.every((sample, index) => sample === expected[i][index]),
			),
		).toBe(true);
	});

	it.each([
		{ onset: [0.7, 0.7] },
		{ onset: [0.8, -0.5, 0.25] },
	])("limits the transition from silence into $onset like an explicitly padded render", ({
		onset,
	}) => {
		const signal = new Float32Array(512);
		signal.set(onset);
		const padded = new Float32Array(signal.length + 64);
		padded.set(signal, 64);
		new LoudnessNormalizer(SAMPLE_RATE, 2).processInPlace([signal]);
		new LoudnessNormalizer(SAMPLE_RATE, 2).processInPlace([padded]);
		expect(signal).toEqual(padded.subarray(64));
		const start = new Float32Array(128);
		start.set(signal.subarray(0, 64), 64);
		expect(referenceTruePeak(start)).toBeLessThanOrEqual(REFERENCE_PEAK_LIMIT);
		expect(peak(signal)).toBeGreaterThan(dbToLinear(-4));
	});
	it("limits the final inter-sample peak as if the encoder appended silence", () => {
		const signal = new Float32Array(512);
		signal.set([0.25, -0.5, 0.8], signal.length - 3);
		const padded = new Float32Array(signal.length + 64);
		padded.set(signal);
		new LoudnessNormalizer(SAMPLE_RATE, 2).processInPlace([signal]);
		new LoudnessNormalizer(SAMPLE_RATE, 2).processInPlace([padded]);
		expect(signal).toEqual(padded.subarray(0, signal.length));

		// Include the final gap in the independent reference's interior.
		const tail = new Float32Array(128);
		tail.set(signal.subarray(-64));
		expect(referenceTruePeak(tail)).toBeLessThanOrEqual(REFERENCE_PEAK_LIMIT);
		expect(peak(signal)).toBeGreaterThan(dbToLinear(-2));
	});

	it("limits peaks spanning a chunk boundary exactly as in a continuous render", () => {
		const audio = new Float32Array(1200).fill(0.01);
		audio[599] = audio[600] = 0.45;
		const continuous = audio.slice();
		const gain = dbToLinear(10);
		new LoudnessNormalizer(SAMPLE_RATE, gain).processInPlace([continuous]);
		const normalizer = new LoudnessNormalizer(SAMPLE_RATE, gain);
		const second = audio.subarray(600);
		normalizer.processInPlace(
			[audio.subarray(0, 600)],
			[second.slice(0, LoudnessNormalizer.lookaheadFrames(SAMPLE_RATE))],
		);
		normalizer.processInPlace([second]);
		expect(audio).toEqual(continuous);
		expect(interSamplePeak(audio, 599)).toBeLessThanOrEqual(dbToLinear(-1) + 1e-6);
	});
	it.each([0.499, 0.4])("checks full-kernel peaks even at %s of the ceiling", (fraction) => {
		const signal = new Float32Array(256);
		const ceiling = dbToLinear(-1);
		const level = ceiling * fraction;
		// Alternate signs away from the two center samples, matching a half-phase sinc.
		for (let i = 0; i < 12; i++)
			signal[127 - i] = signal[128 + i] = ((i % 2 === 0 ? 1 : -1) * level) / 10;
		new LoudnessNormalizer(SAMPLE_RATE, 10).processInPlace([signal]);
		expect(interSamplePeak(signal, 127)).toBeLessThanOrEqual(ceiling + 1e-6);
		if (fraction === 0.4) expect(signal[127]).toBeCloseTo(level, 6);
	});
	it("applies plain gain when peaks stay under the ceiling", () => {
		const tone = sine(1000, -30, 1);
		const left = tone.slice();
		const right = tone.slice();
		new LoudnessNormalizer(SAMPLE_RATE, dbToLinear(10)).processInPlace([left, right]);
		expect(peak(left)).toBeCloseTo(dbToLinear(-20), 3);
		expect(peak(right)).toBeCloseTo(peak(left), 6);
	});

	it("keeps boosted peaks at or below the -1 dBTP ceiling", () => {
		const tone = sine(997, -6, 2);
		tone[SAMPLE_RATE] = 1; // transient spike
		const left = tone.slice();
		const right = tone.slice();
		const normalizer = new LoudnessNormalizer(SAMPLE_RATE, dbToLinear(12));
		normalizer.processInPlace([
			left.subarray(0, SAMPLE_RATE / 2),
			right.subarray(0, SAMPLE_RATE / 2),
		]);
		normalizer.processInPlace([
			left.subarray(SAMPLE_RATE / 2),
			right.subarray(SAMPLE_RATE / 2),
		]);
		expect(peak(left)).toBeLessThanOrEqual(dbToLinear(-1) + 1e-6);
		expect(peak(right)).toBeLessThanOrEqual(dbToLinear(-1) + 1e-6);
		expect(peak(left)).toBeGreaterThan(dbToLinear(-2));
	});

	it("finds inter-sample peaks of high-frequency tones", () => {
		// 12 kHz at 48 kHz with a 45° phase: samples repeat [a, a, -a, -a] and
		// the real waveform peaks at sqrt(2) * a between them.
		const a = Math.SQRT1_2;
		const data = new Float32Array(512);
		for (let index = 0; index < data.length; index += 1) {
			data[index] = Math.sin((2 * Math.PI * 12_000 * index) / SAMPLE_RATE + Math.PI / 4);
		}
		expect(peak(data)).toBeCloseTo(a, 5);
		expect(interSamplePeak(data, 256)).toBeCloseTo(1, 2);
	});

	it.each([
		12_000, 19_200, 20_000, 23_760,
	])("keeps a boosted %i Hz burst near the true-peak ceiling", (frequency) => {
		const burst = new Float32Array(SAMPLE_RATE / 20);
		for (let index = 0; index < burst.length; index += 1) {
			burst[index] =
				0.03 * Math.sin((2 * Math.PI * frequency * index) / SAMPLE_RATE + Math.PI / 4);
		}
		new LoudnessNormalizer(SAMPLE_RATE, dbToLinear(30)).processInPlace([burst]);
		// Compare the normalized output, including direct samples, against the independent 32x grid.
		const truePeak = referenceTruePeak(burst);
		expect(truePeak).toBeLessThanOrEqual(REFERENCE_PEAK_LIMIT);
		expect(truePeak).toBeGreaterThan(dbToLinear(-2));
	});

	it("normalizes a quiet tone close to the target loudness", () => {
		const tone = sine(1000, -35, 5);
		const left = tone.slice();
		const right = tone.slice();
		const measured = measureIntegratedLoudness([left, right], SAMPLE_RATE);
		const gain = dbToLinear(computeLoudnessGainDb(measured, -16));
		new LoudnessNormalizer(SAMPLE_RATE, gain).processInPlace([left, right]);
		expect(measureIntegratedLoudness([left, right], SAMPLE_RATE)).toBeCloseTo(-16, 1);
	});

	it("keeps silence silent and replaces non-finite samples", () => {
		const data = new Float32Array(1024);
		data[10] = Number.NaN;
		new LoudnessNormalizer(SAMPLE_RATE, dbToLinear(20)).processInPlace([data]);
		expect(peak(data)).toBe(0);
	});
});

describe("export loudness settings", () => {
	it("normalizes persisted values and resolves targets", () => {
		expect(normalizeExportLoudnessNormalization("social")).toBe("social");
		expect(normalizeExportLoudnessNormalization("bogus")).toBe("off");
		expect(resolveExportLoudnessTargetLufs("social")).toBe(-14);
		expect(resolveExportLoudnessTargetLufs("podcast")).toBe(-16);
		expect(resolveExportLoudnessTargetLufs("off")).toBeNull();
		expect(resolveExportLoudnessTargetLufs(undefined)).toBeNull();
	});
});
