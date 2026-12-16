import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioMediaProcessor } from "./audioMediaProcessor";
import { DECODE_BACKPRESSURE_LIMIT } from "./audioProcessorShared";

const packetCount = DECODE_BACKPRESSURE_LIMIT + 2;
const closeFrame = vi.fn();
const destroyDemuxer = vi.fn();

type DemuxedSource = {
	packets: number;
	firstPacketUs: number;
	packetUs: number;
	/** The audio streams getMediaInfo() lists, and the index of the one read("audio") decodes. */
	streams: { index: number; codec_type_string: "audio"; start_time: number }[];
	decoded: number;
};

const opusSource: DemuxedSource = {
	packets: packetCount,
	firstPacketUs: 0,
	packetUs: 20_000,
	streams: [{ index: 0, codec_type_string: "audio", start_time: 0 }],
	decoded: 0,
};
let demuxed = opusSource;

vi.mock("web-demuxer", () => ({
	WebDemuxer: class {
		async load() {}

		async getDecoderConfig() {
			return { codec: "opus", numberOfChannels: 1, sampleRate: 48_000 };
		}

		async getMediaInfo() {
			return { streams: demuxed.streams };
		}

		async getMediaStream() {
			return demuxed.streams[demuxed.decoded];
		}

		read() {
			return new ReadableStream({
				start(controller) {
					for (let index = 0; index < demuxed.packets; index++) {
						controller.enqueue({
							timestamp: demuxed.firstPacketUs + index * demuxed.packetUs,
						});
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
}

class TestAudioBuffer {
	private readonly samples: Float32Array;

	constructor({ length }: AudioBufferOptions) {
		this.samples = new Float32Array(length);
	}

	getChannelData() {
		return this.samples;
	}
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

/** Decodes each packet into 1024 frames whose samples hold their frame number. */
class NumberedAudioDecoder {
	state: CodecState = "unconfigured";
	decodeQueueSize = 0;
	ondequeue: (() => void) | null = null;
	private decodedFrames = 0;

	constructor(private readonly callbacks: AudioDecoderInit) {}

	configure() {
		this.state = "configured";
	}

	decode() {
		const firstFrame = this.decodedFrames;
		this.decodedFrames += 1024;
		this.callbacks.output({
			numberOfFrames: 1024,
			numberOfChannels: 1,
			format: "f32-planar",
			allocationSize: () => 1024 * Float32Array.BYTES_PER_ELEMENT,
			copyTo: (bytes: ArrayBuffer) => {
				const samples = new Float32Array(bytes);
				for (let frame = 0; frame < samples.length; frame++) {
					samples[frame] = firstFrame + frame;
				}
			},
			close: () => {},
		} as unknown as AudioData);
	}

	async flush() {}

	close() {
		this.state = "closed";
	}
}

beforeEach(() => {
	demuxed = opusSource;
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal("AudioBuffer", TestAudioBuffer);
});

afterEach(() => vi.unstubAllGlobals());

it("drains the source audio decoder when input capacity changes before output", async () => {
	vi.stubGlobal("AudioDecoder", BufferedAudioDecoder);

	const result = await new TestAudioMediaProcessor().streamDecode(
		"https://recordly.example/source.opus",
	);

	expect(result?.getChannelData(0)).toEqual(new Float32Array(packetCount).fill(0.25));
	expect(closeFrame).toHaveBeenCalledOnce();
	expect(destroyDemuxer).toHaveBeenCalledOnce();
}, 1500);

it("trims AAC priming by the start of the track it decodes, not the first audio track", async () => {
	// The first track starts 100 ms late. The second is the default, which read("audio")
	// decodes, and its first packet holds the 1024 priming frames before 0.
	demuxed = {
		packets: 6,
		firstPacketUs: -21_333,
		packetUs: 21_333,
		streams: [
			{ index: 0, codec_type_string: "audio", start_time: 0.078 },
			{ index: 1, codec_type_string: "audio", start_time: 0 },
		],
		decoded: 1,
	};
	vi.stubGlobal("AudioDecoder", NumberedAudioDecoder);

	const result = await new TestAudioMediaProcessor().streamDecode(
		"https://recordly.example/two-tracks.m4a",
	);

	const samples = result?.getChannelData(0);
	expect(samples?.length).toBe(5 * 1024);
	expect(samples?.[0]).toBe(1024);
});
