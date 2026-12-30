import { getRenderableVideoUrl } from "@/lib/assetPath";
import { decodeInWorker } from "./filmstripWorker";
import { FRAME_HEIGHT, FRAME_QUALITY, FRAME_WIDTH, readFrame } from "./frameEncoding";

// One background decoder at a time; never seek the editor's playback element.
let queue: Promise<unknown> = Promise.resolve();
const frames = new Map<string, string>();
const MAX_CACHED_FRAMES = 256;
const HOVER_SAMPLE_FRACTIONS = [0.08, 0.29, 0.5, 0.71, 0.92];
const hoverSampleTimes = new Map<string, number[]>();

function frameKey(path: string, timeMs: number, toleranceMs = 0) {
	return JSON.stringify([path, Math.round(timeMs), toleranceMs]);
}

function cacheFrame(key: string, frame: string) {
	frames.set(key, frame);
	if (frames.size > MAX_CACHED_FRAMES) frames.delete(frames.keys().next().value!);
}

type CachedFrame = { timeMs: number; image: string };

export function peekFilmstripFrames(path: string, includeOpening = false): CachedFrame[] {
	const prefix = JSON.stringify([path]).slice(0, -1) + ",";
	const matching = new Map<number, { image: string; tolerance: number }>();
	for (const [key, image] of frames) {
		if (!key.startsWith(prefix)) continue;
		const [, timeMs, tolerance] = JSON.parse(key) as [string, number, number];
		if (!includeOpening && timeMs <= 0) continue;
		const existing = matching.get(timeMs);
		if (!existing || tolerance < existing.tolerance) matching.set(timeMs, { image, tolerance });
	}
	return Array.from(matching, ([timeMs, { image }]) => ({ timeMs, image })).sort(
		(left, right) => left.timeMs - right.timeMs,
	);
}

export function peekFilmstripPoster(path: string, durationMs?: number): string | undefined {
	const matching = peekFilmstripFrames(path);
	if (!matching.length) return undefined;
	if (durationMs && Number.isFinite(durationMs)) {
		const midpoint = durationMs / 2;
		// If only the opening/credits are cached, let the decoder sample the middle.
		return matching
			.filter(({ timeMs }) => Math.abs(timeMs - midpoint) <= durationMs / 4)
			.sort(
				(left, right) =>
					Math.abs(left.timeMs - midpoint) - Math.abs(right.timeMs - midpoint),
			)[0]?.image;
	}
	return matching[Math.floor(matching.length / 2)]?.image;
}

export function peekFilmstripHover(path: string, durationMs?: number) {
	const cached = peekFilmstripFrames(path, true);
	const images = [...new Set(cached.map(({ image }) => image))];
	const spansClip =
		!durationMs ||
		(cached[0]?.timeMs <= durationMs * 0.2 &&
			cached[cached.length - 1]?.timeMs >= durationMs * 0.8);
	// A zoomed timeline can have many frames, but only from a tiny part of the clip.
	return { images, needsSamples: images.length < 2 || !spansClip };
}

export async function extractFilmstripHover(
	path: string,
	signal: AbortSignal,
	durationMs?: number,
) {
	await decodeProxyPreview(path, "hover", signal, durationMs);
	return signal.aborted ? [] : peekFilmstripHover(path, durationMs).images;
}

function waitForVideo(video: HTMLVideoElement, event: string, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			clearTimeout(timeout);
			video.removeEventListener(event, ready);
			video.removeEventListener("error", failed);
			signal.removeEventListener("abort", failed);
		};
		const ready = () => {
			cleanup();
			resolve();
		};
		const failed = () => {
			cleanup();
			reject(new Error("Frame extraction cancelled or unavailable"));
		};
		const timeout = setTimeout(failed, 8000);
		video.addEventListener(event, ready, { once: true });
		video.addEventListener("error", failed, { once: true });
		signal.addEventListener("abort", failed, { once: true });
		if (signal.aborted) failed();
	});
}

interface FilmstripOptions {
	onFrame?: (index: number, frame: string) => void;
	toleranceMs?: number | number[];
}

export function extractFilmstrip(
	path: string,
	times: number[],
	signal: AbortSignal,
	{ onFrame, toleranceMs = 0 }: FilmstripOptions = {},
): Promise<string[]> {
	if (signal.aborted || times.length === 0) return Promise.resolve([]);
	// Never serve a broad representative sample to a precise query at the same time.
	const toleranceAt = (index: number) =>
		Array.isArray(toleranceMs) ? (toleranceMs[index] ?? 0) : toleranceMs;
	const keys = times.map((time, index) => frameKey(path, time, toleranceAt(index)));
	const result = new Array<string>(times.length);
	const readMissing = () => {
		const missing: number[] = [];
		for (let index = 0; index < keys.length; index++) {
			if (result[index]) continue;
			const hit = frames.get(keys[index]);
			if (hit) {
				result[index] = hit;
				onFrame?.(index, hit);
			} else missing.push(index);
		}
		return missing;
	};
	const emit = (index: number, frame: string) => {
		if (signal.aborted) return;
		result[index] = frame;
		cacheFrame(keys[index], frame);
		onFrame?.(index, frame);
	};
	// Paint cache hits immediately, even while another clip owns the decoder.
	if (!readMissing().length) return Promise.resolve(result);
	const job = queue.then(async () => {
		if (signal.aborted) return [];
		const missing = readMissing();
		if (missing.length === 0) return result;
		const url = await getRenderableVideoUrl(path);
		if (signal.aborted) return [];
		if (missing.length > 1) {
			await decodeInWorker(
				{
					url,
					times: missing.map((index) => times[index]),
					toleranceMs: Array.isArray(toleranceMs)
						? missing.map(toleranceAt)
						: toleranceMs,
				},
				signal,
				(slot, frame) => emit(missing[slot], frame),
			).catch(() => {
				// Worker creation can fail under a restrictive CSP. Keep the native fallback.
			});
		}
		if (signal.aborted) return [];
		const remaining = missing.filter((index) => !result[index]);
		if (remaining.length)
			await decodeWithVideo(url, signal, () => ({ times, indices: remaining }), emit);
		return signal.aborted ? [] : result;
	});
	queue = job.catch(() => undefined);
	return job;
}

export async function extractFilmstripPoster(
	path: string,
	signal: AbortSignal,
	durationMs?: number,
): Promise<string | undefined> {
	const [image] = await decodeProxyPreview(path, "midpoint", signal, durationMs);
	return image;
}

function decodeProxyPreview(
	path: string,
	request: "midpoint" | "hover",
	signal: AbortSignal,
	durationMs?: number,
): Promise<string[]> {
	const job = queue.then(async () => {
		if (signal.aborted) return [];
		if (request === "midpoint") {
			const cached = peekFilmstripPoster(path, durationMs);
			if (cached) return [cached];
		} else {
			const cached = peekFilmstripHover(path, durationMs);
			if (!cached.needsSamples) return cached.images;
			// Static footage can have five cached samples with only one distinct image.
			const sampled = hoverSampleTimes
				.get(path)
				?.map((time) => frames.get(frameKey(path, time)));
			if (sampled?.every((frame) => frame !== undefined)) return sampled;
		}

		const url = await getRenderableVideoUrl(path);
		if (signal.aborted) return [];
		const result: string[] = [];
		let times: number[] = [];
		await decodeWithVideo(
			url,
			signal,
			(length) => {
				if (Number.isFinite(length) && length > 0) {
					times =
						request === "midpoint"
							? [length / 2]
							: HOVER_SAMPLE_FRACTIONS.map((fraction) => fraction * length);
				}
				const indices = times.flatMap((time, index) => {
					const hit = frames.get(frameKey(path, time));
					if (!hit) return [index];
					result[index] = hit;
					return [];
				});
				return { times, indices };
			},
			(index, frame) => {
				if (signal.aborted) return;
				cacheFrame(frameKey(path, times[index]), frame);
				result[index] = frame;
			},
		);
		if (signal.aborted) return [];
		if (request === "hover" && times.length && times.every((_, index) => result[index])) {
			hoverSampleTimes.set(path, times);
			if (hoverSampleTimes.size > 32)
				hoverSampleTimes.delete(hoverSampleTimes.keys().next().value!);
		}
		return result;
	});
	queue = job.catch(() => undefined);
	return job;
}

async function decodeWithVideo(
	url: string,
	signal: AbortSignal,
	getSamples: (durationMs: number) => { times: number[]; indices: number[] },
	emit: (index: number, frame: string) => void,
) {
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "auto";
	video.crossOrigin = "anonymous";
	const canvas = document.createElement("canvas");
	canvas.width = FRAME_WIDTH;
	canvas.height = FRAME_HEIGHT;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Frame canvas unavailable");
	try {
		const loaded = waitForVideo(video, "loadeddata", signal);
		video.src = url;
		await loaded;
		const { times, indices } = getSamples(video.duration * 1000);
		for (const index of indices) {
			if (signal.aborted) return;
			const time = Math.max(0, Math.min(times[index] / 1000, video.duration - 0.001));
			if (Math.abs(video.currentTime - time) > 0.0001) {
				const sought = waitForVideo(video, "seeked", signal);
				video.currentTime = time;
				await sought;
			}
			// Some non-seekable sources silently reset to zero; don't show misleading copies.
			if (Math.abs(video.currentTime - time) > 0.12)
				throw new Error("Source does not support accurate seeking");
			const scale = Math.max(
				canvas.width / video.videoWidth,
				canvas.height / video.videoHeight,
			);
			const width = video.videoWidth * scale;
			const height = video.videoHeight * scale;
			context.drawImage(
				video,
				(canvas.width - width) / 2,
				(canvas.height - height) / 2,
				width,
				height,
			);
			const blob = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob(resolve, "image/jpeg", FRAME_QUALITY),
			);
			if (!blob) throw new Error("Frame encoding failed");
			emit(index, await readFrame(blob));
		}
	} finally {
		video.pause();
		video.removeAttribute("src");
		video.load();
	}
}
