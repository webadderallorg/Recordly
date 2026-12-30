import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	mkdir: vi.fn(),
	rm: vi.fn(),
	stat: vi.fn(),
	remove: vi.fn(),
	normalize: vi.fn(),
	source: vi.fn(),
	gpu: vi.fn(),
	cuda: vi.fn(),
	cudaSkipReason: vi.fn(),
	buildExportArgs: vi.fn(),
	cachedEncoder: null as typeof import("../../state").cachedNativeVideoEncoder,
}));
vi.mock("electron", () => ({ app: { getPath: () => path.resolve("/recordly-temp") } }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs/promises", () => ({
	default: { mkdir: mocks.mkdir, rm: mocks.rm, stat: mocks.stat },
}));
vi.mock("../../ffmpeg/binary", () => ({ getFfprobeBinaryPath: () => "ffprobe" }));
vi.mock("../../nativeVideoExport", () => ({
	buildNativeStaticLayoutChunks: () => [{ index: 0, startSec: 0, durationSec: 1 }],
	buildNativeVideoExportArgs: mocks.buildExportArgs,
	getNativeVideoInputByteSize: (width: number, height: number) => width * height * 4,
	getPreferredNativeVideoEncoders: () => ["h264_nvenc"],
	parseAvailableFfmpegEncoders: () => new Set(["h264_nvenc", "libx264"]),
}));
vi.mock("../../state", () => ({
	get cachedNativeVideoEncoder() {
		return mocks.cachedEncoder;
	},
	setCachedNativeVideoEncoder: (encoder: typeof mocks.cachedEncoder) => {
		mocks.cachedEncoder = encoder;
	},
}));
vi.mock("./constants", () => ({
	execFileAsync: async () => ({ stdout: "synthetic encoder list" }),
	NVIDIA_CUDA_ALLOW_AUDIO_EXPORT_ENV: "RECORDLY_TEST_CUDA",
}));
vi.mock("./stream", () => ({ removeTemporaryExportFile: mocks.remove }));
vi.mock("./audio", () => ({ muxNativeVideoExportAudio: vi.fn() }));
vi.mock("./layout", () => ({
	normalizeNativeStaticLayoutBackground: mocks.normalize,
	hasNativeStaticLayoutTimeline: () => false,
	hasNativeStaticLayoutSourceCrop: () => false,
	shouldUsePrecompositedStaticLayout: () => false,
}));
vi.mock("./sourceProxy", () => ({
	prepareNativeStaticLayoutSourceInput: mocks.source,
	prepareWindowsGpuWebcamInput: vi.fn(),
}));
vi.mock("./probe", () => ({ validateNativeVideoOutputFile: vi.fn() }));
vi.mock("./timeline", () => ({ prepareNativeStaticLayoutTimelineMap: vi.fn() }));
vi.mock("./staticFfmpeg", () => ({ renderNativeStaticFfmpeg: vi.fn() }));
vi.mock("./capabilities", () => ({
	getExperimentalNvidiaCudaExportSkipReason: mocks.cudaSkipReason,
	isExplicitNvidiaCudaExportEnabled: () => false,
	isNvidiaCudaForceVideoOnlyEnabled: () => false,
	isValidatedNvidiaCudaFallbackCandidate: () => false,
}));
vi.mock("./gpuArgs", () => ({ canMuxNvidiaCudaSourceAudioInline: () => false }));
vi.mock("./gpuProcess", () => ({
	runExperimentalNvidiaCudaStaticLayoutExport: mocks.cuda,
	runExperimentalWindowsGpuStaticLayoutExport: mocks.gpu,
}));
vi.mock("./telemetry", () => ({
	prepareWindowsGpuCursorTelemetry: async () => "cursor.csv",
	prepareWindowsGpuCursorAtlas: async () => null,
	prepareWindowsGpuZoomTelemetry: async () => null,
	prepareNvidiaCudaCursorAtlas: async () => null,
	prepareNvidiaCudaCursorTelemetry: async () => null,
}));

import { muxNativeVideoExportAudio } from "./audio";
import { probeNativeVideoEncoder, resolveNativeVideoEncoder } from "./encoder";
import { tryNativeStaticGpuExport } from "./gpuAttempt";
import {
	cancelNativeStaticLayoutSession,
	nativeStaticLayoutExportSessions,
	watchExportOwner,
} from "./sessions";
import { exportNativeStaticLayoutVideo } from "./staticLayout";
import type { NativeStaticLayoutExportOptions } from "./types";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const options: NativeStaticLayoutExportOptions = {
	inputPath: "/selected.mp4",
	width: 64,
	height: 64,
	frameRate: 30,
	bitrate: 1_500_000,
	encodingMode: "balanced",
	durationSec: 1,
	contentWidth: 64,
	contentHeight: 64,
	offsetX: 0,
	offsetY: 0,
	backgroundColor: "#000000",
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.stubEnv("RECORDLY_METAL_EXPORT", undefined);
	mocks.mkdir.mockResolvedValue(undefined);
	mocks.rm.mockResolvedValue(undefined);
	mocks.remove.mockResolvedValue(undefined);
	mocks.normalize.mockImplementation(async (value) => value);
	mocks.source.mockRejectedValue(new Error("source preparation reached"));
	mocks.gpu.mockRejectedValue(new Error("GPU unavailable"));
	mocks.cudaSkipReason.mockReturnValue("disabled");
	mocks.buildExportArgs.mockReturnValue(["probe"]);
	mocks.cachedEncoder = null;
	nativeStaticLayoutExportSessions.clear();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
	Object.defineProperty(process, "platform", platform);
	vi.unstubAllEnvs();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("native static-layout paths", () => {
	it.each([
		"../private",
		"..\\private",
		"/outside",
		"C:\\outside",
		".",
		"..",
		"",
		"nested/export",
		"bad\0id",
		"x".repeat(129),
	])("rejects unsafe session ID %j before creating, reporting or cleaning paths", async (sessionId) => {
		const output = vi.fn();
		await expect(
			exportNativeStaticLayoutVideo("ffmpeg", { ...options, sessionId }, undefined, output),
		).rejects.toThrow("safe session ID");
		expect(mocks.normalize).not.toHaveBeenCalled();
		expect(mocks.mkdir).not.toHaveBeenCalled();
		expect(mocks.rm).not.toHaveBeenCalled();
		expect(mocks.remove).not.toHaveBeenCalled();
		expect(output).not.toHaveBeenCalled();
		expect(nativeStaticLayoutExportSessions.size).toBe(0);
	});

	it.each([
		"recordly-session_01.v2",
		undefined,
	])("keeps safe and generated session paths under temp (%s)", async (sessionId) => {
		const output = vi.fn();
		await expect(
			exportNativeStaticLayoutVideo("ffmpeg", { ...options, sessionId }, undefined, output),
		).rejects.toThrow("source preparation reached");
		const directory = mocks.mkdir.mock.calls[0][0] as string;
		expect(path.dirname(directory)).toBe(path.resolve("/recordly-temp"));
		expect(path.basename(directory)).toMatch(/^recordly-static-layout-/);
		expect(output).toHaveBeenCalledWith(`${directory}.mp4`);
		expect(mocks.rm).toHaveBeenCalledWith(directory, {
			force: true,
			recursive: true,
			maxRetries: 3,
		});
		expect(nativeStaticLayoutExportSessions.size).toBe(0);
	});

	it("rejects overlapping IDs without releasing the owner's files or reservation", async () => {
		const sessionId = "same";
		const pending = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		mocks.source.mockImplementationOnce(async () => {
			started.resolve();
			await pending.promise;
			throw Error("finished");
		});
		const first = exportNativeStaticLayoutVideo("ffmpeg", { ...options, sessionId });
		await started.promise;
		const owner = nativeStaticLayoutExportSessions.get(sessionId);
		expect(owner).toBeDefined();
		try {
			await expect(
				exportNativeStaticLayoutVideo("ffmpeg", { ...options, sessionId }),
			).rejects.toThrow("already active");
			expect(nativeStaticLayoutExportSessions.get(sessionId)).toBe(owner);
			expect(mocks.rm).not.toHaveBeenCalled();
		} finally {
			pending.resolve();
			await expect(first).rejects.toThrow("finished");
		}
		expect(nativeStaticLayoutExportSessions.has(sessionId)).toBe(false);
	});
	it("rejects cursor telemetry when the static backend cannot render it", async () => {
		await expect(
			exportNativeStaticLayoutVideo("ffmpeg", {
				...options,
				cursorTelemetry: [{ timeMs: 0, cx: 1, cy: 1 }],
			}),
		).rejects.toThrow("cursor telemetry requires the Windows GPU compositor");
		expect(mocks.mkdir).not.toHaveBeenCalled();
	});

	it("aborts static export on renderer loss and detaches the owner after cleanup", async () => {
		const owner = new EventEmitter();
		const interrupted = vi.fn();
		await expect(
			exportNativeStaticLayoutVideo(
				"ffmpeg",
				options,
				undefined,
				() => {
					owner.emit("render-process-gone", {}, { reason: "oom" });
				},
				(session) =>
					watchExportOwner(
						owner as never,
						session,
						() => void cancelNativeStaticLayoutSession(session),
						interrupted,
					),
			),
		).rejects.toThrow("cancelled");
		expect(interrupted).toHaveBeenCalledOnce();
		expect(mocks.source).not.toHaveBeenCalled();
		expect(owner.eventNames()).toEqual([]);
		expect(nativeStaticLayoutExportSessions.size).toBe(0);
	});

	it("removes a retained mux output if cancelled while removing chunks", async () => {
		const sessionId = "static-late-cancel";
		const outputPath = path.resolve("/recordly-temp", `${sessionId}-final.mp4`);
		mocks.stat.mockResolvedValue({ size: 100 });
		mocks.source.mockResolvedValue({ inputPath: options.inputPath, elapsedMs: 0 });
		vi.mocked(muxNativeVideoExportAudio).mockResolvedValue({ outputPath, metrics: {} });
		mocks.rm.mockImplementationOnce(async () => {
			const session = nativeStaticLayoutExportSessions.get(sessionId);
			expect(session).toBeDefined();
			session!.terminating = true;
		});

		await expect(
			exportNativeStaticLayoutVideo("ffmpeg", { ...options, sessionId }),
		).rejects.toThrow("Native static layout export was cancelled");
		expect(mocks.remove).toHaveBeenCalledWith(outputPath, true);
		expect(nativeStaticLayoutExportSessions.has(sessionId)).toBe(false);
	});
});

function child() {
	return Object.assign(new EventEmitter(), {
		stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
		stderr: new EventEmitter(),
		kill: vi.fn(),
	});
}

describe("encoder probe failures", () => {
	it.each([
		{ width: 1920, height: 1080, probeWidth: 256, probeHeight: 256 },
		{ width: 128, height: 180, probeWidth: 128, probeHeight: 180 },
	])("probes within the $width × $height output dimensions", async (dimensions) => {
		const process = child();
		mocks.spawn.mockImplementationOnce(() => {
			queueMicrotask(() => process.emit("close", 0));
			return process;
		});
		await expect(
			resolveNativeVideoEncoder("ffmpeg", { ...dimensions, encodingMode: "balanced" }),
		).resolves.toBe("h264_nvenc");
		expect(mocks.buildExportArgs).toHaveBeenCalledExactlyOnceWith(
			"h264_nvenc",
			expect.objectContaining({
				width: dimensions.probeWidth,
				height: dimensions.probeHeight,
			}),
			expect.any(String),
		);
		const [frame] = process.stdin.end.mock.calls[0];
		expect(frame.byteLength).toBe(dimensions.probeWidth * dimensions.probeHeight * 4);
	});

	it("rechecks encoders when a smaller output changes the probe size", async () => {
		for (const code of [0, 1, 0]) {
			mocks.spawn.mockImplementationOnce(() => {
				const process = child();
				queueMicrotask(() => process.emit("close", code));
				return process;
			});
		}

		await expect(
			resolveNativeVideoEncoder("ffmpeg", { ...options, width: 1920, height: 1080 }),
		).resolves.toBe("h264_nvenc");
		await expect(
			resolveNativeVideoEncoder("ffmpeg", { ...options, width: 1280, height: 720 }),
		).resolves.toBe("h264_nvenc");
		expect(mocks.spawn).toHaveBeenCalledTimes(1);

		await expect(resolveNativeVideoEncoder("ffmpeg", options)).resolves.toBe("libx264");
		expect(mocks.spawn).toHaveBeenCalledTimes(3);
	});

	it("continues to a usable encoder after an asynchronous stdin failure", async () => {
		const failed = child();
		const successful = child();
		mocks.spawn
			.mockImplementationOnce(() => {
				queueMicrotask(() => failed.stdin.emit("error", new Error("synthetic EPIPE")));
				return failed;
			})
			.mockImplementationOnce(() => {
				queueMicrotask(() => successful.emit("close", 0));
				return successful;
			});
		await expect(resolveNativeVideoEncoder("ffmpeg", options)).resolves.toBe("libx264");
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		"process",
		"stdin",
	])("settles false on %s errors and handles teardown errors", async (stream) => {
		const process = child();
		const emitter = stream === "process" ? process : process.stdin;
		mocks.spawn.mockImplementationOnce(() => {
			queueMicrotask(() => emitter.emit("error", new Error("synthetic EPIPE")));
			return process;
		});
		const result = probeNativeVideoEncoder("ffmpeg", "libx264", options);
		await expect(result).resolves.toBe(false);
		expect(process.kill).toHaveBeenCalledWith("SIGKILL");
		expect(vi.getTimerCount()).toBe(0);
		expect(() => emitter.emit("error", new Error("shutdown error"))).not.toThrow();
		process.emit("close", 0);
		await expect(result).resolves.toBe(false);
	});

	it.each([
		"spawn",
		"write",
	])("treats synchronous %s failures as a failed candidate", async (failure) => {
		const process = child();
		if (failure === "spawn")
			mocks.spawn.mockImplementationOnce(() => {
				throw new Error("spawn failed");
			});
		else {
			process.stdin.end.mockImplementationOnce(() => {
				throw new Error("write failed");
			});
			mocks.spawn.mockReturnValueOnce(process);
		}
		await expect(probeNativeVideoEncoder("ffmpeg", "libx264", options)).resolves.toBe(false);
		expect(mocks.remove).toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("keeps successful close behavior and bounds a hung probe", async () => {
		const success = child();
		mocks.spawn.mockImplementationOnce(() => {
			queueMicrotask(() => success.emit("close", 0));
			return success;
		});
		const result = probeNativeVideoEncoder("ffmpeg", "libx264", options);
		await expect(result).resolves.toBe(true);
		const hung = child();
		mocks.spawn.mockReturnValueOnce(hung);
		const timeout = probeNativeVideoEncoder("ffmpeg", "libx264", options);
		await vi.advanceTimersByTimeAsync(15_000);
		await expect(timeout).resolves.toBe(false);
		expect(hung.kill).toHaveBeenCalledWith("SIGKILL");
		expect(vi.getTimerCount()).toBe(0);
	});
});

it("reports a failed CUDA attempt before continuing the same export on D3D11", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	mocks.cudaSkipReason.mockReturnValueOnce(null);
	mocks.cuda.mockRejectedValueOnce(new Error("NVENC initialization failed"));
	mocks.stat.mockResolvedValueOnce({ size: 512 });
	const onProgress = vi.fn();
	mocks.gpu.mockImplementationOnce(async () => {
		expect(onProgress).toHaveBeenCalledExactlyOnceWith({
			sessionId: "active-export",
			backend: "windows-d3d11-compositor",
			stage: "preparing",
			currentFrame: 0,
			totalFrames: 30,
			percentage: 0,
			nvidiaCudaFailed: true,
		});
		return { elapsedMs: 4, summary: { frames: 30, seconds: 1 } };
	});

	await expect(
		tryNativeStaticGpuExport({
			ffmpegPath: "ffmpeg",
			options: {
				...options,
				sessionId: "active-export",
				experimentalWindowsGpuCompositor: true,
				experimentalNvidiaCudaExport: true,
			},
			session: { terminating: false, currentProcess: null },
			chunkDirectory: "/recordly-temp/session",
			videoOnlyPath: "/recordly-temp/session.mp4",
			metrics: {
				chunkCount: 0,
				chunkDurationSec: 1,
				chunkExecMs: 0,
				fallbackChunkCount: 0,
				chunks: [],
			},
			onProgress,
			validateRenderedVideoOutput: vi.fn(),
		}),
	).resolves.toMatchObject({ didRenderVideo: true, didMuxAudioInline: false });
	expect(mocks.cuda).toHaveBeenCalledOnce();
	expect(mocks.gpu).toHaveBeenCalledOnce();
});

it.each([
	true,
	false,
])("allows FFmpeg fallback only without a requested cursor (cursor=%s)", async (cursor) => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const result = tryNativeStaticGpuExport({
		ffmpegPath: "ffmpeg",
		options: {
			...options,
			experimentalWindowsGpuCompositor: true,
			cursorTelemetry: cursor ? [{ timeMs: 0, cx: 1, cy: 1 }] : [],
		},
		session: { terminating: false, currentProcess: null },
		chunkDirectory: "/recordly-temp/session",
		videoOnlyPath: "/recordly-temp/session.mp4",
		metrics: {
			chunkCount: 1,
			chunkDurationSec: 1,
			chunkExecMs: 0,
			fallbackChunkCount: 0,
			chunks: [],
		},
		validateRenderedVideoOutput: vi.fn(),
	});
	if (cursor) await expect(result).rejects.toThrow("GPU unavailable");
	else
		await expect(result).resolves.toMatchObject({
			didRenderVideo: false,
			didMuxAudioInline: false,
		});
});
