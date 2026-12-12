import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForwardFrameSource } from "./forwardFrameSource";
import { getVideoDecoderConfig } from "./videoDecoderConfig";
import { loadVideoDemuxerMetadata } from "./videoDemuxerMetadata";

vi.mock("./videoDecoderConfig", () => ({ getVideoDecoderConfig: vi.fn() }));
vi.mock("./videoDemuxerMetadata", () => ({ loadVideoDemuxerMetadata: vi.fn() }));

function stubStalledReader() {
	const noReply = () => new Promise<void>(() => {});
	const cancel = vi.fn(noReply);
	const demuxer = {
		wasmWorker: new EventTarget(),
		read: vi.fn(() => new ReadableStream({ pull: noReply, cancel })),
		destroy: vi.fn(),
	};
	vi.mocked(loadVideoDemuxerMetadata).mockResolvedValue({
		demuxer,
		mediaInfo: { duration: 6, streams: [{ codec_type_string: "video", codec_string: "avc" }] },
	} as unknown as Awaited<ReturnType<typeof loadVideoDemuxerMetadata>>);
	return { demuxer, cancel };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal(
		"VideoDecoder",
		class {
			state = "configured";
			configure() {}
			close() {
				this.state = "closed";
			}
		},
	);
	vi.mocked(getVideoDecoderConfig).mockResolvedValue({ codec: "avc1.42001e" });
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("forward-only renderer media", () => {
	it("times out waiting for frame one and terminates a reader that won't acknowledge cancellation", async () => {
		const { demuxer, cancel } = stubStalledReader();
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/webcam.mp4");
		const frame = expect(source.getFrameAtTime(0)).rejects.toMatchObject({
			name: "TimeoutError",
			message: "Timed out waiting for the first decoded frame",
		});
		await vi.advanceTimersByTimeAsync(8_000);
		await frame;
		source.destroy();
		expect(cancel).toHaveBeenCalledOnce();
		expect(demuxer.destroy).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("leaves a pending frame wait immediately when the renderer cancels", async () => {
		const { demuxer } = stubStalledReader();
		const renderer = new AbortController();
		const source = new ForwardFrameSource(renderer.signal);
		await source.initialize("/tmp/wallpaper.mp4");
		const frame = expect(source.getFrameAtTime(0)).rejects.toMatchObject({
			name: "AbortError",
		});
		renderer.abort();
		await frame;
		source.destroy();
		expect(demuxer.destroy).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("surfaces a worker crash during the frame wait without waiting for the timeout", async () => {
		const { demuxer } = stubStalledReader();
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/wallpaper.mp4");
		const frame = expect(source.getFrameAtTime(0)).rejects.toThrow("VIDEO_READER_WORKER_ERROR");
		demuxer.wasmWorker.dispatchEvent(new Event("error"));
		await frame;
		source.destroy();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("forward-only decode backpressure", () => {
	// A hardware decoder that accepts its whole queue later and needs 20 chunks before frame one.
	function stubBufferingDecoder({ dequeueEvents }: { dequeueEvents: boolean }) {
		vi.stubGlobal(
			"VideoDecoder",
			class {
				state = "configured";
				decodeQueueSize = 0;
				ondequeue: (() => void) | null = null;
				private accepted = 0;
				private readonly output: (frame: unknown) => void;
				constructor(init: { output: (frame: unknown) => void }) {
					this.output = init.output;
				}
				configure() {}
				decode() {
					this.decodeQueueSize++;
					setTimeout(() => {
						if (this.state !== "configured" || this.decodeQueueSize === 0) return;
						this.accepted += this.decodeQueueSize;
						this.decodeQueueSize = 0;
						if (dequeueEvents) this.ondequeue?.();
						if (this.accepted >= 20) this.output({ timestamp: 0, close() {} });
					}, 1);
				}
				flush() {
					return Promise.resolve();
				}
				close() {
					this.state = "closed";
				}
			},
		);
		vi.stubGlobal(
			"VideoFrame",
			class {
				constructor(readonly source: { timestamp: number }) {}
				close() {}
			},
		);
		let sent = 0;
		const demuxer = {
			wasmWorker: new EventTarget(),
			read: vi.fn(
				() =>
					new ReadableStream({
						pull(controller) {
							if (sent++ < 60) controller.enqueue({ byteLength: 1 });
							else controller.close();
						},
					}),
			),
			destroy: vi.fn(),
		};
		vi.mocked(loadVideoDemuxerMetadata).mockResolvedValue({
			demuxer,
			mediaInfo: {
				duration: 6,
				streams: [{ codec_type_string: "video", codec_string: "avc" }],
			},
		} as unknown as Awaited<ReturnType<typeof loadVideoDemuxerMetadata>>);
	}

	it.each([
		["dequeue events", true],
		["no dequeue events", false],
	])("keeps feeding a decoder that drains its queue before frame one (%s)", async (_, events) => {
		stubBufferingDecoder({ dequeueEvents: events });
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/webcam.mp4");
		const frame = expect(source.getFrameAtTime(0)).resolves.toBeInstanceOf(VideoFrame);
		// Well before the 8 s first-frame deadline that the old feed loop always hit.
		await vi.advanceTimersByTimeAsync(1_000);
		await frame;
		source.destroy();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("seeking renderer media", () => {
	// Chunks at 30 fps from `times` (seconds); read() starts at the keyframe (every 15th
	// chunk) before the requested time, like web-demuxer's backward seek.
	function stubSeekableSource(times: number[]) {
		let decodes = 0;
		let failDecoder: (error: DOMException) => void;
		vi.stubGlobal(
			"VideoDecoder",
			class {
				state = "unconfigured";
				decodeQueueSize = 0;
				ondequeue: (() => void) | null = null;
				constructor(
					private readonly init: {
						output: (frame: unknown) => void;
						error: (error: DOMException) => void;
					},
				) {
					failDecoder = (error) => {
						this.state = "closed";
						this.init.error(error);
					};
				}
				configure() {
					this.state = "configured";
				}
				reset() {
					this.state = "unconfigured";
				}
				decode(chunk: { timestamp: number }) {
					decodes++;
					this.init.output({ timestamp: chunk.timestamp, close() {} });
				}
				flush() {
					return Promise.resolve();
				}
				close() {
					this.state = "closed";
				}
			},
		);
		vi.stubGlobal(
			"VideoFrame",
			class {
				constructor(readonly source: { timestamp: number }) {}
				close() {}
			},
		);
		const demuxer = {
			wasmWorker: new EventTarget(),
			read: vi.fn((_type: string, start: number) => {
				const first = times.findLastIndex(
					(time, index) => index % 15 === 0 && time <= start,
				);
				let next = Math.max(0, first);
				return new ReadableStream({
					pull(controller) {
						if (next < times.length)
							controller.enqueue({
								timestamp: Math.round(times[next++] * 1_000_000),
							});
						else controller.close();
					},
				});
			}),
			destroy: vi.fn(),
		};
		const duration = times[times.length - 1];
		vi.mocked(loadVideoDemuxerMetadata).mockResolvedValue({
			demuxer,
			mediaInfo: {
				duration,
				streams: [{ codec_type_string: "video", codec_string: "avc", duration }],
			},
		} as unknown as Awaited<ReturnType<typeof loadVideoDemuxerMetadata>>);
		return {
			demuxer,
			decodes: () => decodes,
			failDecode: (error: DOMException) => failDecoder(error),
		};
	}
	const frameTimeSec = (frame: VideoFrame | null) =>
		(frame as unknown as { source: { timestamp: number } }).source.timestamp / 1_000_000;
	const at = async (source: ForwardFrameSource, time: number) => {
		const frame = source.getFrameAtTime(time);
		await vi.advanceTimersByTimeAsync(600);
		return frame;
	};

	it("seeks to a frame deep in the source instead of decoding everything before it", async () => {
		const { demuxer, decodes } = stubSeekableSource(
			Array.from({ length: 700 * 30 }, (_, i) => i / 30),
		);
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/library-sequence-webcam.mp4");
		expect(frameTimeSec(await at(source, 600))).toBeCloseTo(600, 1);
		expect(demuxer.read.mock.calls.map((call) => Math.round(call[1]))).toEqual([0, 600]);
		// Decoding from 0:00 would have submitted 18,000 chunks.
		expect(decodes()).toBeLessThan(200);
		source.destroy();
	});

	it("seeks back for a reordered clip instead of failing the layer", async () => {
		stubSeekableSource(Array.from({ length: 700 * 30 }, (_, i) => i / 30));
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/webcam.mp4");
		expect(frameTimeSec(await at(source, 600))).toBeCloseTo(600, 1);
		expect(frameTimeSec(await at(source, 300))).toBeCloseTo(300, 1);
		expect(frameTimeSec(await at(source, 300.5))).toBeCloseTo(300.5, 1);
		source.destroy();
	});

	it("reports a closed decoder failure when a later clip seeks backward", async () => {
		const { failDecode } = stubSeekableSource(Array.from({ length: 60 }, (_, i) => i / 30));
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/webcam.mp4");
		try {
			expect(frameTimeSec(await at(source, 1))).toBeCloseTo(1, 1);
			failDecode(new DOMException("The decoder lost its context", "EncodingError"));
			await expect(source.getFrameAtTime(0.5)).rejects.toThrow(
				"VideoDecoder error: The decoder lost its context",
			);
		} finally {
			source.destroy();
		}
	});

	it("holds a frozen frame through a long recording gap without seeking repeatedly", async () => {
		// A webcam that froze for 45 s: frames to 13 s, then from 58 s.
		const times = [
			...Array.from({ length: 13 * 30 }, (_, i) => i / 30),
			...Array.from({ length: 2 * 30 }, (_, i) => 58 + i / 30),
		];
		const { demuxer } = stubSeekableSource(times);
		const source = new ForwardFrameSource();
		await source.initialize("/tmp/webcam.mp4");
		for (let time = 0; time < 59; time += 0.5) {
			// Nearest frame: the last frozen one until the gap's midpoint, then the next.
			const expected = time < 13 ? time : time < 35.5 ? 13 - 1 / 30 : Math.max(58, time);
			expect(frameTimeSec(await at(source, time))).toBeCloseTo(expected, 1);
		}
		expect(demuxer.read).toHaveBeenCalledOnce();
		source.destroy();
	});
});
