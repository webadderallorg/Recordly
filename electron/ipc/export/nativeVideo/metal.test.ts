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
