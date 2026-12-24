// Shared by the video shader and the settings panel's DOM displacement map.
export function waterRippleWave(size: number, progress: number, strength: number) {
	const radius = size * 2.35 * (1 - progress ** 1.5);
	return {
		radius,
		width: Math.max(1, size * 0.8),
		strength: strength * progress * Math.min(size * 0.19, radius * 0.4),
	};
}

// Radial sampling offset per unit of delta, matching both shader variants.
export function rippleDisplacement(distance: number, wave: ReturnType<typeof waterRippleWave>) {
	const t = (distance - wave.radius) / wave.width;
	const a = Math.abs(t);
	if (a >= 1) return 0;
	const envelope = 1 - a * a * (3 - 2 * a);
	return (Math.sin(4.5 * t) * envelope * wave.strength) / Math.max(distance, 0.25 * wave.width);
}
