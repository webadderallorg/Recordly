import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceAudioTrackSettings } from "@/components/video-editor/types";
import { OfflineAudioProcessor } from "./offlineAudioProcessor";

const buffer = { duration: 12, numberOfChannels: 2 } as AudioBuffer;
class TestAudioProcessor extends OfflineAudioProcessor {
	prepare = this.prepareOfflineRender.bind(this);
	schedule = this.scheduleBufferThroughTimeline.bind(this);
	scheduleOverlay = this.scheduleRegionForChunk.bind(this);
	render = this.renderChunked.bind(this);
	decodeAudioFromUrl = vi.fn(async (_url: string): Promise<AudioBuffer | null> => buffer);
	protected getMediaDurationSec = vi.fn(async () => 12);
	protected stretchAudioBuffer = vi.fn(() => buffer);
	get stretches() {
		return this.stretchAudioBuffer.mock.calls;
	}
}
const clips = [
	{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 3 },
	{ id: "b", startMs: 2000, endMs: 4000, sourceStartMs: 6000, speed: 3 },
];
function context() {
	const starts: ReturnType<typeof vi.fn>[] = [];
	const gains: Array<{ value: number }> = [];
	return {
		starts,
		gains,
		ctx: {
			destination: {},
			createGain: () => {
				const gain = { value: 1 };
				gains.push(gain);
				return { gain, connect: vi.fn() };
			},
			createBufferSource: () => {
				const start = vi.fn();
				starts.push(start);
				return { playbackRate: { value: 1 }, connect: vi.fn(), start };
			},
		} as unknown as OfflineAudioContext,
	};
}

describe("clip audio timeline", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("identifies an unreadable microphone on a video-only recording", async () => {
		const processor = new TestAudioProcessor();
		processor.decodeAudioFromUrl.mockResolvedValue(null);
		await expect(
			processor.prepare("file:///tmp/source.mp4", [], [], [], ["/tmp/source.mic.wav"]),
		).rejects.toThrow(/microphone/i);
	});

	it.each([
		"mic",
		"system",
	] as const)("skips unreadable muted %s audio but keeps its counterpart", async (muted) => {
		const processor = new TestAudioProcessor(undefined, true);
		const video = "file:///tmp/source.mp4";
		const mic = "/tmp/source.mic.wav";
		const missing = muted === "mic" ? mic : video;
		processor.decodeAudioFromUrl.mockImplementation(async (url) =>
			url === missing ? null : buffer,
		);
		const prepared = await processor.prepare(video, [], [], [], [mic], undefined, {
			[muted]: { volume: 0, normalize: true },
		});
		expect(processor.decodeAudioFromUrl).toHaveBeenCalledExactlyOnceWith(
			muted === "mic" ? video : mic,
		);
		expect(Boolean(prepared.mainBufferEntry)).toBe(muted === "mic");
		expect(prepared.companionEntries).toHaveLength(muted === "system" ? 1 : 0);
		expect(prepared.outputDurationMs).toBe(12000);
	});

	it("preserves video timing when the only source track is silent", async () => {
		const processor = new TestAudioProcessor(undefined, true);
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			{
				mixed: { volume: 0, normalize: false },
			},
		);
		expect(processor.decodeAudioFromUrl).not.toHaveBeenCalled();
		expect(prepared.outputDurationMs).toBe(12000);
	});

	it("skips a recording silenced by every clip override", async () => {
		const processor = new TestAudioProcessor(undefined, true);
		const silent = { mixed: { volume: 0, normalize: false } };
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			undefined,
			clips,
			{ a: silent, b: silent },
		);
		expect(processor.decodeAudioFromUrl).not.toHaveBeenCalled();
		expect(prepared.outputDurationMs).toBe(4000);
	});

	it("skips a clip-muted track until an audible clip overrides its gain", async () => {
		const processor = new TestAudioProcessor(undefined, false);
		processor.decodeAudioFromUrl.mockResolvedValue(null);
		const prepare = (muted: boolean) =>
			processor.prepare(
				"file:///tmp/source.mp4",
				[],
				[],
				[],
				["/tmp/source.mic.wav"],
				undefined,
				{ mic: { volume: 0, normalize: false } },
				[clips[0], { ...clips[1], muted }],
				{ b: { mic: { volume: 1, normalize: false } } },
			);
		expect((await prepare(true)).outputDurationMs).toBe(4000);
		expect(processor.decodeAudioFromUrl).not.toHaveBeenCalled();
		await expect(prepare(false)).rejects.toThrow(/microphone/i);
	});

	it.each([
		["source.mic.wav", "microphone"],
		["source.system.wav", "system"],
		["overlay.wav", "timeline"],
	])("rejects a partial mix when %s cannot be decoded", async (missing, label) => {
		const processor = new TestAudioProcessor(undefined, false);
		processor.decodeAudioFromUrl.mockImplementation(async (url: string) =>
			url.endsWith(missing) ? null : buffer,
		);
		await expect(
			processor.prepare(
				"file:///C:/source.mp4",
				[],
				[],
				[
					{
						audioPath: "C:/overlay.wav",
						startMs: 0,
						endMs: 1000,
						volume: 1,
						id: "overlay",
					},
				],
				["C:/source.system.wav", "C:/source.mic.wav"],
			),
		).rejects.toThrow(`${label} audio (${missing})`);
		expect(processor.decodeAudioFromUrl).not.toHaveBeenCalledWith("file:///C:/source.mp4");
	});

	it.each([
		true,
		false,
	])("keeps muted overlay timing without decoding it (embedded=%s)", async (embedded) => {
		const processor = new TestAudioProcessor(undefined, embedded);
		processor.decodeAudioFromUrl.mockImplementation(async (url) =>
			url.endsWith("missing.wav") ? null : buffer,
		);
		const result = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[{ id: "muted", audioPath: "/tmp/missing.wav", startMs: 0, endMs: 5000, volume: 0 }],
			[],
			undefined,
			undefined,
			clips,
		);
		expect(processor.decodeAudioFromUrl).not.toHaveBeenCalledWith("/tmp/missing.wav");
		expect(result.regionEntries).toEqual([]);
		expect(result.outputDurationMs).toBe(5000);
		expect(Boolean(result.mainBufferEntry)).toBe(embedded);
	});

	it("requires known embedded audio even with a playable overlay", async () => {
		const processor = new TestAudioProcessor(undefined, true);
		processor.decodeAudioFromUrl.mockResolvedValueOnce(null);
		await expect(
			processor.prepare(
				"file:///C:/source.mp4",
				[],
				[],
				[
					{
						audioPath: "C:/overlay.wav",
						startMs: 0,
						endMs: 1000,
						volume: 1,
						id: "overlay",
					},
				],
				[],
			),
		).rejects.toThrow("embedded recording audio (source.mp4)");
	});

	it("keeps both independent tracks when the recording itself has no audio", async () => {
		const processor = new TestAudioProcessor(undefined, false);
		const result = await processor.prepare(
			"file:///C:/source.mp4",
			[],
			[],
			[],
			["C:/source.system.wav", "C:/source.mic.wav"],
		);
		expect(result.mainBufferEntry).toBeNull();
		expect(result.companionEntries.map((entry) => entry.trackId)).toEqual(["system", "mic"]);
	});

	it.each<{
		mic: boolean;
		defaults: SourceAudioTrackSettings;
		overrides: SourceAudioTrackSettings;
		expected: number[];
	}>([
		{
			mic: true,
			defaults: {
				mixed: { volume: 0.1, normalize: false },
				system: { volume: 0.8, normalize: false },
			},
			overrides: {
				mixed: { volume: 0.2, normalize: false },
				system: { volume: 0.4, normalize: false },
			},
			expected: [0.4, 0.8],
		},
		{
			mic: false,
			defaults: {
				mixed: { volume: 0.8, normalize: false },
				system: { volume: 0.1, normalize: false },
			},
			overrides: {
				mixed: { volume: 0.4, normalize: false },
				system: { volume: 0.2, normalize: false },
			},
			expected: [0.4, 0.8],
		},
		{
			mic: true,
			defaults: { mixed: { volume: 0.1, normalize: false } },
			overrides: { mixed: { volume: 0.2, normalize: false } },
			expected: [1, 1],
		},
		{
			mic: false,
			defaults: { system: { volume: 0.1, normalize: false } },
			overrides: { system: { volume: 0.2, normalize: false } },
			expected: [1, 1],
		},
	])("uses the actual embedded track with mic=$mic despite stale settings", async ({
		mic,
		defaults,
		overrides,
		expected,
	}) => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			mic ? ["/tmp/source.mic.wav"] : [],
			undefined,
			defaults,
			[
				{ id: "override", startMs: 0, endMs: 1000, sourceStartMs: 0, speed: 1 },
				{ id: "default", startMs: 1000, endMs: 2000, sourceStartMs: 1000, speed: 1 },
			],
			{ override: overrides },
		);
		const { ctx, gains } = context();
		Object.assign(ctx, { startRendering: vi.fn(async () => ({ numberOfChannels: 0 })) });
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				constructor() {
					return ctx;
				}
			},
		);
		await processor.render(prepared, 2, vi.fn());
		expect(prepared.mainBufferEntry?.gain).toBe(expected[1]);
		expect(gains.slice(0, 2).map((gain) => gain.value)).toEqual(expected);
	});

	it("renders each retained clip with its own volume, normalization, speed and project defaults", async () => {
		const processor = new TestAudioProcessor();
		const retainedClips = [
			{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 4000, speed: 2 },
			{ id: "b", startMs: 1000, endMs: 2000, sourceStartMs: 0, speed: 1 },
			{ id: "muted", startMs: 2000, endMs: 3000, sourceStartMs: 1000, speed: 1, muted: true },
			{ id: "default", startMs: 3000, endMs: 4000, sourceStartMs: 2000, speed: 1 },
		];
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			{ mixed: { volume: 0.8, normalize: false } },
			retainedClips,
			{
				a: { mixed: { volume: 0.2, normalize: false } },
				b: { mixed: { volume: 0.5, normalize: true } },
			},
		);
		const { ctx, gains, starts } = context();
		Object.assign(ctx, { startRendering: vi.fn(async () => ({ numberOfChannels: 0 })) });
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				constructor() {
					return ctx;
				}
			},
		);
		await processor.render(prepared, 4, vi.fn());
		expect(gains.map((gain) => gain.value)).toEqual([0.2, 0.675, 0.8]);
		expect(starts.map((start) => start.mock.calls[0][0])).toEqual([0, 1, 3]);
		expect(processor.stretches.map((call) => call.slice(1, 5))).toEqual([
			[2, 4, 2, 1],
			[1, 0, 1, 1],
			[1, 2, 1, 1],
		]);
	});

	it("applies system overrides to embedded audio and independent microphone gains to sidecars", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			["/tmp/source.mic.wav"],
			undefined,
			{ system: { volume: 0.8, normalize: false }, mic: { volume: 0.3, normalize: false } },
			[{ id: "clip", startMs: 0, endMs: 1000, sourceStartMs: 1000, speed: 1 }],
			{
				clip: {
					system: { volume: 0.4, normalize: false },
					mic: { volume: 0.5, normalize: true },
				},
			},
		);
		const { ctx, gains } = context();
		Object.assign(ctx, { startRendering: vi.fn(async () => ({ numberOfChannels: 0 })) });
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				constructor() {
					return ctx;
				}
			},
		);
		await processor.render(prepared, 1, vi.fn());
		expect(gains.map((gain) => gain.value)).toEqual([0.4, 0.675]);
	});

	it("keeps the silent middle interval and schedules retained source at its timeline position", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			undefined,
			clips,
		);
		expect(prepared.outputDurationMs).toBe(4000);
		expect(prepared.slices).toEqual([
			{ sourceStartMs: 0, sourceEndMs: 3000, speed: 3, outputStartMs: 0 },
			{ sourceStartMs: 6000, sourceEndMs: 12000, speed: 3, outputStartMs: 2000 },
		]);
		const { starts, ctx } = context();
		processor.schedule(ctx, buffer, prepared.slices, 0);
		expect(starts.map((start) => start.mock.calls[0][0])).toEqual([0, 2]);
	});
	it("keeps independently placed music at 1x across the video gap", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[{ id: "music", audioPath: "/music.mp3", startMs: 500, endMs: 3500, volume: 1 }],
			[],
			undefined,
			undefined,
			clips,
		);
		const { starts, ctx } = context();
		processor.scheduleOverlay(ctx, prepared.regionEntries[0], 0, 4);
		expect(starts[0]).toHaveBeenCalledWith(0.5, 0, 3);
	});
	it("stretches matched music across chunks and keeps the gap at 1x", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[
				{
					id: "music",
					audioPath: "/music.mp3",
					startMs: 500,
					endMs: 3500,
					volume: 1,
					matchClipSpeed: true,
				},
			],
			[],
			undefined,
			undefined,
			clips,
		);
		const { starts, ctx } = context();
		processor.scheduleOverlay(ctx, prepared.regionEntries[0], 0, 2.5);
		processor.scheduleOverlay(ctx, prepared.regionEntries[0], 2.5, 1.5);
		expect(starts.map((start) => start.mock.calls[0])).toEqual([[0.5], [1, 1.5, 1], [2], [0]]);
		expect(processor.stretches.map(([, ...args]) => args.slice(0, 4))).toEqual([
			[3, 0, 1.5, 0.5],
			[3, 2.5, 1.5, 0.5],
			[3, 4, 3, 1],
		]);
	});
	it("schedules a clip correctly when its audio straddles an offline chunk boundary", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			undefined,
			clips,
		);
		const { starts, ctx } = context();
		processor.schedule(ctx, buffer, prepared.slices, 0, 1, 2.5, 1);
		expect(starts).toHaveLength(1);
		expect(starts[0]).toHaveBeenCalledWith(0);
	});
	it("an explicitly empty clip list schedules no source audio", async () => {
		const processor = new TestAudioProcessor();
		const prepared = await processor.prepare(
			"file:///tmp/source.mp4",
			[],
			[],
			[],
			[],
			undefined,
			undefined,
			[],
		);
		expect(prepared.slices).toEqual([]);
		expect(prepared.outputDurationMs).toBe(12000);
	});
});

it.each([8000, 48000])("keeps the end of a slow matched overlay audible at %i Hz", (sampleRate) => {
	class RealStretchProcessor extends OfflineAudioProcessor {
		stretch = this.stretchAudioBuffer.bind(this);
	}
	function createBuffer(_channels: number, length: number, rate: number) {
		const samples = new Float32Array(length);
		return {
			sampleRate: rate,
			numberOfChannels: 1,
			length,
			getChannelData: () => samples,
		} as unknown as AudioBuffer;
	}
	const input = createBuffer(1, 2 * sampleRate, sampleRate);
	input.getChannelData(0).fill(0.5, Math.floor(1.95 * sampleRate));
	const result = new RealStretchProcessor().stretch(input, 0.25, 0, 2, 8, {
		createBuffer,
	} as unknown as BaseAudioContext);
	expect(result.length).toBe(8 * sampleRate);
	const tail = result.getChannelData(0).slice(-sampleRate / 10);
	expect(Math.min(...tail)).toBeGreaterThan(0.45);
});

it("uses exact timeline boundaries for matched music despite rounded clip source times", async () => {
	const processor = new TestAudioProcessor();
	const prepared = await processor.prepare(
		"file:///tmp/source.mp4",
		[],
		[],
		[
			{
				id: "music",
				audioPath: "/music.mp3",
				startMs: 0,
				endMs: 4000,
				volume: 1,
				matchClipSpeed: true,
			},
		],
		[],
		undefined,
		undefined,
		[{ id: "slow", startMs: 0, endMs: 3002, sourceStartMs: 0, speed: 0.25 }],
	);
	expect(prepared.regionEntries[0].segments).toEqual([
		{ timelineStartMs: 0, timelineEndMs: 3002, audioOffsetMs: 0, speed: 0.25 },
		{ timelineStartMs: 3002, timelineEndMs: 4000, audioOffsetMs: 750.5, speed: 1 },
	]);
});
