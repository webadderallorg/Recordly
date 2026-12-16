/** Normalize in place after peak extraction, before handing the result to the UI. */
export function normalizeWaveform(peaks: Float32Array): void {
	// Limit the effect of isolated spikes. Sparse signals can have a silent
	// 99.5th percentile, so retain the original absolute-maximum fallback.
	const sorted = peaks.slice().sort();
	const scale = sorted[Math.floor(sorted.length * 0.995)] || sorted[sorted.length - 1];
	if (!(scale > 0)) return;

	for (let i = 0; i < peaks.length; i++) {
		peaks[i] = Math.min(1, peaks[i] / scale);
	}
}
