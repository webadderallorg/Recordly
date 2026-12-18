import { getRenderableVideoUrl } from "@/lib/assetPath";
import { decodeInWorker } from "./filmstripWorker";
import { FRAME_HEIGHT, FRAME_QUALITY, FRAME_WIDTH, readFrame } from "./frameEncoding";

// One background decoder at a time; never seek the editor's playback element.
let queue: Promise<unknown> = Promise.resolve();
const frames = new Map<string, string>();
const MAX_CACHED_FRAMES = 256;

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
	toleranceMs?: number;
}

export function extractFilmstrip(
	path: string,
	times: number[],
	signal: AbortSignal,
	{ onFrame, toleranceMs = 0 }: FilmstripOptions = {},
): Promise<string[]> {
	if (signal.aborted || times.length === 0) return Promise.resolve([]);
	// Never serve a broad representative sample to a precise query at the same time.
	const keys = times.map((time) => JSON.stringify([path, Math.round(time), toleranceMs]));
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
		frames.set(keys[index], frame);
		if (frames.size > MAX_CACHED_FRAMES) frames.delete(frames.keys().next().value!);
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
				{ url, times: missing.map((index) => times[index]), toleranceMs },
				signal,
				(slot, frame) => emit(missing[slot], frame),
			).catch(() => {
				// Worker creation can fail under a restrictive CSP. Keep the native fallback.
			});
		}
		if (signal.aborted) return [];
		const remaining = missing.filter((index) => !result[index]);
		if (remaining.length) await decodeWithVideo(url, times, remaining, signal, emit);
		return signal.aborted ? [] : result;
	});
	queue = job.catch(() => undefined);
	return job;
}

async function decodeWithVideo(
	url: string,
	times: number[],
	remaining: number[],
	signal: AbortSignal,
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
		for (const index of remaining) {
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
