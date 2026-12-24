import { afterEach, describe, expect, it, vi } from "vitest";
import { getExportFinalizationIdleTimeoutMs } from "./finalizationTimeout";
import { ENCODER_PROGRESS_TIMEOUT_MS } from "./modernExportConstants";
import { isWebCodecsEncoderFailure } from "./modernExportEncoderFailure";
import { finalizeExportAttempt } from "./modernExportFinalize";
import { selectMp4Recovery } from "./modernExportRecovery";
import { ModernExportSession } from "./modernExportSession";
import { startNativeVideoExport } from "./modernNativeStreamStart";
import { encodeRenderedFrame, initializeEncoder } from "./modernWebCodecsBackend";
import type { SupportedMp4EncoderPath } from "./mp4Support";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function session(preferredEncoderPath?: SupportedMp4EncoderPath) {
	return new ModernExportSession({
		videoUrl: "file:///source.mp4",
		width: 320,
		height: 180,
		frameRate: 30,
		bitrate: 1_000_000,
		preferredEncoderPath,
		wallpaper: "#000000",
		zoomRegions: [],
		showShadow: false,
		shadowIntensity: 0,
		backgroundBlur: 0,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	});
}

it.each([
	["realtime", undefined, 6],
	["quality", undefined, 16],
	["quality", 7, 7],
] as const)("limits UHD %s encoding with override %s to %i frames", async (latencyMode, maxEncodeQueue, expected) => {
	vi.stubGlobal(
		"VideoEncoder",
		class {
			static async isConfigSupported(config: VideoEncoderConfig) {
				return { supported: config.latencyMode === latencyMode, config };
			}
			configure() {}
		},
	);
	const state = session();
	Object.assign(state.config, { width: 3840, height: 2160, maxEncodeQueue });
	await initializeEncoder(state, {});
	expect(state.flow.webCodecsEncodeQueueLimit).toBe(expected);
});

it.each([
	false,
	true,
])("keeps a slow muxer inside the frame budget (discarded: %s)", async (discarded) => {
	let output!: VideoEncoderInit["output"];
	vi.stubGlobal(
		"VideoEncoder",
		class {
			constructor(init: VideoEncoderInit) {
				output = init.output;
			}
			static async isConfigSupported(config: VideoEncoderConfig) {
				return { supported: true, config };
			}
			configure() {}
			close() {}
		},
	);
	let release!: () => void;
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	const state = session();
	await initializeEncoder(state, {});
	const addVideoChunk = vi.fn(() => blocked);
	state.browser.muxer = { addVideoChunk } as unknown as NonNullable<typeof state.browser.muxer>;
	state.flow.encodeQueue = 2;
	output({} as EncodedVideoChunk);
	output({} as EncodedVideoChunk);
	const pending = state.flow.pendingMuxing;
	await Promise.resolve();
	expect(addVideoChunk).toHaveBeenCalledTimes(1);
	expect(state.flow.encodeQueue).toBe(2);
	expect(state.flow.muxWriteStartedAt).not.toBeNull();
	if (discarded) {
		state.browser.disposeEncoder(state.flow, state.metrics);
		await initializeEncoder(state, {});
		state.flow.encodeQueue = 1;
	}
	release();
	await pending;
	expect(addVideoChunk).toHaveBeenCalledTimes(discarded ? 1 : 2);
	expect(state.flow.encodeQueue).toBe(discarded ? 1 : 0);
	expect(state.flow.muxWriteStartedAt).toBeNull();
});

it("gives a blocked muxer its own deadline without triggering encoder recovery", async () => {
	vi.useFakeTimers();
	const state = session();
	state.browser.encoder = { state: "configured", encodeQueueSize: 0 } as VideoEncoder;
	state.flow.webCodecsEncodeQueueLimit = 1;
	state.flow.encodeQueue = 1;
	state.flow.muxWriteStartedAt = performance.now();
	const submission = encodeRenderedFrame(state, {}, 0, 33333, 0).catch((error: unknown) => error);
	await vi.advanceTimersByTimeAsync(getExportFinalizationIdleTimeoutMs({}));
	const failure = await submission;
	expect(String(failure)).toContain("MP4 muxer");
	expect(isWebCodecsEncoderFailure(failure)).toBe(false);
});

describe("hardware encoder recovery classification", () => {
	it.each([
		"stalled",
		"closed",
	] as const)("offers a software retry when the hardware encoder is %s during frame submission", async (condition) => {
		vi.useFakeTimers();
		vi.stubGlobal(
			"VideoEncoder",
			class {
				static async isConfigSupported(config: VideoEncoderConfig) {
					return { supported: true, config };
				}
				configure() {}
				state = condition === "closed" ? "closed" : "configured";
				encodeQueueSize = condition === "stalled" ? 1000 : 0;
			},
		);
		const state = session();
		await initializeEncoder(state, {});
		state.browser.renderer = { getCanvas: () => ({}) } as unknown as NonNullable<
			typeof state.browser.renderer
		>;
		const capture = vi.spyOn(state.capture, "createFrame").mockReturnValue({
			close: vi.fn(),
		} as unknown as VideoFrame);
		const submission = encodeRenderedFrame(state, {}, 0, 33_333, 0).catch(
			(error: unknown) => error,
		);
		await vi.advanceTimersByTimeAsync(ENCODER_PROGRESS_TIMEOUT_MS);
		const failure = await submission;
		expect(capture).not.toHaveBeenCalled();
		expect(isWebCodecsEncoderFailure(failure)).toBe(true);
		expect(
			selectMp4Recovery({
				success: false,
				error: String(failure),
				failureStage: "encoder",
				metrics: state.metrics.buildExportMetrics(),
			})?.route,
		).toBe("software");
	});
	it("tries software once a hardware support check stops responding", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(async (config: VideoEncoderConfig) => {
			if (config.hardwareAcceleration === "prefer-hardware")
				return new Promise<never>(() => {});
			return { supported: true, config };
		});
		const configure = vi.fn();
		vi.stubGlobal(
			"VideoEncoder",
			class {
				static isConfigSupported = probe;
				configure = configure;
			},
		);
		const state = session();
		const initialized = initializeEncoder(state, {});
		expect(configure).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(8_000);
		await expect(initialized).resolves.toMatchObject({
			hardwareAcceleration: "prefer-software",
		});
		expect(probe).toHaveBeenCalledTimes(2);
		expect(configure).toHaveBeenCalledWith(
			expect.objectContaining({ hardwareAcceleration: "prefer-software" }),
		);

		const start = vi.fn(async () => ({ success: true, sessionId: "native-stream" }));
		vi.stubGlobal("window", { electronAPI: { nativeVideoExportStart: start } });
		await expect(startNativeVideoExport(state, {})).resolves.toBe(true);
		expect(probe.mock.calls.map(([config]) => config.hardwareAcceleration)).toEqual([
			"prefer-hardware",
			"prefer-software",
			"prefer-software",
		]);
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ inputMode: "h264-stream" }));
	});

	it.each([
		true,
		undefined,
	] as const)("only skips hardware after a preflight timeout (%s)", async (timedOut) => {
		const probe = vi.fn(async (config: VideoEncoderConfig) => ({ supported: true, config }));
		vi.stubGlobal(
			"VideoEncoder",
			class {
				static isConfigSupported = probe;
				configure() {}
			},
		);
		const state = session({
			codec: "avc1.640033",
			hardwareAcceleration: "prefer-software",
			hardwareProbeTimedOut: timedOut,
		});
		const hardwareAcceleration = timedOut ? "prefer-software" : "prefer-hardware";
		await expect(initializeEncoder(state, {})).resolves.toMatchObject({ hardwareAcceleration });
		expect(probe.mock.calls.map(([config]) => config.hardwareAcceleration)).toEqual([
			hardwareAcceleration,
		]);
	});

	it("marks the real encoder callback and preserves the configured hardware path for recovery", async () => {
		let callbacks!: VideoEncoderInit;
		vi.stubGlobal(
			"VideoEncoder",
			class {
				constructor(init: VideoEncoderInit) {
					callbacks = init;
				}
				static async isConfigSupported(config: VideoEncoderConfig) {
					return { supported: true, config };
				}
				configure() {}
			},
		);
		const state = session();
		await initializeEncoder(state, {});
		const failure = new DOMException("Hardware encoder stopped", "EncodingError");
		callbacks.error(failure);
		expect(state.browser.encoderError).toBe(failure);
		expect(isWebCodecsEncoderFailure(state.browser.encoderError)).toBe(true);
		expect(state.cancelled).toBe(true);
		expect(
			selectMp4Recovery({
				success: false,
				error: failure.message,
				failureStage: "encoder",
				metrics: state.metrics.buildExportMetrics(),
			})?.route,
		).toBe("software");
	});
	it("classifies a supported hardware encoder configure failure for one software retry", async () => {
		const failure = new DOMException("Hardware encoder configure failed", "OperationError");
		vi.stubGlobal(
			"VideoEncoder",
			class {
				static async isConfigSupported(config: VideoEncoderConfig) {
					return { supported: true, config };
				}
				configure() {
					throw failure;
				}
			},
		);
		const state = session();
		await expect(initializeEncoder(state, {})).rejects.toBe(failure);
		expect(isWebCodecsEncoderFailure(failure)).toBe(true);
		expect(
			selectMp4Recovery({
				success: false,
				error: failure.message,
				failureStage: "encoder",
				metrics: state.metrics.buildExportMetrics(),
			})?.route,
		).toBe("software");
	});
	it("marks synchronous encode failures while closing the frame exactly once", async () => {
		const close = vi.fn();
		vi.stubGlobal(
			"VideoFrame",
			class {
				close = close;
			},
		);
		const state = session();
		const failure = new DOMException("Hardware encoder rejected frame", "EncodingError");
		state.flow.webCodecsEncodeQueueLimit = 2;
		state.browser.renderer = { getCanvas: () => ({}) } as unknown as NonNullable<
			typeof state.browser.renderer
		>;
		state.browser.encoder = {
			state: "configured",
			encodeQueueSize: 0,
			encode: () => {
				throw failure;
			},
		} as unknown as VideoEncoder;
		await expect(encodeRenderedFrame(state, {}, 0, 33_333, 0)).rejects.toBe(failure);
		expect(isWebCodecsEncoderFailure(failure)).toBe(true);
		expect(close).toHaveBeenCalledOnce();
	});
	it("marks a rejected hardware flush before any queued muxing or audio is finalized", async () => {
		const state = session();
		const failure = new DOMException("Hardware encoder could not flush", "EncodingError");
		state.browser.encoder = {
			state: "configured",
			flush: async () => {
				throw failure;
			},
		} as unknown as VideoEncoder;
		const finalizeAudio = vi.fn(async () => ({ success: false }));
		await expect(
			finalizeExportAttempt(
				state,
				{
					buildLightningExportError: String,
					finalizeExportWithFfmpegAudio: finalizeAudio,
					finishNativeVideoExport: finalizeAudio,
				},
				{
					useFallbackMediaSource: false,
					retriedWithFallbackMediaSource: false,
					nativeFailure: null,
					retryWithWebgl: false,
					inNativeStage: false,
					inRendererStage: false,
				},
				{
					useNativeEncoder: false,
					nativeAudioPlan: { audioMode: "none" },
					totalFrames: 90,
					shouldUseFfmpegAudioFallback: false,
					shouldUsePitchPreservingFfmpegAudio: false,
				},
			),
		).rejects.toBe(failure);
		expect(isWebCodecsEncoderFailure(failure)).toBe(true);
		expect(finalizeAudio).not.toHaveBeenCalled();
	});
});
