import { getRenderableVideoUrl } from "@/lib/assetPath";

// One background decoder at a time; never seek the editor's playback element.
let queue: Promise<unknown> = Promise.resolve();
const frames = new Map<string, string>();
const MAX_CACHED_FRAMES = 256;
const HOVER_SAMPLE_FRACTIONS = [0.08, 0.29, 0.5, 0.71, 0.92];
const hoverSampleTimes = new Map<string, number[]>();

type CachedFrame = { timeMs: number; image: string };

export function peekFilmstripFrames(path: string, includeOpening = false): CachedFrame[] {
	const prefix = `${path}:`;
	const matching: CachedFrame[] = [];
	for (const [key, image] of frames) {
		if (!key.startsWith(prefix)) continue;
		const time = key.slice(prefix.length);
		if (/^\d+$/.test(time) && (includeOpening || Number(time) > 0))
			matching.push({ timeMs: Number(time), image });
	}
	return matching.sort((left, right) => left.timeMs - right.timeMs);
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
	await decodeFilmstrip(path, "hover", signal, durationMs);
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

export function extractFilmstrip(
	path: string,
	times: number[],
	signal: AbortSignal,
): Promise<string[]> {
	return decodeFilmstrip(path, times, signal);
}

export async function extractFilmstripPoster(
	path: string,
	signal: AbortSignal,
	durationMs?: number,
): Promise<string | undefined> {
	const [image] = await decodeFilmstrip(path, "midpoint", signal, durationMs);
	return image;
}

function decodeFilmstrip(
	path: string,
	request: number[] | "midpoint" | "hover",
	signal: AbortSignal,
	durationMs?: number,
): Promise<string[]> {
	const cacheKey = (timeMs: number) => `${path}:${Math.round(timeMs)}`;
	const job = queue.then(async () => {
		if (signal.aborted) return [];
		if (request === "midpoint") {
			// A timeline job may have provided a usable frame while this was queued.
			const cached = peekFilmstripPoster(path, durationMs);
			if (cached) return [cached];
		} else if (request === "hover") {
			const cached = peekFilmstripHover(path, durationMs);
			if (!cached.needsSamples) return cached.images;
			// Static footage can have a fully cached strip but only one distinct image.
			const sampled = hoverSampleTimes
				.get(path)
				?.map((timeMs) => frames.get(cacheKey(timeMs)));
			if (sampled?.every((frame) => frame !== undefined)) return sampled;
		} else {
			const cached = request.map((timeMs) => frames.get(cacheKey(timeMs)));
			if (cached.every((frame) => frame !== undefined)) return cached;
		}
		const url = await getRenderableVideoUrl(path);
		if (signal.aborted) return [];
		const video = document.createElement("video");
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		video.crossOrigin = "anonymous";
		const canvas = document.createElement("canvas");
		canvas.width = 160;
		canvas.height = 90;
		const context = canvas.getContext("2d");
		if (!context) return [];
		try {
			const loaded = waitForVideo(video, "loadeddata", signal);
			video.src = url;
			await loaded;
			const lengthMs = video.duration * 1000;
			if (typeof request === "string" && (!Number.isFinite(lengthMs) || lengthMs <= 0))
				return [];
			const times =
				request === "midpoint"
					? [lengthMs / 2]
					: request === "hover"
						? HOVER_SAMPLE_FRACTIONS.map((fraction) => fraction * lengthMs)
						: request;
			const result: string[] = [];
			for (let index = 0; index < times.length; index++) {
				if (signal.aborted) return [];
				const key = cacheKey(times[index]);
				const cached = frames.get(key);
				if (cached) {
					result.push(cached);
					continue;
				}
				const time = Math.max(0, Math.min(times[index] / 1000, video.duration - 0.001));
				if (Math.abs(video.currentTime - time) > 0.0001) {
					const sought = waitForVideo(video, "seeked", signal);
					video.currentTime = time;
					await sought;
				}
				if (signal.aborted) return [];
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
				const frame = canvas.toDataURL("image/jpeg", 0.7);
				frames.set(key, frame);
				if (frames.size > MAX_CACHED_FRAMES) frames.delete(frames.keys().next().value!);
				result.push(frame);
			}
			if (request === "hover") {
				hoverSampleTimes.set(path, times);
				if (hoverSampleTimes.size > 32)
					hoverSampleTimes.delete(hoverSampleTimes.keys().next().value!);
			}
			return result;
		} finally {
			video.pause();
			video.removeAttribute("src");
			video.load();
		}
	});
	queue = job.catch(() => undefined);
	return job;
}
