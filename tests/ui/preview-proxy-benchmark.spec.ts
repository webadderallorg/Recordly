import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import type { StreamTargetChunk } from "mediabunny";

// Opt in: FFMPEG_BIN=ffmpeg RECORDLY_PROXY_BENCH=1 npm run test:ui -- preview-proxy-benchmark --workers=1
// Measure paused decoding, not file I/O, pointer handling, canvas uploads or full-app FPS.
// Machine-dependent latencies are reported, never a pass/fail threshold.
test.skip(process.env.RECORDLY_PROXY_BENCH !== "1", "Requires an H.264-capable browser and FFmpeg");

test("compare the same paused seeks before and after the proxy worker", async ({ page }, info) => {
	test.setTimeout(180_000);
	const ffmpeg = process.env.FFMPEG_BIN || createRequire(import.meta.url)("ffmpeg-static");
	const path = info.outputPath("original.mp4");
	execFileSync(ffmpeg, [
		"-nostdin",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=2560x1440:rate=30:duration=6",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:sample_rate=48000:duration=6",
		"-c:v",
		"libx264",
		"-threads",
		"4",
		"-preset",
		"veryfast",
		"-g",
		"120",
		"-sc_threshold",
		"0",
		"-c:a",
		"aac",
		"-movflags",
		"+faststart",
		path,
	]);
	await page.route("**/benchmark.html", (route) =>
		route.fulfill({ contentType: "text/html", body: "<body></body>" }),
	);
	await page.route("**/original.mp4", (route) =>
		route.fulfill({ contentType: "video/mp4", path }),
	);
	await page.goto("/benchmark.html");
	const result = await page.evaluate(async () => {
		const transportPath = "/src/components/video-editor/videoPlayback/clipPlayback.ts";
		const workerPath = "/src/lib/preview-proxy/transcode.ts";
		const {
			createClipPlayback,
		}: typeof import("../../src/components/video-editor/videoPlayback/clipPlayback") =
			await import(transportPath);
		const { transcodePreviewProxy }: typeof import("../../src/lib/preview-proxy/transcode") =
			await import(workerPath);
		const source = await (await fetch("/original.mp4")).blob();
		// In-memory fixture sink only. The app streams these positional writes to disk.
		const chunks: StreamTargetChunk[] = [];
		const start = performance.now();
		const metadata = await transcodePreviewProxy({
			source,
			signal: new AbortController().signal,
			target: new WritableStream({
				write(chunk) {
					chunks.push(chunk);
				},
			}),
		});
		const transcodeMs = performance.now() - start;
		const bytes = new Uint8Array(
			Math.max(...chunks.map((c) => c.position + c.data.byteLength)),
		);
		for (const { position, data } of chunks) bytes.set(data, position);
		const proxy = new Blob([bytes], { type: "video/mp4" });
		const audio = new AudioContext();
		const audioDuration = (await audio.decodeAudioData(await proxy.arrayBuffer())).duration;
		await audio.close();
		const open = async (blob: Blob) => {
			const video = document.createElement("video");
			video.width = 480;
			video.muted = true;
			document.body.append(video);
			await new Promise<void>((resolve, reject) => {
				video.onloadeddata = () => resolve();
				video.onerror = () => reject(new Error(video.error?.message));
				video.src = URL.createObjectURL(blob);
			});
			const playback = createClipPlayback({
				video,
				getClips: () => [{ id: "fixture", startMs: 0, endMs: 6000, speed: 1 }],
				onTime: () => undefined,
				onPlaying: () => undefined,
				onError: (e) => {
					throw e;
				},
			});
			const seek = async (seconds: number) => {
				const begin = performance.now();
				const at = await new Promise<number>((resolve) => {
					video.onseeked = () => resolve(performance.now());
					playback.seek(seconds);
				});
				const frame = new VideoFrame(video);
				const drift = Math.abs(frame.timestamp / 1e6 - seconds);
				frame.close();
				if (video.seeking || video.readyState < 2 || drift > 1 / 30 + 1e-6)
					throw new Error("Missing frame at " + seconds);
				return at - begin;
			};
			await seek(1.25);
			return {
				seek,
				width: video.videoWidth,
				height: video.videoHeight,
				duration: video.duration,
				size: blob.size,
			};
		};
		const original = await open(source),
			preview = await open(proxy);
		const trace = [5.7, 1.9, 3.8, 0.2, 2.4, 4.2, 1.1, 3.2, 5.1, 0.8, 2.8, 4.9];
		const measure = async (input: typeof original) => {
			const samples: number[] = [];
			for (const time of trace) samples.push(await input.seek(time));
			return samples;
		};
		// Reverse order for the second pass to reduce warm-up bias.
		const sourceSamples = await measure(original);
		const proxySamples = await measure(preview);
		proxySamples.push(...(await measure(preview)));
		sourceSamples.push(...(await measure(original)));
		function summarize({ width, height, duration, size }: typeof original, samples: number[]) {
			samples.sort((x, y) => x - y);
			const mid = samples.length / 2;
			return {
				width,
				height,
				duration,
				size,
				count: samples.length,
				medianMs: Number(((samples[mid - 1] + samples[mid]) / 2).toFixed(1)),
				p95Ms: Number(samples[Math.ceil(samples.length * 0.95) - 1].toFixed(1)),
			};
		}
		return {
			metadata,
			audioDuration,
			transcodeMs: Math.round(transcodeMs),
			original: summarize(original, sourceSamples),
			proxy: summarize(preview, proxySamples),
		};
	});
	console.log("Paused seek → seeked", result);
	expect(Math.abs(result.original.duration - result.audioDuration)).toBeLessThan(1 / 30);
	expect(result.metadata).toMatchObject({ width: 2560, height: 1440 });
	expect(result.original).toMatchObject({ width: 2560, height: 1440 });
	expect(result.proxy).toMatchObject({ width: 2560, height: 1440 });
	expect(Math.abs(result.original.duration - result.proxy.duration)).toBeLessThan(1 / 30);
});
