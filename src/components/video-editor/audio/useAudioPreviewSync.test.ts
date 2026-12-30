import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveMediaElementSource } from "@/lib/exporter/localMediaSource";
import { useAudioPreviewSync } from "./useAudioPreviewSync";

const harness = vi.hoisted(() => ({
	effects: [] as (() => void | (() => void))[],
	refs: [] as { current: unknown }[],
	index: 0,
	loaded: vi.fn(),
}));
vi.mock("react", () => ({
	useCallback: (callback: unknown) => callback,
	useMemo: (factory: () => unknown) => factory(),
	useEffect: (effect: () => void) => harness.effects.push(effect),
	useRef: (value: unknown) => {
		const index = harness.index++;
		harness.refs[index] ??= { current: value };
		return harness.refs[index];
	},
	useState: () => [0, harness.loaded],
}));
vi.mock("@/lib/exporter/localMediaSource", () => ({
	resolveMediaElementSource: vi.fn(async () => ({ src: "file:///audio.wav", revoke: vi.fn() })),
}));
vi.mock("../videoPlayback/playbackRate", () => ({
	supportsPreviewPlaybackRate: (rate: number) => rate <= 16,
}));

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	harness.effects = [];
	harness.refs = [];
	harness.index = 0;
	harness.loaded.mockClear();
});

it.each([
	{
		name: "keeps healthy 4x playback running",
		rate: 4,
		updates: [
			{ wallTime: 300, timelineTime: 0.3, audioTime: 1.15 },
			{ wallTime: 600, timelineTime: 0.6, audioTime: 2.35 },
			{ wallTime: 900, timelineTime: 0.9, audioTime: 3.55 },
		],
		expectedSeeks: [],
	},
	{
		name: "keeps audio playing when the timeline falls behind during a delayed render",
		rate: 1,
		updates: [
			{ wallTime: 300, timelineTime: 0.3, audioTime: 0.28 },
			{ wallTime: 550, timelineTime: 0.4, audioTime: 0.38 },
			{ wallTime: 630, timelineTime: 0.62, audioTime: 0.65 },
			{ wallTime: 750, timelineTime: 0.74, audioTime: 0.77 },
		],
		expectedSeeks: [],
	},
	{
		name: "resyncs immediately after a forward timeline seek at 2x",
		rate: 2,
		updates: [{ wallTime: 200, timelineTime: 0.5, audioTime: 0.4, seekVersion: 1 }],
		expectedSeeks: [1],
	},
	{
		name: "resyncs after a backward timeline seek",
		rate: 1,
		updates: [
			{ wallTime: 300, timelineTime: 0.3, audioTime: 0.28 },
			{ wallTime: 320, timelineTime: 0.1, audioTime: 0.3 },
		],
		expectedSeeks: [0.1],
	},
	{
		name: "resyncs after a backward seek that follows a delayed render",
		rate: 1,
		updates: [
			{ wallTime: 1000, timelineTime: 1, audioTime: 1 },
			{ wallTime: 1400, timelineTime: 1.1, audioTime: 1.4, seekVersion: 1 },
			{ wallTime: 1500, timelineTime: 1.2, audioTime: 1.17, seekVersion: 1 },
		],
		expectedSeeks: [1.1],
	},
	{
		name: "resyncs companion audio that has drifted beyond its playing tolerance",
		rate: 1,
		updates: [{ wallTime: 500, timelineTime: 0.5, audioTime: 1.5 }],
		expectedSeeks: [0.5],
	},
	{
		name: "resyncs promptly at a source discontinuity",
		rate: 4,
		updates: [
			{ wallTime: 300, timelineTime: 0.3, audioTime: 1.15 },
			{ wallTime: 330, timelineTime: 0.33, audioTime: 1.32, sourceTime: 8 },
		],
		expectedSeeks: [8],
	},
])("$name", async ({ rate, updates, expectedSeeks }) => {
	let wallTimeMs = 0;
	vi.spyOn(performance, "now").mockImplementation(() => wallTimeMs);
	let position = 0;
	const seeks: number[] = [];
	const audio = {
		src: "",
		dataset: {},
		duration: 30,
		playbackRate: 1,
		paused: false,
		seeking: false,
		volume: 1,
		get currentTime() {
			return position;
		},
		set currentTime(time: number) {
			position = time;
			seeks.push(time);
		},
		load: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		pause: vi.fn(),
		play: vi.fn().mockResolvedValue(undefined),
	};
	vi.stubGlobal("Audio", function () {
		return audio;
	});
	vi.stubGlobal(
		"AudioContext",
		class {
			state = "running";
			destination = {};
			createGain() {
				return { gain: { value: 1 }, connect: vi.fn() };
			}
		},
	);
	const render = (timelineTime: number, sourceTime = timelineTime * rate, seekVersion = 0) => {
		harness.index = 0;
		harness.effects = [];
		// biome-ignore lint/correctness/useHookAtTopLevel: the mocked React harness explicitly simulates successive renders.
		useAudioPreviewSync({
			clipRegions: [],
			audioRegions: [],
			previewVolume: 1,
			isPlaying: true,
			currentTime: sourceTime,
			timelineTime,
			previewSeekVersion: seekVersion,
			duration: 30,
			sourcePlaybackRate: rate,
			previewSourceAudioFallbackPaths: ["/audio.system.wav"],
			sourceAudioFallbackStartDelayMsByPath: { "/audio.system.wav": 0 },
			sourceAudioResourceVersion: 0,
			isCurrentClipMuted: false,
			getSourceTrackPreviewGain: () => 1,
			onSourceFallbackLoadError: vi.fn(),
		});
	};
	render(0);
	for (const effect of harness.effects) effect();
	await Promise.resolve();
	harness.effects.at(-1)?.();
	await Promise.resolve();
	seeks.length = 0;
	for (const update of updates) {
		wallTimeMs = update.wallTime;
		position = update.audioTime;
		render(update.timelineTime, update.sourceTime, update.seekVersion);
		harness.effects.at(-1)?.();
	}
	expect(seeks).toEqual(expectedSeeks);
});

describe("imported preview audio loading", () => {
	function setup() {
		const audio = { src: "", volume: 1, pause: vi.fn() };
		vi.stubGlobal("Audio", function () {
			return audio;
		});
		const render = (audioPath: string, previewVolume = 1) => {
			harness.index = 0;
			harness.effects = [];
			useAudioPreviewSync({
				clipRegions: [],
				audioRegions: [{ id: "imported", startMs: 0, endMs: 10000, audioPath, volume: 1 }],
				previewVolume,
				isPlaying: false,
				currentTime: 0,
				timelineTime: 0,
				previewSeekVersion: 0,
				duration: 10,
				sourcePlaybackRate: 1,
				previewSourceAudioFallbackPaths: [],
				sourceAudioFallbackStartDelayMsByPath: {},
				sourceAudioResourceVersion: 0,
				isCurrentClipMuted: false,
				getSourceTrackPreviewGain: () => 1,
				onSourceFallbackLoadError: vi.fn(),
			});
			return harness.effects[0]();
		};
		return { audio, render };
	}

	it("keeps the in-flight load when only the volume changes", async () => {
		const { audio, render } = setup();
		const pending =
			Promise.withResolvers<Awaited<ReturnType<typeof resolveMediaElementSource>>>();
		const loaded = { src: "file:///imported.wav", revoke: vi.fn() };
		vi.mocked(resolveMediaElementSource).mockReturnValueOnce(pending.promise);
		const cleanup = render("/imported.wav");
		cleanup?.();
		render("/imported.wav", 0.5);
		pending.resolve(loaded);
		await pending.promise;
		expect(audio.src).toBe(loaded.src);
		expect(audio.volume).toBe(0.5);
		expect(loaded.revoke).not.toHaveBeenCalled();
	});

	it("discards obsolete loads even when the same path is selected again", async () => {
		const { audio, render } = setup();
		const first =
			Promise.withResolvers<Awaited<ReturnType<typeof resolveMediaElementSource>>>();
		const second =
			Promise.withResolvers<Awaited<ReturnType<typeof resolveMediaElementSource>>>();
		const latest = { src: "file:///latest.wav", revoke: vi.fn() };
		const obsolete = { src: "file:///obsolete.wav", revoke: vi.fn() };
		vi.mocked(resolveMediaElementSource)
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise)
			.mockResolvedValueOnce(latest);
		const cleanupFirst = render("/imported.wav");
		cleanupFirst?.();
		const cleanupSecond = render("/other.wav");
		cleanupSecond?.();
		render("/imported.wav");
		await Promise.resolve();
		expect(audio.src).toBe(latest.src);
		first.resolve(obsolete);
		second.resolve(obsolete);
		await first.promise;
		expect(audio.src).toBe(latest.src);
		expect(obsolete.revoke).toHaveBeenCalledTimes(2);
	});
});

describe("source preview playback ownership", () => {
	it.each([
		{
			name: "sub-second offset",
			muted: false,
			playing: true,
			rate: 1,
			time: 0.5,
			delay: 0,
			plays: true,
		},
		{
			name: "playing clip",
			muted: false,
			playing: true,
			rate: 1,
			time: 1,
			delay: 0,
			plays: true,
		},
		{
			name: "gap or muted clip",
			muted: true,
			playing: true,
			rate: 1,
			time: 1,
			delay: 0,
			plays: false,
		},
		{
			name: "paused clip",
			muted: false,
			playing: false,
			rate: 1,
			time: 1,
			delay: 0,
			plays: false,
		},
		{
			name: "unsupported rate",
			muted: false,
			playing: true,
			rate: 20,
			time: 1,
			delay: 0,
			plays: false,
		},
		{
			name: "before audio start",
			muted: false,
			playing: true,
			rate: 1,
			time: 0,
			delay: 1000,
			plays: false,
		},
		{
			name: "media end",
			muted: false,
			playing: true,
			rate: 1,
			time: 10,
			delay: 0,
			plays: false,
		},
		{
			name: "microphone before its recorded start",
			path: "/audio.mic.wav",
			muted: false,
			playing: true,
			rate: 1,
			time: 0.5,
			delay: 1500,
			plays: false,
		},
		{
			name: "microphone after its recorded start",
			path: "/audio.mic.wav",
			muted: false,
			playing: true,
			rate: 1,
			time: 3,
			delay: 1500,
			plays: true,
		},
		{
			name: "track starting beyond the visible recording",
			muted: false,
			playing: true,
			rate: 1,
			time: 5,
			delay: 12000,
			plays: false,
		},
	])("checks $name after a late source load", async ({
		path = "/audio.system.wav",
		muted,
		playing,
		rate,
		time,
		delay,
		plays,
	}) => {
		const audio = {
			src: "",
			dataset: {},
			duration: 10,
			currentTime: 0,
			playbackRate: 1,
			paused: true,
			volume: 1,
			load: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			pause: vi.fn(),
			play: vi.fn().mockResolvedValue(undefined),
		};
		vi.stubGlobal("Audio", function () {
			return audio;
		});
		vi.stubGlobal(
			"AudioContext",
			class {
				state = "running";
				destination = {};
				createGain() {
					return { gain: { value: 1 }, connect: vi.fn() };
				}
			},
		);
		// Execute mocked effects explicitly so the asynchronous load can finish between syncs.
		useAudioPreviewSync({
			audioRegions: [],
			clipRegions: [],
			previewVolume: 1,
			isPlaying: playing,
			currentTime: time,
			timelineTime: time,
			previewSeekVersion: 0,
			duration: 10,
			sourcePlaybackRate: rate,
			previewSourceAudioFallbackPaths: [path],
			sourceAudioFallbackStartDelayMsByPath: { [path]: delay },
			sourceAudioResourceVersion: 0,
			isCurrentClipMuted: muted,
			getSourceTrackPreviewGain: () => 1,
			onSourceFallbackLoadError: vi.fn(),
		});
		for (const effect of harness.effects) effect();
		await Promise.resolve();
		expect(harness.loaded).toHaveBeenCalledOnce();
		expect(audio.play).not.toHaveBeenCalled();
		harness.effects.at(-1)?.();
		await Promise.resolve();
		expect(audio.play).toHaveBeenCalledTimes(plays ? 1 : 0);
		if (plays) expect(audio.currentTime).toBeCloseTo(time - delay / 1000);
	});
});

describe("source preview seek completion", () => {
	class SeekingAudio extends EventTarget {
		src = "";
		dataset = {};
		duration = 10;
		playbackRate = 1;
		paused = true;
		seeking = false;
		volume = 1;
		position = 0;
		load = vi.fn();
		pause = vi.fn(() => {
			this.paused = true;
		});
		play = vi.fn(async () => {
			this.paused = false;
		});
		get currentTime() {
			return this.position;
		}
		set currentTime(time: number) {
			this.position = time;
			this.seeking = true;
		}
		finishSeek() {
			this.seeking = false;
			this.dispatchEvent(new Event("seeked"));
		}
	}

	function setup() {
		const audio = new SeekingAudio();
		vi.stubGlobal("Audio", function () {
			return audio;
		});
		vi.stubGlobal(
			"AudioContext",
			class {
				state = "running";
				destination = {};
				createGain() {
					return { gain: { value: 1 }, connect: vi.fn() };
				}
			},
		);
		const render = (playing = true, muted = false, time = 2) => {
			harness.index = 0;
			harness.effects = [];
			useAudioPreviewSync({
				clipRegions: [],
				audioRegions: [],
				previewVolume: 1,
				isPlaying: playing,
				currentTime: time,
				timelineTime: time,
				previewSeekVersion: 0,
				duration: 10,
				sourcePlaybackRate: 1,
				previewSourceAudioFallbackPaths: ["/audio.system.wav"],
				sourceAudioFallbackStartDelayMsByPath: { "/audio.system.wav": 0 },
				sourceAudioResourceVersion: 0,
				isCurrentClipMuted: muted,
				getSourceTrackPreviewGain: () => 1,
				onSourceFallbackLoadError: vi.fn(),
			});
		};
		return { audio, render };
	}

	it("skips the muted interval before resuming a contiguous source track", async () => {
		const { audio, render } = setup();
		render();
		for (const effect of harness.effects) effect();
		await Promise.resolve();
		audio.position = 2;
		audio.paused = false;
		render(true, true);
		harness.effects.at(-1)?.();
		expect(audio.paused).toBe(true);

		render(true, false, 2.4);
		const cleanup = harness.effects.at(-1)?.();
		await Promise.resolve();
		expect(audio.currentTime).toBeCloseTo(2.4);
		expect(audio.play).not.toHaveBeenCalled();
		audio.finishSeek();
		await Promise.resolve();
		expect(audio.play).toHaveBeenCalledOnce();
		cleanup?.();
	});

	it("waits for native seeking to finish and resumes without another timeline update", async () => {
		const { audio, render } = setup();
		render();
		for (const effect of harness.effects) effect();
		await Promise.resolve();
		const cleanup = harness.effects.at(-1)?.();
		await Promise.resolve();
		expect(audio.seeking).toBe(true);
		expect(audio.play).not.toHaveBeenCalled();
		audio.finishSeek();
		await Promise.resolve();
		expect(audio.play).toHaveBeenCalledOnce();
		// Later seeked notifications must not restart an already-running track.
		audio.finishSeek();
		await Promise.resolve();
		expect(audio.play).toHaveBeenCalledOnce();
		cleanup?.();
	});

	it("pauses a playing source before seeking and restarts after seek completion", async () => {
		const { audio, render } = setup();
		render();
		for (const effect of harness.effects) effect();
		await Promise.resolve();
		audio.paused = false;
		audio.pause.mockClear();
		const cleanup = harness.effects.at(-1)?.();
		await Promise.resolve();
		expect(audio.pause).toHaveBeenCalledOnce();
		expect(audio.paused).toBe(true);
		expect(audio.play).not.toHaveBeenCalled();
		audio.finishSeek();
		await Promise.resolve();
		expect(audio.play).toHaveBeenCalledOnce();
		cleanup?.();
	});

	it.each([
		"pause",
		"mute",
		"unmount",
	])("does not resume abandoned seeking after %s", async (transition) => {
		const { audio, render } = setup();
		render();
		for (const effect of harness.effects) effect();
		await Promise.resolve();
		const cleanup = harness.effects.at(-1)?.();
		await Promise.resolve();
		expect(audio.seeking).toBe(true);
		cleanup?.();
		if (transition !== "unmount") {
			render(transition !== "pause", transition === "mute");
			harness.effects.at(-1)?.();
		}
		audio.finishSeek();
		await Promise.resolve();
		expect(audio.play).not.toHaveBeenCalled();
	});
});

describe("imported audio preview speed", () => {
	it.each([
		{ name: "stays at 1x under a 2x clip", matchClipSpeed: undefined, rate: 1, offset: 3 },
		{
			name: "does not restart a trimmed track at its exact end",
			matchClipSpeed: true,
			duration: 6.5,
			rate: null,
			offset: 6,
		},
		{
			name: "does not play beyond the imported file on a fast clip",
			matchClipSpeed: true,
			duration: 5,
			rate: null,
			offset: 6,
		},
		{
			name: "seeks back into the final 100 ms of an ended track before resuming",
			matchClipSpeed: true,
			duration: 6.6,
			ended: true,
			rate: 2,
			offset: 6,
		},
		{ name: "follows a 2x clip when matched", matchClipSpeed: true, rate: 2, offset: 6 },
		{
			name: "falls back to the maximum rate when behind",
			matchClipSpeed: true,
			rate: 16,
			offset: 48,
			speed: 16,
			drift: 0.1,
		},
		{
			name: "falls back to the minimum rate when ahead",
			matchClipSpeed: true,
			rate: 0.25,
			offset: 0.75,
			speed: 0.25,
			drift: -0.1,
		},
		{
			name: "skips unsupported clip rates",
			matchClipSpeed: true,
			rate: null,
			offset: 60,
			speed: 20,
			drift: 0,
		},
	])("$name", (example) => {
		const {
			matchClipSpeed,
			rate,
			offset,
			speed = 2,
			drift = 0,
			duration = 80,
			ended = false,
		} = example;
		let playbackRate = 1;
		const audio = {
			src: "",
			dataset: {},
			duration,
			ended,
			currentTime: drift ? offset + 0.5 - drift : 0,
			get playbackRate() {
				return playbackRate;
			},
			set playbackRate(value: number) {
				if (value > 16 || value < 0.25)
					throw new DOMException("Unsupported", "NotSupportedError");
				playbackRate = value;
			},
			paused: true,
			volume: 1,
			load: vi.fn(),
			pause: vi.fn(),
			play: vi.fn().mockResolvedValue(undefined),
		};
		if (ended) audio.currentTime = duration;
		vi.stubGlobal("Audio", function () {
			return audio;
		});
		useAudioPreviewSync({
			audioRegions: [
				{
					id: "music",
					sourceStartMs: 500,
					startMs: 0,
					endMs: 10_000,
					audioPath: "/music.mp3",
					volume: 1,
					matchClipSpeed,
				},
			],
			clipRegions: [{ id: "clip-1", startMs: 0, endMs: 5000, sourceStartMs: 0, speed }],
			previewVolume: 1,
			isPlaying: true,
			currentTime: 6,
			timelineTime: 3,
			previewSeekVersion: 0,
			duration: 10,
			sourcePlaybackRate: speed,
			previewSourceAudioFallbackPaths: [],
			sourceAudioFallbackStartDelayMsByPath: {},
			sourceAudioResourceVersion: 0,
			isCurrentClipMuted: false,
			getSourceTrackPreviewGain: () => 1,
			onSourceFallbackLoadError: vi.fn(),
		});
		for (const effect of harness.effects) effect();
		if (rate === null) {
			expect(audio.play).not.toHaveBeenCalled();
			return;
		}
		expect(audio.currentTime).toBeCloseTo(offset + 0.5 - drift);
		expect(audio.playbackRate).toBe(rate);
		expect(audio.play).toHaveBeenCalledOnce();
	});
});
