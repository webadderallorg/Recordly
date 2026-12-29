import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { METAL_FRAME_FLOATS } from "../../../../src/shared/metalFrame";
import { supportsMetalLayout } from "./metal";
import type { NativeStaticLayoutExportOptions } from "./types";

vi.mock("electron", () => ({
	app: { getAppPath: () => process.cwd(), getPath: () => os.tmpdir() },
}));
vi.mock("../../ffmpeg/binary", () => ({ getFfprobeBinaryPath: () => "ffprobe" }));

const options: NativeStaticLayoutExportOptions = {
	inputPath: path.resolve("tests/ui/fixtures/filmstrip.mp4"),
	width: 640,
	height: 360,
	contentWidth: 512,
	contentHeight: 288,
	offsetX: 64,
	offsetY: 36,
	frameRate: 30,
	durationSec: 3,
	bitrate: 2500000,
	encodingMode: "balanced",
	backgroundColor: "#ff0000",
	zoomTelemetry: Array.from({ length: 90 }, (_, i) => ({
		timeMs: (i * 1000) / 30,
		...(i < 45 ? { scale: 1, x: 0, y: 0 } : { scale: 2, x: -320, y: -180 }),
	})),
};

it("only accepts layouts that Metal can reproduce in full", () => {
	expect(supportsMetalLayout(options)).toBe(true);
	expect(supportsMetalLayout({ ...options, zoomTelemetry: undefined })).toBe(true);
	for (const change of [
		{ backgroundImagePath: "image.png" },
		{ backgroundColor: "transparent" },
		{ shadowIntensity: 0.1 },
		{ borderRadius: 4 },
		{ sourceCropWidth: 100 },
		{ webcamInputPath: "camera.mp4" },
		{ cursorTelemetry: [{ timeMs: 0, cx: 0, cy: 0 }] },
		{ zoomTelemetry: options.zoomTelemetry?.slice(1) },
		{
			timelineSegments: [
				{
					sourceStartMs: 10,
					sourceEndMs: 100,
					outputStartMs: 0,
					outputEndMs: 90,
					speed: 1,
				},
			],
		},
	])
		expect(supportsMetalLayout({ ...options, ...change })).toBe(false);
});

// Explicit hardware smoke test. Build the helper and provide ffmpeg and ffprobe on PATH.
it.runIf(
	process.platform === "darwin" &&
		process.arch === "arm64" &&
		process.env.RECORDLY_METAL_EXPORT === "1",
)(
	"renders padded, webcam and zoomed frames through Metal and validates the MP4",
	async () => {
		const { exportNativeStaticLayoutVideo } = await import("./staticLayout");
		const sessionId = "recordly-metal-test-" + randomUUID();
		const progress = vi.fn();
		// Red must come from the wallpaper, even with a black fallback color.
		const png = execFileSync("ffmpeg", [
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=red:s=640x360",
			"-frames:v",
			"1",
			"-c:v",
			"png",
			"-f",
			"image2pipe",
			"-",
		]);

		const metalFrames = new Float32Array(90 * METAL_FRAME_FLOATS);
		for (let i = 0; i < 90; i++) {
			const offset = i * METAL_FRAME_FLOATS;
			metalFrames.set(i < 45 ? [64, 36, 512, 288] : [-192, -108, 1024, 576], offset);
			// Put a square webcam over the red padding for half a second.
			if (i >= 30 && i < 45)
				metalFrames.set([0, 0, 96, 96, 0, 2, i >= 39 ? 12 : 0], offset + 12);
			// A zoom shutter crossing the top-left edge must blur the mask too.
			if (i >= 21 && i < 30) metalFrames.set([320, 180, 0.4], offset + 4);
		}
		const result = await exportNativeStaticLayoutVideo(
			"ffmpeg",
			{
				...options,
				sessionId,
				backgroundColor: "#000000",
				metalWallpaper: "data:image/png;base64," + png.toString("base64"),
				zoomTelemetry: undefined,
				webcamInputPath: options.inputPath,
				metalFrames,
			},
			progress,
		);
		try {
			expect(result.metrics.chunks[0]?.backend).toBe("macos-metal-compositor");
			expect(progress).toHaveBeenCalledWith(
				expect.objectContaining({ sessionId, totalFrames: 90 }),
			);
			const sample = (seconds: string) =>
				execFileSync("ffmpeg", [
					"-v",
					"error",
					"-ss",
					seconds,
					"-i",
					result.outputPath,
					"-frames:v",
					"1",
					"-vf",
					"crop=8:8:4:4,scale=1:1",
					"-pix_fmt",
					"rgb24",
					"-f",
					"rawvideo",
					"-",
				]);
			const [r, g, b] = sample("0.5");
			expect(r).toBeGreaterThan(245);
			expect(Math.max(g, b)).toBeLessThan(10);
			expect(sample("0.8")[0]).toBeLessThan(245);
			expect(sample("1.2")[0]).toBeLessThan(200);
			expect(sample("1.4")[0]).toBeGreaterThan(sample("1.2")[0]);
			expect(sample("2")[0]).toBeLessThan(200);
		} finally {
			await rm(result.outputPath, { force: true });
		}
	},
	30000,
);

it.runIf(
	process.platform === "darwin" &&
		process.arch === "arm64" &&
		process.env.RECORDLY_METAL_EXPORT === "1",
)(
	"holds a source frame until the next presentation time when converting 20 to 30 fps",
	async () => {
		const { exportNativeStaticLayoutVideo } = await import("./staticLayout");
		const sessionId = "recordly-metal-timing-" + randomUUID();
		const inputPath = path.join(os.tmpdir(), sessionId + "-input.mp4");
		let outputPath: string | undefined;
		try {
			execFileSync("ffmpeg", [
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=black:s=640x360:r=20:d=1,drawbox=c=white:t=fill:enable='gte(n,1)'",
				"-c:v",
				"libx264",
				"-bf",
				"0",
				inputPath,
			]);
			const metalFrames = new Float32Array(30 * METAL_FRAME_FLOATS);
			for (let i = 0; i < 30; i++) {
				metalFrames.set([64, 36, 512, 288], i * METAL_FRAME_FLOATS);
			}
			const result = await exportNativeStaticLayoutVideo(
				"ffmpeg",
				{
					...options,
					inputPath,
					sessionId,
					durationSec: 1,
					zoomTelemetry: undefined,
					metalFrames,
				},
				vi.fn(),
			);
			outputPath = result.outputPath;
			expect(result.metrics.chunks[0]?.backend).toBe("macos-metal-compositor");
			const pixels = execFileSync("ffmpeg", [
				"-v",
				"error",
				"-i",
				outputPath,
				"-frames:v",
				"3",
				"-vf",
				"crop=32:32,scale=1:1",
				"-pix_fmt",
				"gray",
				"-f",
				"rawvideo",
				"-",
			]);
			expect(pixels).toHaveLength(3);
			expect(pixels[0]).toBeLessThan(10);
			expect(pixels[1]).toBeLessThan(10);
			expect(pixels[2]).toBeGreaterThan(245);
		} finally {
			await rm(inputPath, { force: true });
			if (outputPath) await rm(outputPath, { force: true });
		}
	},
	30000,
);

it.runIf(
	process.platform === "darwin" &&
		process.arch === "arm64" &&
		process.env.RECORDLY_METAL_EXPORT === "1",
)(
	"rewinds the screen independently of a looping webcam and leaves gaps empty",
	async () => {
		const { exportNativeStaticLayoutVideo } = await import("./staticLayout");
		const sessionId = "recordly-metal-loop-" + randomUUID();
		const inputPath = path.join(os.tmpdir(), sessionId + ".mp4");
		let outputPath: string | undefined;
		try {
			execFileSync("ffmpeg", [
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=black:s=640x360:r=30:d=1,drawbox=c=white:t=fill:enable='gte(n,15)'",
				"-c:v",
				"libx264",
				inputPath,
			]);
			const metalFrames = new Float32Array(60 * METAL_FRAME_FLOATS);
			for (let i = 0; i < 60; i++) {
				if (i >= 45) continue;
				const offset = i * METAL_FRAME_FLOATS;
				metalFrames.set([0, 0, 640, 360], offset);
				metalFrames.set([0, 0, 128, 128, 0, 2], offset + 12);
				// Screen starts in the white half and cuts back to black at 0.5s.
				metalFrames.set([0, i < 15 ? 0.5 + i / 30 : (i - 15) / 30, 1, 1], offset + 52);
			}
			const result = await exportNativeStaticLayoutVideo(
				"ffmpeg",
				{
					...options,
					inputPath,
					webcamInputPath: inputPath,
					sessionId,
					durationSec: 2,
					zoomTelemetry: undefined,
					metalFrames,
				},
				vi.fn(),
			);
			outputPath = result.outputPath;
			expect(result.metrics.chunks[0]?.backend).toBe("macos-metal-compositor");
			const pixels = execFileSync("ffmpeg", [
				"-v",
				"error",
				"-i",
				outputPath,
				"-vf",
				"scale=32:18",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"-",
			]);
			expect(pixels.length).toBe(60 * 32 * 18 * 3);
			const rgb = (frame: number, x: number, y: number) => {
				const index = ((frame * 18 + y) * 32 + x) * 3;
				return Array.from(pixels.subarray(index, index + 3), (v) => Number(v > 128));
			};
			const samples = (i: number) => [rgb(i, 16, 9), rgb(i, 3, 3)];
			const white = [1, 1, 1],
				black = [0, 0, 0],
				red = [1, 0, 0];
			expect(samples(0)).toEqual([white, black]);
			expect(samples(15)).toEqual([black, white]);
			expect(samples(30)).toEqual([white, black]);
			expect(samples(45)).toEqual([red, red]);
		} finally {
			await rm(inputPath, { force: true });
			if (outputPath) await rm(outputPath, { force: true });
		}
	},
	30000,
);

it.runIf(
	process.platform === "darwin" &&
		process.arch === "arm64" &&
		process.env.RECORDLY_METAL_EXPORT === "1",
)(
	"loops the wallpaper and draws annotations below the webcam and captions above it",
	async () => {
		const { exportNativeStaticLayoutVideo } = await import("./staticLayout");
		const sessionId = "recordly-metal-layers-" + randomUUID();
		const inputPath = path.join(os.tmpdir(), sessionId + ".mp4");
		let outputPath: string | undefined;
		try {
			execFileSync("ffmpeg", [
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=black:s=320x180:r=30:d=1,drawbox=c=white:t=fill:enable='gte(n,15)'",
				"-c:v",
				"libx264",
				inputPath,
			]);
			const png = execFileSync("ffmpeg", [
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=lime:s=64x64",
				"-frames:v",
				"1",
				"-c:v",
				"png",
				"-f",
				"image2pipe",
				"-",
			]);
			const metalFrames = new Float32Array(60 * METAL_FRAME_FLOATS);
			const commands: number[] = [];
			for (let i = 0; i < 60; i++) {
				metalFrames.set([64, 36, 512, 288], i * METAL_FRAME_FLOATS);
				metalFrames.set([32, 32, 128, 128, 0, 2], i * METAL_FRAME_FLOATS + 12);
				if (i >= 30) continue;
				// Cover the center of the source in red and place two overlapping
				// green tiles on opposite sides of the camera in layer order.
				commands.push(i, 4, 0xff0000, 0, 0.25, 0.25, 0.5, 0.5, 0, 0, 0, 0);
				commands.push(i, 0, 0, 1, 160, 64, 32, 32, 1, 0, 0, 0);
				// A later manual mask covers the webcam and earlier annotation.
				if (i >= 15) commands.push(i, 6, 0xff0000, 0, 0.1, 0.1, 0.22, 0.2, 0, 0, 0, 0);
				commands.push(i, 1, 0, 1, 80, 64, 32, 32, 1, 0, 0, 0);
			}
			const result = await exportNativeStaticLayoutVideo(
				"ffmpeg",
				{
					...options,
					inputPath,
					sessionId,
					durationSec: 2,
					zoomTelemetry: undefined,
					webcamInputPath: inputPath,
					backgroundVideoPath: inputPath,
					backgroundBlurPx: 2,
					metalFrames,
					metalLayers: {
						images: ["data:image/png;base64," + png.toString("base64")],
						commands: new Float32Array(commands),
					},
				},
				vi.fn(),
			);
			outputPath = result.outputPath;
			expect(result.metrics.chunks[0]?.backend).toBe("macos-metal-compositor");
			const pixels = execFileSync("ffmpeg", [
				"-v",
				"error",
				"-i",
				outputPath,
				"-vf",
				"scale=80:45",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"-",
			]);
			const sample = (frame: number, x: number, y: number) => {
				const offset = ((frame * 45 + y) * 80 + x) * 3;
				return Array.from(pixels.subarray(offset, offset + 3), (v) => Number(v > 128));
			};
			expect([0, 15, 30, 45].map((i) => sample(i, 1, 1))).toEqual([
				[0, 0, 0],
				[1, 1, 1],
				[0, 0, 0],
				[1, 1, 1],
			]);
			expect(sample(0, 40, 22)).toEqual([1, 0, 0]);
			expect(sample(30, 40, 22)).toEqual([1, 1, 1]);
			expect(sample(0, 22, 8)).toEqual([0, 1, 0]);
			expect(sample(0, 17, 8)).toEqual([0, 0, 0]);
			expect(sample(0, 10, 8)).toEqual([0, 1, 0]);
			expect(sample(15, 17, 8)).toEqual([1, 0, 0]);
			expect(sample(15, 22, 8)).toEqual([1, 0, 0]);
			expect(sample(15, 10, 8)).toEqual([0, 1, 0]);
		} finally {
			await rm(inputPath, { force: true });
			if (outputPath) await rm(outputPath, { force: true });
		}
	},
	30000,
);
