import { describe, expect, it, vi } from "vitest";
import type { WebDemuxer } from "web-demuxer";

import { AudioProcessor, softLimitOfflineMixPeaksInPlace } from "./audioEncoder";
import { measureIntegratedLoudness } from "./loudness";

type OfflineRenderTestHarness = AudioProcessor & {
	decodeAudioFromUrl(url: string): Promise<AudioBuffer | null>;
	getMediaDurationSec(url: string): Promise<number>;
	loadAudioFileDemuxer(audioPath: string): Promise<unknown>;
	prepareOfflineRender(
		videoUrl: string,
		trimRegions: never[],
		speedRegions: import("@/components/video-editor/types").SpeedRegion[],
		audioRegions: never[],
		sourceAudioFallbackPaths: string[],
		sourceAudioFallbackStartDelayMsByPath?: Record<string, number>,
	): Promise<{
		mainBufferEntry: { buffer: AudioBuffer; gain: number } | null;
		companionEntries: Array<{ buffer: AudioBuffer; startDelaySec: number; gain: number }>;
	}>;
	renderAndMuxOfflineAudio(
		videoUrl: string,
		trimRegions: never[],
		speedRegions: never[],
		audioRegions: never[],
		sourceAudioFallbackPaths: string[],
		sourceAudioFallbackStartDelayMsByPath: Record<string, number> | undefined,
		muxer: unknown,
	): Promise<void>;
	renderChunked(
		prepared: {
			mainBufferEntry: null;
			companionEntries: [];
			regionEntries: [];
			mutedSourceOutputRangesSec: [];
			slices: [];
			outputDurationMs: number;
			numChannels: number;
		},
		totalOutputSec: number,
		onChunk: (
			rendered: AudioBuffer,
			outputOffsetSec: number,
			chunkIndex: number,
		) => Promise<void>,
	): Promise<void>;
};

function fakeAudioBuffer(channels: Float32Array[]): AudioBuffer {
	return {
		numberOfChannels: channels.length,
		getChannelData: (channel: number) => channels[channel],
	} as AudioBuffer;
}

describe("AudioProcessor offline render preparation", () => {
	it("prepares edited sidecar audio when remote video metadata does not allow CORS", async () => {
		// A metadata-only video can load cross-origin without a CORS opt-in; the
		// same response is rejected when the request explicitly asks for CORS.
		class MetadataVideo extends EventTarget {
			crossOrigin = "";
			preload = "";
			duration = 12;
			private source = "";
			load = vi.fn();
			set src(value: string) {
				this.source = value;
				if (value)
					queueMicrotask(() =>
						this.dispatchEvent(
							new Event(
								this.crossOrigin === "anonymous" ? "error" : "loadedmetadata",
							),
						),
					);
			}
			get src() {
				return this.source;
			}
		}
		const videos: MetadataVideo[] = [];
		vi.stubGlobal("document", {
			createElement: (tag: string) => {
				expect(tag).toBe("video");
				const video = new MetadataVideo();
				videos.push(video);
				return video;
			},
		});
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const sidecar = { duration: 12, numberOfChannels: 2 } as AudioBuffer;
		const decode = vi.spyOn(processor, "decodeAudioFromUrl").mockResolvedValue(sidecar);
		try {
			const prepared = await processor.prepareOfflineRender(
				"https://media.example.test/no-cors/recording.mp4",
				[],
				[{ id: "speed", startMs: 0, endMs: 1000, speed: 2 }],
				[],
				["/tmp/recording.system.wav"],
			);
			expect(prepared.mainBufferEntry).toBeNull();
			expect(prepared.companionEntries[0].buffer).toBe(sidecar);
			expect(prepared).toMatchObject({ outputDurationMs: 11500 });
			expect(decode).toHaveBeenCalledExactlyOnceWith("/tmp/recording.system.wav");
			// The delay estimate and the timeline share one metadata request.
			expect(videos).toHaveLength(1);
			for (const video of videos) {
				expect(video.preload).toBe("metadata");
				expect(video.src).toBe("");
				expect(video.load).toHaveBeenCalledOnce();
			}
		} finally {
			decode.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("routes a muted full-track clip through offline audio rendering", async () => {
		const processor = new AudioProcessor();
		const render = vi
			.spyOn(processor as unknown as OfflineRenderTestHarness, "renderAndMuxOfflineAudio")
			.mockResolvedValue();
		const clips = [
			{ id: "clip", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1, muted: true },
		];
		const muxer = {} as never;
		await processor.process(
			null,
			muxer,
			"recording.mp4",
			[],
			[],
			undefined,
			[],
			[],
			undefined,
			undefined,
			clips,
		);
		expect(render).toHaveBeenCalledWith(
			"recording.mp4",
			[],
			[],
			[],
			[],
			undefined,
			undefined,
			clips,
			muxer,
			undefined,
		);
	});

	it("routes full-track clip volume overrides through offline rendering and passes all overrides", async () => {
		const processor = new AudioProcessor();
		const render = vi
			.spyOn(processor as unknown as OfflineRenderTestHarness, "renderAndMuxOfflineAudio")
			.mockResolvedValue();
		const clips = [{ id: "clip", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1 }];
		const overrides = { clip: { mixed: { volume: 0.2, normalize: true } } };
		const muxer = {} as never;
		await processor.process(
			null,
			muxer,
			"recording.mp4",
			[],
			[],
			undefined,
			[],
			[],
			undefined,
			{},
			clips,
			overrides,
		);
		expect(render).toHaveBeenCalledWith(
			"recording.mp4",
			[],
			[],
			[],
			[],
			undefined,
			{},
			clips,
			muxer,
			overrides,
		);
	});

	it("rejects a cancelled chunked render instead of returning a partial WAV", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		vi.spyOn(processor, "prepareOfflineRender").mockResolvedValue({
			mainBufferEntry: null,
			companionEntries: [],
			outputDurationMs: 1000,
			numChannels: 2,
		} as never);
		vi.spyOn(processor, "renderChunked").mockImplementation(async () => processor.cancel());
		await expect(processor.renderEditedAudioTrack("source.mp4")).rejects.toThrow(
			"Export cancelled",
		);
	});
	it("keeps embedded source audio separate from external companion sidecars", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const mainBuffer = { duration: 10, numberOfChannels: 2 } as AudioBuffer;
		const micBuffer = { duration: 9.5, numberOfChannels: 1 } as AudioBuffer;

		const decodeAudioFromUrl = vi
			.spyOn(processor, "decodeAudioFromUrl")
			.mockImplementation(async (url: string) => {
				if (url === "file:///tmp/recording.mp4") {
					return mainBuffer;
				}
				if (url === "/tmp/recording.mic.wav") {
					return micBuffer;
				}
				return null;
			});
		vi.spyOn(processor, "getMediaDurationSec").mockResolvedValue(10);

		const prepared = await processor.prepareOfflineRender(
			"file:///tmp/recording.mp4",
			[],
			[],
			[],
			["/tmp/recording.mp4", "/tmp/recording.mic.wav"],
		);

		expect(prepared.mainBufferEntry?.buffer).toBe(mainBuffer);
		expect(prepared.mainBufferEntry?.gain).toBe(1);
		expect(prepared.companionEntries).toHaveLength(1);
		expect(prepared.companionEntries[0]?.buffer).toBe(micBuffer);
		expect(prepared.companionEntries[0]?.gain).toBe(1);
		expect(decodeAudioFromUrl).toHaveBeenCalledWith("file:///tmp/recording.mp4");
		expect(decodeAudioFromUrl).toHaveBeenCalledWith("/tmp/recording.mic.wav");
		expect(decodeAudioFromUrl).not.toHaveBeenCalledWith("/tmp/recording.mp4");
	});

	it("recovers embedded audio offline without opening its alias as a sidecar when the demuxer is missing", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const loadAudioFileDemuxer = vi.spyOn(processor, "loadAudioFileDemuxer");
		const renderAndMuxOfflineAudio = vi
			.spyOn(processor, "renderAndMuxOfflineAudio")
			.mockResolvedValue();

		await processor.process(
			null,
			{} as never,
			"file:///tmp/recording.mp4",
			[],
			[],
			undefined,
			[],
			["/tmp/recording.mp4"],
		);

		expect(loadAudioFileDemuxer).not.toHaveBeenCalled();
		expect(renderAndMuxOfflineAudio).toHaveBeenCalledOnce();
	});

	it("renders through the offline mix when loudness normalization is requested", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const renderAndMuxOfflineAudio = vi
			.spyOn(processor, "renderAndMuxOfflineAudio")
			.mockResolvedValue();
		processor.setLoudnessTarget(-14);

		await processor.process(
			{} as WebDemuxer,
			{} as never,
			"file:///tmp/recording.mp4",
			[],
			[],
			undefined,
			[],
			[],
		);

		expect(renderAndMuxOfflineAudio).toHaveBeenCalledOnce();
	});

	it("renders single sidecar audio offline when its demuxer cannot read the track", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const sidecar = "/tmp/recording.system.wav";
		const getDecoderConfig = vi.fn().mockRejectedValue(new Error("Cannot open input file"));
		const destroy = vi.fn();
		vi.spyOn(processor, "loadAudioFileDemuxer").mockResolvedValue({
			getDecoderConfig,
			destroy,
		});
		const renderAndMuxOfflineAudio = vi
			.spyOn(processor, "renderAndMuxOfflineAudio")
			.mockImplementation(async () => {
				expect(destroy).toHaveBeenCalledOnce();
			});

		await processor.process(
			null,
			{} as never,
			"file:///tmp/recording.mp4",
			[],
			[],
			undefined,
			[],
			[sidecar],
		);

		expect(getDecoderConfig).toHaveBeenCalledWith("audio");
		expect(renderAndMuxOfflineAudio).toHaveBeenCalledOnce();
		expect(renderAndMuxOfflineAudio.mock.calls[0]?.[4]).toEqual([sidecar]);
	});

	it("renders trimmed embedded audio offline when fast transcode cannot decode it", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const offline = vi.spyOn(processor, "renderAndMuxOfflineAudio").mockResolvedValue();
		const demuxer = {
			getDecoderConfig: vi.fn().mockResolvedValue({ codec: "unsupported" }),
			read: vi.fn(),
		};
		const trims = [{ id: "trim", startMs: 0, endMs: 500 }];
		const muxer = {} as never;
		vi.stubGlobal("AudioDecoder", {
			isConfigSupported: vi.fn().mockResolvedValue({ supported: false }),
		});

		try {
			await processor.process(
				demuxer as unknown as WebDemuxer,
				muxer,
				"file:///tmp/recording.mp4",
				trims,
			);
		} finally {
			vi.unstubAllGlobals();
		}

		expect(demuxer.read).not.toHaveBeenCalled();
		expect(offline).toHaveBeenCalledExactlyOnceWith(
			"file:///tmp/recording.mp4",
			trims,
			[],
			[],
			[],
			undefined,
			undefined,
			undefined,
			muxer,
			undefined,
		);
	});

	it("renders untrimmed embedded audio offline when the demuxer cannot read its config", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const offline = vi.spyOn(processor, "renderAndMuxOfflineAudio").mockResolvedValue();
		const demuxer = {
			getDecoderConfig: vi.fn().mockRejectedValue(new Error("Cannot read audio track")),
			read: vi.fn(),
		};

		await processor.process(demuxer as unknown as WebDemuxer, {} as never, "recording.mp4");

		expect(demuxer.read).not.toHaveBeenCalled();
		expect(offline).toHaveBeenCalledOnce();
	});

	it("fails the export instead of mixing offline audio into a partially written track", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const offline = vi.spyOn(processor, "renderAndMuxOfflineAudio").mockResolvedValue();
		const audioStream = new ReadableStream({
			start(controller) {
				controller.enqueue({ timestamp: 0 });
				controller.enqueue({ timestamp: 1_000 });
				controller.close();
			},
		});
		const demuxer = {
			getDecoderConfig: vi.fn().mockResolvedValue({ codec: "mp4a.40.2" }),
			read: vi.fn().mockReturnValue(audioStream),
		};
		const muxer = {
			addAudioChunk: vi
				.fn()
				.mockResolvedValueOnce(undefined)
				.mockRejectedValueOnce(new Error("Mux failed after the first audio chunk")),
		};

		await expect(
			processor.process(demuxer as unknown as WebDemuxer, muxer as never, "recording.mp4"),
		).rejects.toThrow("Mux failed after the first audio chunk");

		expect(muxer.addAudioChunk).toHaveBeenCalledTimes(2);
		expect(offline).not.toHaveBeenCalled();
	});

	it("propagates a partial mux failure while transcoding non-AAC audio", async () => {
		class TestAudioCodec {
			static isConfigSupported = async () => ({ supported: true });
			state: CodecState = "unconfigured";

			configure() {
				this.state = "configured";
			}

			async flush() {}

			close() {
				this.state = "closed";
			}
		}
		class TestAudioDecoder extends TestAudioCodec {
			decodeQueueSize = 0;
			constructor(private readonly callbacks: AudioDecoderInit) {
				super();
			}

			decode(chunk: EncodedAudioChunk) {
				this.callbacks.output({ timestamp: chunk.timestamp, close: vi.fn() } as AudioData);
			}
		}
		class TestAudioEncoder extends TestAudioCodec {
			encodeQueueSize = 0;
			constructor(private readonly callbacks: AudioEncoderInit) {
				super();
			}

			encode(frame: AudioData) {
				this.callbacks.output({ timestamp: frame.timestamp } as EncodedAudioChunk);
			}
		}
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness & {
			cloneWithTimestamp(frame: AudioData): AudioData;
		};
		const offline = vi.spyOn(processor, "renderAndMuxOfflineAudio").mockResolvedValue();
		vi.spyOn(processor, "cloneWithTimestamp").mockImplementation((frame) => frame);
		vi.stubGlobal("AudioDecoder", TestAudioDecoder);
		vi.stubGlobal("AudioEncoder", TestAudioEncoder);
		const demuxer = {
			getDecoderConfig: vi
				.fn()
				.mockResolvedValue({ codec: "opus", sampleRate: 48_000, numberOfChannels: 2 }),
			read: vi.fn().mockReturnValue(
				new ReadableStream({
					start(controller) {
						controller.enqueue({ timestamp: 0 });
						controller.enqueue({ timestamp: 20_000 });
						controller.close();
					},
				}),
			),
		};
		const muxError = new Error("Transcoded audio write failed");
		let firstWriteFinished = false;
		const muxer = {
			addAudioChunk: vi
				.fn()
				.mockImplementationOnce(async () => {
					await Promise.resolve();
					firstWriteFinished = true;
				})
				.mockImplementationOnce(async () => {
					expect(firstWriteFinished).toBe(true);
					throw muxError;
				}),
		};

		try {
			await expect(
				processor.process(
					demuxer as unknown as WebDemuxer,
					muxer as never,
					"recording.mp4",
				),
			).rejects.toBe(muxError);
			expect(muxer.addAudioChunk).toHaveBeenNthCalledWith(1, { timestamp: 0 }, undefined);
			expect(muxer.addAudioChunk).toHaveBeenNthCalledWith(
				2,
				{ timestamp: 20_000 },
				undefined,
			);
			expect(muxer.addAudioChunk).toHaveBeenCalledTimes(2);
			expect(offline).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses recorded companion start-delay metadata instead of inferring from duration gap", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const mainBuffer = { duration: 600, numberOfChannels: 2 } as AudioBuffer;
		const micBuffer = { duration: 565, numberOfChannels: 1 } as AudioBuffer;

		vi.spyOn(processor, "decodeAudioFromUrl").mockImplementation(async (url: string) => {
			if (url === "file:///tmp/recording.mp4") {
				return mainBuffer;
			}
			if (url === "/tmp/recording.mic.webm") {
				return micBuffer;
			}
			return null;
		});

		const prepared = await processor.prepareOfflineRender(
			"file:///tmp/recording.mp4",
			[],
			[],
			[],
			["/tmp/recording.mic.webm"],
			{ "/tmp/recording.mic.webm": 3_500 },
		);

		expect(prepared.companionEntries[0]?.startDelaySec).toBeCloseTo(3.5);
	});

	it("avoids the single-sidecar fast path when companion timing metadata is present", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const loadAudioFileDemuxer = vi.spyOn(processor, "loadAudioFileDemuxer");
		const renderAndMuxOfflineAudio = vi
			.spyOn(processor, "renderAndMuxOfflineAudio")
			.mockResolvedValue();

		await processor.process(
			null,
			{} as never,
			"file:///tmp/recording.mp4",
			[],
			[],
			undefined,
			[],
			["/tmp/recording.mic.webm"],
			{ "/tmp/recording.mic.webm": 2_000 },
		);

		expect(loadAudioFileDemuxer).not.toHaveBeenCalled();
		expect(renderAndMuxOfflineAudio).toHaveBeenCalled();
	});

	it("avoids the single-sidecar fast path for legacy mac mic sidecars that still need embedded audio", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const loadAudioFileDemuxer = vi.spyOn(processor, "loadAudioFileDemuxer");
		const renderAndMuxOfflineAudio = vi
			.spyOn(processor, "renderAndMuxOfflineAudio")
			.mockResolvedValue();

		await processor.process(
			{} as never,
			{} as never,
			"file:///tmp/recording.mp4",
			[],
			[],
			undefined,
			[],
			["/tmp/recording.mic.m4a"],
		);

		expect(loadAudioFileDemuxer).not.toHaveBeenCalled();
		expect(renderAndMuxOfflineAudio).toHaveBeenCalled();
	});

	it("soft-limits mixed peaks before encoding or WAV conversion", () => {
		const samples = new Float32Array([
			-1.6,
			-0.5,
			Number.NEGATIVE_INFINITY,
			Number.NaN,
			0,
			0.5,
			0.95,
			Number.POSITIVE_INFINITY,
			1.6,
		]);
		const changed = softLimitOfflineMixPeaksInPlace(fakeAudioBuffer([samples]));

		expect(changed).toBe(true);
		expect(samples[0]).toBeGreaterThanOrEqual(-0.986);
		expect(samples[1]).toBe(-0.5);
		expect(samples[2]).toBe(0);
		expect(samples[3]).toBe(0);
		expect(samples[5]).toBe(0.5);
		expect(samples[6]).toBeLessThan(0.95);
		expect(samples[6]).toBeGreaterThan(0.9);
		expect(samples[7]).toBe(0);
		expect(samples[8]).toBeLessThanOrEqual(0.986);
	});

	it("runs the offline mix limiter for every rendered chunk", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		const renderedSamples = new Float32Array([1.4]);
		const renderedBuffer = fakeAudioBuffer([renderedSamples]);
		const originalOfflineAudioContext = globalThis.OfflineAudioContext;
		(
			globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }
		).OfflineAudioContext = class {
			constructor() {}

			startRendering() {
				return Promise.resolve(renderedBuffer);
			}
		} as unknown as typeof OfflineAudioContext;

		try {
			let observedPeak = Number.POSITIVE_INFINITY;
			await processor.renderChunked(
				{
					mainBufferEntry: null,
					companionEntries: [],
					regionEntries: [],
					mutedSourceOutputRangesSec: [],
					slices: [],
					outputDurationMs: 100,
					numChannels: 1,
				},
				0.1,
				async (rendered) => {
					observedPeak = rendered.getChannelData(0)[0] ?? 0;
				},
			);

			expect(observedPeak).toBeLessThanOrEqual(0.986);
		} finally {
			(
				globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }
			).OfflineAudioContext = originalOfflineAudioContext;
		}
	});
});

describe("AudioProcessor loudness normalization", () => {
	it("preserves a hot mix too short for loudness measurement", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		processor.setLoudnessTarget(-14);
		const input = new Float32Array(14400).fill(0.99);
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				async startRendering() {
					return fakeAudioBuffer([input.slice()]);
				}
			},
		);
		try {
			const output: Float32Array[] = [];
			await processor.renderChunked(
				{
					mainBufferEntry: null,
					companionEntries: [],
					regionEntries: [],
					mutedSourceOutputRangesSec: [],
					slices: [],
					outputDurationMs: 300,
					numChannels: 1,
				},
				0.3,
				async (buffer) => {
					output.push(buffer.getChannelData(0));
				},
			);
			expect(output).toEqual([input]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("protects the encoder from invalid samples when a short mix cannot be measured", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		processor.setLoudnessTarget(-14);
		const samples = Float32Array.of(1.5, -1.5, NaN, Infinity, 0.25);
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				async startRendering() {
					return fakeAudioBuffer([samples.slice()]);
				}
			},
		);
		try {
			const output: Float32Array[] = [];
			await processor.renderChunked(
				{
					mainBufferEntry: null,
					companionEntries: [],
					regionEntries: [],
					mutedSourceOutputRangesSec: [],
					slices: [],
					outputDurationMs: 10,
					numChannels: 1,
				},
				0.01,
				async (rendered) => {
					output.push(rendered.getChannelData(0));
				},
			);
			const safe = samples.slice();
			softLimitOfflineMixPeaksInPlace(fakeAudioBuffer([safe]));
			expect(output).toEqual([safe]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("yields to cancellation before delivering a partially normalized chunk", async () => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		processor.setLoudnessTarget(-14);
		const samples = Float32Array.from(
			{ length: 48000 },
			(_, i) => 0.05 * Math.sin((2 * Math.PI * i) / 48),
		);
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				async startRendering() {
					return fakeAudioBuffer([samples.slice()]);
				}
			},
		);
		vi.stubGlobal("scheduler", { yield: async () => processor.cancel() });
		try {
			const deliver = vi.fn();
			await processor.renderChunked(
				{
					mainBufferEntry: null,
					companionEntries: [],
					regionEntries: [],
					mutedSourceOutputRangesSec: [],
					slices: [],
					outputDurationMs: 1000,
					numChannels: 1,
				},
				1,
				deliver,
			);
			expect(deliver).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it.each([
		1, 2,
	])("measures the full mix and reaches the target with %i output channels", async (numChannels) => {
		const processor = new AudioProcessor() as unknown as OfflineRenderTestHarness;
		processor.setLoudnessTarget(-14);
		const sampleRate = 48_000;
		const tone = new Float32Array(sampleRate);
		for (let index = 0; index < tone.length; index += 1) {
			tone[index] = 0.05 * Math.sin((2 * Math.PI * 1000 * index) / sampleRate);
		}
		let renderCount = 0;
		const originalOfflineAudioContext = globalThis.OfflineAudioContext;
		(
			globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }
		).OfflineAudioContext = class {
			startRendering() {
				renderCount += 1;
				return Promise.resolve(
					fakeAudioBuffer(Array.from({ length: numChannels }, () => tone.slice())),
				);
			}
		} as unknown as typeof OfflineAudioContext;

		try {
			const output: Float32Array[] = [];
			await processor.renderChunked(
				{
					mainBufferEntry: null,
					companionEntries: [],
					regionEntries: [],
					mutedSourceOutputRangesSec: [],
					slices: [],
					outputDurationMs: 1000,
					numChannels,
				},
				1,
				async (rendered) => {
					for (let i = 0; i < numChannels; i++) output.push(rendered.getChannelData(i));
				},
			);

			expect(renderCount).toBe(2);
			// A single 1 kHz tone has a 3 dB crest factor. A second identical channel cancels that difference.
			expect(measureIntegratedLoudness(output, sampleRate)).toBeCloseTo(-14, 1);
			expect(20 * Math.log10(Math.max(...output[0]))).toBeCloseTo(
				numChannels === 1 ? -10.99 : -14,
				1,
			);
			const peak = Math.max(...output.map((channel) => Math.max(...channel.map(Math.abs))));
			expect(peak).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-6);
		} finally {
			(
				globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }
			).OfflineAudioContext = originalOfflineAudioContext;
		}
	});
});

describe("AudioProcessor passthroughAudioStream", () => {
	class TestAudioProcessor extends AudioProcessor {
		passthrough = this.passthroughAudioStream;
	}

	it("preserves non-zero initial audio timestamps without offsetting", async () => {
		const processor = new TestAudioProcessor();
		const sentChunks: EncodedAudioChunk[] = [];
		const muxer = {
			addAudioChunk: vi.fn().mockImplementation(async (chunk: EncodedAudioChunk) => {
				sentChunks.push(chunk);
			}),
		};

		const chunk1 = {
			timestamp: 2_000_000,
			type: "key" as const,
			byteLength: 10,
			copyTo: vi.fn(),
		} as unknown as EncodedAudioChunk;

		const stream = new ReadableStream<EncodedAudioChunk>({
			start(controller) {
				controller.enqueue(chunk1);
				controller.close();
			},
		});

		const result = await processor.passthrough(
			stream,
			{ codec: "mp4a.40.2", sampleRate: 48_000, numberOfChannels: 2 },
			muxer as never,
		);

		expect(result).toBe(true);
		expect(sentChunks).toHaveLength(1);
		expect(sentChunks[0].timestamp).toBe(2_000_000);
		// Direct reference equality: chunk was passed through without cloning
		expect(sentChunks[0]).toBe(chunk1);
	});
});
