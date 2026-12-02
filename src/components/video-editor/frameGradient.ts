import { type CustomGradient, MAX_GRADIENT_COLORS } from "./customGradients";

const SAMPLE_WIDTH = 48;
const SAMPLE_HEIGHT = 27;
const MIN_COLOR_SHARE = 0.03;
const MIN_COLOR_DISTANCE = 48;

const toHex = (value: number) => Math.round(value).toString(16).padStart(2, "0");
const colorDistance = (a: number[], b: number[]) =>
	Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Finds the dominant colors of RGBA pixels. Similar shades merge into the most common
 * one, and colors covering under 3% of the frame are ignored. Returns `#rrggbb` strings.
 */
export function extractFramePalette(
	pixels: Uint8ClampedArray,
	maxColors = MAX_GRADIENT_COLORS,
): string[] {
	const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
	let total = 0;
	for (let i = 0; i + 3 < pixels.length; i += 4) {
		if (pixels[i + 3] < 128) continue;
		const key = ((pixels[i] >> 4) << 8) | ((pixels[i + 1] >> 4) << 4) | (pixels[i + 2] >> 4);
		const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
		bucket.count++;
		bucket.r += pixels[i];
		bucket.g += pixels[i + 1];
		bucket.b += pixels[i + 2];
		buckets.set(key, bucket);
		total++;
	}
	if (!total) return [];
	const chosen: number[][] = [];
	const ranked = [...buckets.values()].sort((a, b) => b.count - a.count);
	for (const bucket of ranked) {
		if (chosen.length >= maxColors) break;
		if (chosen.length && bucket.count / total < MIN_COLOR_SHARE) break;
		const color = [bucket.r / bucket.count, bucket.g / bucket.count, bucket.b / bucket.count];
		if (chosen.every((other) => colorDistance(color, other) >= MIN_COLOR_DISTANCE))
			chosen.push(color);
	}
	return chosen.map(([r, g, b]) => `#${toHex(r)}${toHex(g)}${toHex(b)}`);
}

const mixWithWhite = (hex: string, amount: number) => {
	const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
	return `#${channels.map((c) => toHex(c + (255 - c) * amount)).join("")}`;
};

/**
 * Builds a gradient from a palette: a random angle and a random 2 to 5 color subset in a
 * random order. A one-color palette gets a lighter partner. Null when the palette is empty.
 */
export function randomFrameGradient(
	palette: string[],
	random: () => number = Math.random,
): CustomGradient | null {
	if (!palette.length) return null;
	const colors =
		palette.length === 1 ? [palette[0], mixWithWhite(palette[0], 0.4)] : [...palette];
	for (let i = colors.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[colors[i], colors[j]] = [colors[j], colors[i]];
	}
	const count = 2 + Math.floor(random() * (colors.length - 1));
	return { angle: Math.floor(random() * 360), colors: colors.slice(0, count) };
}

/** Reads the current frame of a video downscaled. Null when no frame is ready or the canvas is tainted. */
export function sampleVideoFrame(video: HTMLVideoElement | null): Uint8ClampedArray | null {
	if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
	const canvas = document.createElement("canvas");
	canvas.width = SAMPLE_WIDTH;
	canvas.height = SAMPLE_HEIGHT;
	const context = canvas.getContext("2d", { willReadFrequently: true });
	if (!context) return null;
	try {
		context.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
		return context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
	} catch {
		// A cross-origin video taints the canvas and getImageData throws a SecurityError.
		return null;
	}
}
