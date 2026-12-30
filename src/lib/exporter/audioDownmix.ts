const MINUS_3_DB = Math.SQRT1_2;

/**
 * Folds multichannel audio into stereo so nothing outside the first two
 * channels is lost. Channel order follows Web Audio (L, R, C, LFE, SL, SR, ...):
 * quad and 5.1 use the Web Audio speaker down-mix; other layouts send the
 * center to both sides and the remaining channels alternately to left and
 * right at -3 dB. The LFE channel is dropped, as in the Web Audio 5.1 down-mix.
 * Mono and stereo come back unchanged.
 */
export function downmixToStereo(channels: Float32Array[]): Float32Array[] {
	const count = channels.length;
	if (count <= 2) return channels;
	const frames = channels[0].length;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);

	if (count === 4) {
		const [l, r, sl, sr] = channels;
		for (let index = 0; index < frames; index += 1) {
			left[index] = 0.5 * (l[index] + sl[index]);
			right[index] = 0.5 * (r[index] + sr[index]);
		}
		return [left, right];
	}

	left.set(channels[0]);
	right.set(channels[1]);
	const center = channels[2];
	for (let index = 0; index < frames; index += 1) {
		left[index] += MINUS_3_DB * center[index];
		right[index] += MINUS_3_DB * center[index];
	}
	// From six channels on, the fourth one is the LFE.
	const firstSurround = count >= 6 ? 4 : 3;
	for (let channel = firstSurround; channel < count; channel += 1) {
		const target = (channel - firstSurround) % 2 === 0 ? left : right;
		const data = channels[channel];
		for (let index = 0; index < frames; index += 1) {
			target[index] += MINUS_3_DB * data[index];
		}
	}
	return [left, right];
}
