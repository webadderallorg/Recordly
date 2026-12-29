/**
 * Loudness measurement and normalization for exported audio.
 *
 * Integrated loudness follows ITU-R BS.1770-4 / EBU R 128: K-weighting
 * (high shelf + high pass), 400 ms blocks with 75% overlap, an absolute gate at
 * -70 LUFS and a relative gate 10 LU below the ungated mean.
 */

export type ExportLoudnessNormalization = "off" | "social" | "podcast";

export const EXPORT_LOUDNESS_TARGET_LUFS: Record<
	Exclude<ExportLoudnessNormalization, "off">,
	number
> = {
	social: -14,
	podcast: -16,
};

export const LOUDNESS_TRUE_PEAK_CEILING_DBTP = -1;
/** Very quiet sources stop being boosted here so noise floors stay reasonable. */
export const LOUDNESS_MAX_GAIN_DB = 30;

const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;
const BLOCK_SUB_BLOCKS = 4;
const SUB_BLOCK_SEC = 0.1;

export function normalizeExportLoudnessNormalization(value: unknown): ExportLoudnessNormalization {
	return value === "social" || value === "podcast" ? value : "off";
}

export function resolveExportLoudnessTargetLufs(
	value: ExportLoudnessNormalization | undefined,
): number | null {
	return value === "social" || value === "podcast" ? EXPORT_LOUDNESS_TARGET_LUFS[value] : null;
}

export interface BiquadCoefficients {
	b0: number;
	b1: number;
	b2: number;
	a1: number;
	a2: number;
}

/** K-weighting filter stages for any sample rate (bilinear transform of the BS.1770 prototypes). */
export function getKWeightingCoefficients(
	sampleRate: number,
): [BiquadCoefficients, BiquadCoefficients] {
	const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
	const shelfQ = 0.7071752369554196;
	const vh = 10 ** (3.999843853973347 / 20);
	const vb = vh ** 0.4996667741545416;
	const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK;
	const shelf: BiquadCoefficients = {
		b0: (vh + (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
		b1: (2 * (shelfK * shelfK - vh)) / shelfA0,
		b2: (vh - (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
		a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
		a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
	};

	const passK = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
	const passQ = 0.5003270373238773;
	const passA0 = 1 + passK / passQ + passK * passK;
	const highPass: BiquadCoefficients = {
		b0: 1,
		b1: -2,
		b2: 1,
		a1: (2 * (passK * passK - 1)) / passA0,
		a2: (1 - passK / passQ + passK * passK) / passA0,
	};

	return [shelf, highPass];
}

function powerToLufs(power: number): number {
	return power > 0 ? -0.691 + 10 * Math.log10(power) : Number.NEGATIVE_INFINITY;
}

/**
 * Streaming integrated-loudness meter. Feed planar channel data in order;
 * filter and block state carry across calls so audio can arrive in chunks.
 */
export class LoudnessMeter {
	private readonly coefficients: [BiquadCoefficients, BiquadCoefficients];
	// Direct form I state per channel: [x1, x2, y1, y2] for each of the two stages.
	private readonly filterState: Float64Array[];
	private readonly subBlockFrames: number;
	private subBlockSquares: Float64Array;
	private subBlockFill = 0;
	private readonly recentSubBlockPowers: number[] = [];
	private readonly blockPowers: number[] = [];
	private samplePeak = 0;

	constructor(
		sampleRate: number,
		private readonly channelCount: number,
	) {
		this.coefficients = getKWeightingCoefficients(sampleRate);
		this.filterState = Array.from({ length: channelCount }, () => new Float64Array(8));
		this.subBlockFrames = Math.max(1, Math.round(sampleRate * SUB_BLOCK_SEC));
		this.subBlockSquares = new Float64Array(channelCount);
	}

	addPlanar(channels: ArrayLike<number>[]): void {
		const frameCount = channels[0]?.length ?? 0;
		const [shelf, highPass] = this.coefficients;
		let offset = 0;
		while (offset < frameCount) {
			const take = Math.min(this.subBlockFrames - this.subBlockFill, frameCount - offset);
			for (let channel = 0; channel < this.channelCount; channel += 1) {
				const input = channels[channel] ?? channels[0];
				const state = this.filterState[channel];
				let [x1, x2, y1, y2, u1, u2, z1, z2] = state;
				let squares = 0;
				let peak = this.samplePeak;
				for (let index = offset; index < offset + take; index += 1) {
					const raw = input[index];
					const x = Number.isFinite(raw) ? raw : 0;
					const magnitude = Math.abs(x);
					if (magnitude > peak) peak = magnitude;
					const y =
						shelf.b0 * x +
						shelf.b1 * x1 +
						shelf.b2 * x2 -
						shelf.a1 * y1 -
						shelf.a2 * y2;
					x2 = x1;
					x1 = x;
					y2 = y1;
					y1 = y;
					const z =
						highPass.b0 * y +
						highPass.b1 * u1 +
						highPass.b2 * u2 -
						highPass.a1 * z1 -
						highPass.a2 * z2;
					u2 = u1;
					u1 = y;
					z2 = z1;
					z1 = z;
					squares += z * z;
				}
				state[0] = x1;
				state[1] = x2;
				state[2] = y1;
				state[3] = y2;
				state[4] = u1;
				state[5] = u2;
				state[6] = z1;
				state[7] = z2;
				this.subBlockSquares[channel] += squares;
				this.samplePeak = peak;
			}
			this.subBlockFill += take;
			offset += take;
			if (this.subBlockFill === this.subBlockFrames) {
				this.completeSubBlock();
			}
		}
	}

	private completeSubBlock(): void {
		let weightedPower = 0;
		for (let channel = 0; channel < this.channelCount; channel += 1) {
			// Sum only the channels actually encoded. Mono files have one channel, not two.
			weightedPower += this.subBlockSquares[channel] / this.subBlockFrames;
		}
		this.subBlockSquares = new Float64Array(this.channelCount);
		this.subBlockFill = 0;
		this.recentSubBlockPowers.push(weightedPower);
		if (this.recentSubBlockPowers.length > BLOCK_SUB_BLOCKS) {
			this.recentSubBlockPowers.shift();
		}
		if (this.recentSubBlockPowers.length === BLOCK_SUB_BLOCKS) {
			let sum = 0;
			for (const power of this.recentSubBlockPowers) sum += power;
			this.blockPowers.push(sum / BLOCK_SUB_BLOCKS);
		}
	}

	/** Gated integrated loudness in LUFS, or -Infinity when nothing passes the gates. */
	getIntegratedLoudness(): number {
		const aboveAbsolute = this.blockPowers.filter(
			(power) => powerToLufs(power) > ABSOLUTE_GATE_LUFS,
		);
		if (aboveAbsolute.length === 0) return Number.NEGATIVE_INFINITY;
		const ungatedMean =
			aboveAbsolute.reduce((sum, power) => sum + power, 0) / aboveAbsolute.length;
		const relativeGate = powerToLufs(ungatedMean) + RELATIVE_GATE_LU;
		const gated = aboveAbsolute.filter((power) => powerToLufs(power) > relativeGate);
		if (gated.length === 0) return Number.NEGATIVE_INFINITY;
		return powerToLufs(gated.reduce((sum, power) => sum + power, 0) / gated.length);
	}

	getSamplePeak(): number {
		return this.samplePeak;
	}
}

export function measureIntegratedLoudness(
	channels: ArrayLike<number>[],
	sampleRate: number,
): number {
	const meter = new LoudnessMeter(sampleRate, channels.length);
	meter.addPlanar(channels);
	return meter.getIntegratedLoudness();
}

/** Gain in dB that moves measured loudness to the target. Silence gets no gain. */
export function computeLoudnessGainDb(
	measuredLufs: number,
	targetLufs: number,
	maxGainDb = LOUDNESS_MAX_GAIN_DB,
): number {
	if (!Number.isFinite(measuredLufs) || !Number.isFinite(targetLufs)) return 0;
	return Math.min(maxGainDb, targetLufs - measuredLufs);
}

export function dbToLinear(db: number): number {
	return 10 ** (db / 20);
}

// A finer phase grid than the 4x BS.1770 baseline reduces under-reads
// for high frequencies. The limiter checks the original samples separately.
const TRUE_PEAK_OVERSAMPLING = 16;
const TRUE_PEAK_HALF_TAPS = 12;

function buildTruePeakKernels(): Float64Array[] {
	return Array.from({ length: TRUE_PEAK_OVERSAMPLING - 1 }, (_, step) => {
		const phase = (step + 1) / TRUE_PEAK_OVERSAMPLING;
		const kernel = new Float64Array(2 * TRUE_PEAK_HALF_TAPS);
		let sum = 0;
		for (let tap = 0; tap < kernel.length; tap += 1) {
			// Distance from the interpolated point to sample (frame + offset).
			const distance = phase - (tap - TRUE_PEAK_HALF_TAPS + 1);
			const x = Math.PI * distance;
			const sinc = distance === 0 ? 1 : Math.sin(x) / x;
			const window =
				0.42 +
				0.5 * Math.cos((Math.PI * distance) / TRUE_PEAK_HALF_TAPS) +
				0.08 * Math.cos((2 * Math.PI * distance) / TRUE_PEAK_HALF_TAPS);
			kernel[tap] = sinc * window;
			sum += kernel[tap];
		}
		for (let tap = 0; tap < kernel.length; tap += 1) kernel[tap] /= sum;
		return kernel;
	});
}

const TRUE_PEAK_KERNELS = buildTruePeakKernels();
const MAX_KERNEL_GAIN = Math.max(
	...TRUE_PEAK_KERNELS.map((kernel) =>
		kernel.reduce((sum, coefficient) => sum + Math.abs(coefficient), 0),
	),
);
// A gap can attenuate every sample in its kernel, including the opposite end.
const PEAK_CONTEXT_FRAMES = 2 * TRUE_PEAK_HALF_TAPS - 1;
const DEFAULT_LOOKAHEAD_MS = 5;

/**
 * Largest reconstructed magnitude between samples `frame` and `frame + 1`
 * (exclusive), before gain. Reconstruct both transitions between the
 * recording and the surrounding silence (including encoder padding).
 */
export function interSamplePeak(
	data: ArrayLike<number>,
	frame: number,
	window = new Float64Array(TRUE_PEAK_HALF_TAPS * 2),
): number {
	// Sanitize each tap just once for all phases.
	for (let tap = 0; tap < window.length; tap++) {
		const index = frame + tap - TRUE_PEAK_HALF_TAPS + 1;
		const sample = index >= 0 && index < data.length ? data[index] : 0;
		window[tap] = Number.isFinite(sample) ? sample : 0;
	}
	let peak = 0;
	for (const kernel of TRUE_PEAK_KERNELS) {
		let value = 0;
		for (let tap = 0; tap < kernel.length; tap++) value += window[tap] * kernel[tap];
		peak = Math.max(peak, Math.abs(value));
	}
	return peak;
}

/**
 * Applies a static gain followed by a zero-latency look-ahead peak limiter.
 * Peaks are detected on the oversampled signal (true peak), and the gain
 * envelope ramps down before them inside each buffer and releases smoothly
 * across buffers, so output stays at about the ceiling or below.
 */
export class LoudnessNormalizer {
	private readonly ceiling: number;
	private readonly attackStep: number;
	private readonly lookahead: number;
	private readonly releaseCoefficient: number;
	private envelope = 1;
	private history: Float32Array[] = [];

	/** Save just the next chunk's attack window and reconstruction support during measurement. */
	static lookaheadFrames(sampleRate: number, lookaheadMs = DEFAULT_LOOKAHEAD_MS): number {
		return Math.max(1, Math.round((sampleRate * lookaheadMs) / 1000)) + PEAK_CONTEXT_FRAMES;
	}

	constructor(
		sampleRate: number,
		private readonly gain: number,
		ceilingDb = LOUDNESS_TRUE_PEAK_CEILING_DBTP,
		lookaheadMs = DEFAULT_LOOKAHEAD_MS,
		releaseMs = 80,
	) {
		this.ceiling = dbToLinear(ceilingDb);
		this.lookahead = LoudnessNormalizer.lookaheadFrames(sampleRate, lookaheadMs);
		this.attackStep = 1 / (this.lookahead - PEAK_CONTEXT_FRAMES);
		this.releaseCoefficient = 1 - Math.exp(-1 / Math.max(1, (sampleRate * releaseMs) / 1000));
	}

	/** Keep true-peak reconstruction interruptible without changing its sample grid. */
	async processInBatches(
		channels: Float32Array[],
		next: Float32Array[] | undefined,
		cancelled: () => boolean,
	): Promise<void> {
		const frames = channels[0]?.length ?? 0;
		const batchFrames = 16384;
		const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
		let start = 0;
		while (start < frames && !cancelled()) {
			// Fold a short final tail into the last batch so internal boundaries always
			// have a full attack window before the following render chunk is needed.
			const end =
				frames - start <= batchFrames + this.lookahead ? frames : start + batchFrames;
			const batch = channels.map((channel) => channel.subarray(start, end));
			const future =
				end === frames
					? next
					: channels.map((channel) => channel.subarray(end, end + this.lookahead));
			this.processInPlace(batch, future);
			start = end;
			if (start < frames) {
				if (scheduler?.yield) await scheduler.yield();
				else await new Promise<void>((resolve) => setTimeout(resolve, 0));
			}
		}
	}

	processInPlace(channels: Float32Array[], next: Float32Array[] = []): void {
		const frameCount = channels[0]?.length ?? 0;
		if (frameCount === 0) return;
		const { ceiling, gain } = this;
		const past = this.history[0]?.length ?? 0;
		const length = past + frameCount + (next[0]?.length ?? 0);
		const required = new Float32Array(length).fill(1);
		// The absolute coefficient sum bounds every phase only when *all* taps are quiet.
		const threshold = ceiling / MAX_KERNEL_GAIN;
		const peakWindow = new Float64Array(TRUE_PEAK_HALF_TAPS * 2);

		for (const [index, channel] of channels.entries()) {
			const data = length === frameCount ? channel : new Float32Array(length);
			if (data !== channel) {
				if (past) data.set(this.history[index]);
				data.set(channel, past);
				if (next[index]) data.set(next[index], past + frameCount);
			}
			this.history[index] = data.slice(
				Math.max(0, past + frameCount - PEAK_CONTEXT_FRAMES),
				past + frameCount,
			);
			let scanned = 0;
			let lastLoud = Number.NEGATIVE_INFINITY;
			// Only the first batch starts in silence. Later batches already
			// include the preceding gap in their reconstruction history.
			for (let frame = past === 0 ? -1 : 0; frame < length; frame += 1) {
				const current = frame < 0 ? 0 : Math.abs(data[frame] * gain);
				while (scanned < length && scanned <= frame + TRUE_PEAK_HALF_TAPS) {
					if (Math.abs(data[scanned] * gain) > threshold) lastLoud = scanned;
					scanned += 1;
				}
				let gap = 0;
				if (lastLoud > frame - TRUE_PEAK_HALF_TAPS) {
					gap = interSamplePeak(data, frame, peakWindow) * Math.abs(gain);
				}
				const peak = Number.isFinite(current) ? current : 0;
				if (peak > ceiling) required[frame] = Math.min(required[frame], ceiling / peak);
				if (gap > ceiling) {
					// The reconstructed peak depends on every sample under the
					// interpolator, so all of them get at least this reduction.
					const ratio = ceiling / gap;
					const first = Math.max(0, frame - TRUE_PEAK_HALF_TAPS + 1);
					const last = Math.min(length - 1, frame + TRUE_PEAK_HALF_TAPS);
					for (let index = first; index <= last; index += 1) {
						if (ratio < required[index]) required[index] = ratio;
					}
				}
			}
		}

		// Backward pass: start reducing gain up to one look-ahead window early.
		let ramp = 1;
		for (let frame = length - 1; frame >= past; frame -= 1) {
			ramp = Math.min(required[frame], ramp + this.attackStep);
			required[frame] = ramp;
		}

		let envelope = this.envelope;
		for (let frame = 0; frame < frameCount; frame += 1) {
			envelope = Math.min(
				required[past + frame],
				envelope + (1 - envelope) * this.releaseCoefficient,
			);
			const frameGain = gain * envelope;
			for (const data of channels) {
				const value = data[frame] * frameGain;
				data[frame] = Number.isFinite(value)
					? Math.max(-ceiling, Math.min(ceiling, value))
					: 0;
			}
		}
		this.envelope = envelope;
	}
}
