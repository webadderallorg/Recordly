import { afterEach, expect, it, vi } from "vitest";
import { AudioMediaProcessor } from "./audioMediaProcessor";
import { DECODE_BACKPRESSURE_LIMIT } from "./audioProcessorShared";
import { type FinalizationProgressWatchdog, withFinalizationTimeout } from "./finalizationTimeout";

const loadWorker = vi.fn(async () => {});
let stalledStream: ReadableStream | undefined;
const packetCount = DECODE_BACKPRESSURE_LIMIT + 2;
const closeFrame = vi.fn();
const destroyDemuxer = vi.fn();

vi.mock("web-demuxer", () => ({
	WebDemuxer: class {
		load = loadWorker;

		async getDecoderConfig() {
			return { codec: "opus", numberOfChannels: 1, sampleRate: 48_000 };
		}

		read() {
			if (stalledStream) return stalledStream;
			return new ReadableStream({
				start(controller) {
					for (let index = 0; index < packetCount; index++) {
						controller.enqueue({ timestamp: index * 20_000 });
					}
					controller.close();
				},
			});
		}

		destroy() {
			destroyDemuxer();
		}
	},
}));

class TestAudioMediaProcessor extends AudioMediaProcessor {
	streamDecode = this.streamDecodeFromUrl;
	decodeSource = this.decodeAudioFromUrl;
	bulkDecodeFromUrl = vi.fn(async (): Promise<AudioBuffer | null> => null);
}

class BufferedAudioDecoder {
	state: CodecState = "unconfigured";
	decodeQueueSize = 0;
	ondequeue: (() => void) | null = null;
	private receivedPackets = 0;

	constructor(private readonly callbacks: AudioDecoderInit) {}

	configure() {
		this.state = "configured";
	}

	decode() {
		this.receivedPackets++;
		this.decodeQueueSize++;
		if (this.decodeQueueSize === DECODE_BACKPRESSURE_LIMIT + 1) {
			setTimeout(() => {
				this.decodeQueueSize = 0;
				this.ondequeue?.();
			}, 0);
		}
	}

	async flush() {
		this.callbacks.output({
			numberOfFrames: this.receivedPackets,
			numberOfChannels: 1,
			format: "f32-planar",
			allocationSize: () => this.receivedPackets * Float32Array.BYTES_PER_ELEMENT,
			copyTo: (bytes: ArrayBuffer) => new Float32Array(bytes).fill(0.25),
			close: closeFrame,
		} as unknown as AudioData);
	}

	close() {
		this.state = "closed";
	}
}

afterEach(() => {
	stalledStream = undefined;
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("falls back to bulk audio decoding if the demuxer worker never starts", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	loadWorker.mockImplementationOnce(() => new Promise<void>(() => {}));
	const processor = new TestAudioMediaProcessor();
	const recovered = { length: 48000 } as AudioBuffer;
	processor.bulkDecodeFromUrl.mockResolvedValue(recovered);
	destroyDemuxer.mockClear();
	const result = processor.decodeSource("https://recordly.example/source.opus");
	await vi.advanceTimersByTimeAsync(31_000);
	expect(destroyDemuxer).toHaveBeenCalledOnce();
	expect(await result).toBe(recovered);
});

it("recovers when a stalled packet reader never acknowledges cancellation", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal("AudioDecoder", BufferedAudioDecoder);
	const cancel = vi.fn(() => new Promise<void>(() => {}));
	stalledStream = new ReadableStream({ cancel });
	const processor = new TestAudioMediaProcessor();
	const recovered = { length: 48000 } as AudioBuffer;
	processor.bulkDecodeFromUrl.mockResolvedValue(recovered);
	destroyDemuxer.mockClear();
	const result = processor.decodeSource("https://recordly.example/source.opus");
	await vi.advanceTimersByTimeAsync(61_000);
	expect(cancel).toHaveBeenCalledOnce();
	expect(destroyDemuxer).toHaveBeenCalledOnce();
	expect(await result).toBe(recovered);
	expect(vi.getTimerCount()).toBe(0);
});

it("keeps the five-minute idle watchdog alive while a long source produces decoded frames", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal(
		"AudioBuffer",
		class {
			getChannelData() {
				return new Float32Array(packetCount * 3);
			}
		},
	);
	vi.stubGlobal(
		"AudioDecoder",
		class extends BufferedAudioDecoder {
			override async flush() {
				for (let i = 0; i < 3; i++) {
					await new Promise((resolve) => setTimeout(resolve, 120_000));
					await super.flush();
				}
			}
		},
	);
	let watchdog: FinalizationProgressWatchdog | null = null;
	const processor = new TestAudioMediaProcessor(() => watchdog?.refreshProgress());
	const result = withFinalizationTimeout({
		promise: processor.streamDecode("https://recordly.example/source.opus"),
		stage: "edited audio rendering",
		effectiveDurationSec: 1380,
		workload: "audio",
		progressAware: true,
		onWatchdogChanged: (value) => {
			watchdog = value;
		},
	});
	const check = expect(result).resolves.toBeTruthy();
	await vi.advanceTimersByTimeAsync(361_000);
	await check;
});

it("drains the source audio decoder when input capacity changes before output", async () => {
	closeFrame.mockClear();
	destroyDemuxer.mockClear();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal("AudioDecoder", BufferedAudioDecoder);
	vi.stubGlobal(
		"AudioBuffer",
		class {
			private readonly samples: Float32Array;

			constructor({ length }: AudioBufferOptions) {
				this.samples = new Float32Array(length);
			}

			getChannelData() {
				return this.samples;
			}
		},
	);

	const result = await new TestAudioMediaProcessor().streamDecode(
		"https://recordly.example/source.opus",
	);

	expect(result?.getChannelData(0)).toEqual(new Float32Array(packetCount).fill(0.25));
	expect(closeFrame).toHaveBeenCalledOnce();
	expect(destroyDemuxer).toHaveBeenCalledOnce();
}, 1500);

it("recovers an approved Windows sidecar when its media URL fails", async () => {
	class LocalProcessor extends AudioMediaProcessor {
		read = this.bulkDecodeFromUrl;
	}
	const readLocalFile = vi.fn(async () => ({
		success: true,
		data: new Uint8Array([9, 1, 2, 8]).subarray(1, 3),
	}));
	vi.stubGlobal("window", {
		electronAPI: {
			readLocalFile,
			getLocalMediaUrl: async () => ({ success: true, url: "https://media.invalid/expired" }),
		},
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 404 })),
	);
	const decode = vi.fn(async (bytes: ArrayBuffer) => ({ length: bytes.byteLength }));
	vi.stubGlobal(
		"OfflineAudioContext",
		class {
			decodeAudioData = decode;
		},
	);
	const processor = new LocalProcessor();
	expect(await processor.read("C:/source.mic.wav", 48000)).toEqual({ length: 2 });
	expect(readLocalFile).toHaveBeenCalledExactlyOnceWith("C:/source.mic.wav");
	expect(new Uint8Array(decode.mock.calls[0][0])).toEqual(new Uint8Array([1, 2]));
	expect(await processor.read("C:/source.mp4", 48000)).toBeNull();
	expect(readLocalFile).toHaveBeenCalledOnce();
});
