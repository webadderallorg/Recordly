import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	realpath: vi.fn(),
	lstat: vi.fn(),
	exec: vi.fn(),
	readFile: vi.fn(),
	stat: vi.fn(),
	rm: vi.fn(),
	companions: vi.fn(),
	delay: vi.fn(),
	session: vi.fn(),
	parakeet: vi.fn(),
	managedModel: vi.fn(),
	recordAppProcessDiagnostic: vi.fn(),
}));
vi.mock("node:child_process", () => ({
	execFile: (...args: unknown[]) => {
		const callback = args.pop() as (error: Error | null, result: unknown) => void;
		Promise.resolve()
			.then(() => mocks.exec(...args))
			.then(
				(result) => callback(null, result ?? { stderr: "" }),
				(error) => callback(error, undefined),
			);
	},
	spawnSync: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({
	default: {
		access: mocks.access,
		realpath: mocks.realpath,
		lstat: mocks.lstat,
		readFile: mocks.readFile,
		stat: mocks.stat,
		rm: mocks.rm,
	},
}));
vi.mock("../../appPaths", () => ({ USER_DATA_PATH: "/tmp" }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));
vi.mock("../ffmpeg/binary", () => ({ getFfmpegBinaryPath: () => "/ffmpeg" }));
vi.mock("../paths/binaries", () => ({ getBundledWhisperExecutableCandidates: () => ["/whisper"] }));
vi.mock("../project/session", () => ({ resolveRecordingSession: mocks.session }));
vi.mock("../recording/diagnostics", () => ({
	getUsableCompanionAudioCandidates: mocks.companions,
	getCompanionAudioStartDelayMs: mocks.delay,
}));
vi.mock("../register/exportDiagnostics", () => ({
	recordAppProcessDiagnostic: mocks.recordAppProcessDiagnostic,
}));
vi.mock("../utils", () => ({ normalizeVideoSourcePath: (value: string) => value }));

vi.mock("./parakeet", () => ({ transcribeParakeetAudio: mocks.parakeet }));
vi.mock("./captionModels", () => ({ resolveInstalledCaptionModel: mocks.managedModel }));
vi.mock("./parakeetModel", () => ({
	getParakeetModelStatus: async () => ({ success: true, exists: true, path: "/parakeet-model" }),
}));

import { detectRecordingSilenceIntervals, generateAutoCaptionsFromVideo } from "./generate";
import * as captionSegmentation from "./segment";

const options = { videoPath: "/video.mp4", whisperModelPath: "/model.bin" };
const srt = "1\n00:00:00,000 --> 00:00:02,000\nHello world.\n";
const json = JSON.stringify({
	transcription: [
		{
			offsets: { from: 0, to: 2000 },
			text: "Hello world.",
			tokens: [
				{ text: "Hello", offsets: { from: 0, to: 900 } },
				{ text: " world.", offsets: { from: 900, to: 2000 } },
			],
		},
	],
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.access.mockReset().mockResolvedValue(undefined);
	mocks.managedModel
		.mockReset()
		.mockResolvedValue({ id: "whisper-base", engine: "whisper", path: "/verified/base.bin" });
	mocks.session.mockReset().mockResolvedValue(null);
	mocks.companions.mockReset().mockResolvedValue([]);
	mocks.delay.mockReset().mockResolvedValue(null);
	mocks.exec.mockReset().mockResolvedValue({ stderr: "" });
	mocks.readFile
		.mockReset()
		.mockImplementation(async (file: string) => (file.endsWith(".json") ? json : srt));
	mocks.stat.mockReset().mockResolvedValue({ size: 44 + 2 * 32000 });
	mocks.rm.mockResolvedValue(undefined);
});

const whisperPath = path.resolve("/whisper");
const whisperCalls = () => mocks.exec.mock.calls.filter(([file]) => file === whisperPath);

describe("caption generation pipeline", () => {
	it.each([
		{ minutes: 2, expectedMinutes: 30 },
		{ minutes: 40, expectedMinutes: 120 },
	])("gives Whisper $expectedMinutes minutes for $minutes minutes of extracted PCM", async ({
		minutes,
		expectedMinutes,
	}) => {
		mocks.stat.mockResolvedValue({ size: 44 + minutes * 60 * 32_000 });
		await generateAutoCaptionsFromVideo(options);
		expect(whisperCalls()).toHaveLength(1);
		expect(whisperCalls()[0][2]).toMatchObject({ timeout: expectedMinutes * 60_000 });
	});

	it("transcribes both sidecars independently, preserving the microphone delay", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.system.wav", "/video.mic.wav"],
			},
		]);
		mocks.delay.mockResolvedValue(450);
		const result = await generateAutoCaptionsFromVideo(options);
		expect(result.audioSourceLabel).toBe("microphone and system audio");
		expect(whisperCalls()).toHaveLength(2);
		expect(mocks.exec.mock.calls.some(([, args]) => args.includes("/video.system.wav"))).toBe(
			true,
		);
		expect(mocks.exec.mock.calls[0][1]).toEqual(
			expect.arrayContaining(["-i", "/video.mic.wav", "-af", "adelay=450:all=1"]),
		);
	});

	it("falls back to embedded audio when the microphone cannot be extracted", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav"],
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("/video.mic.wav")) throw new Error("unreadable microphone");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledWith(
			"warn",
			expect.stringContaining(
				'"source":"microphone audio sidecar","reason":"extraction-failed"',
			),
		);
	});

	it.each([
		"",
		"0:a:0",
	])("reports no audio only for a missing FFmpeg stream (%s)", async (map) => {
		mocks.exec.mockRejectedValue(
			Object.assign(new Error("FFmpeg exited"), {
				code: 234,
				stderr: `Input #0, mov, from '/private/video.mp4':\r\nStream map '${map}' matches no streams.\r\n`,
			}),
		);
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow("No audio was found");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledExactlyOnceWith(
			"warn",
			'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"no-audio-stream","code":234}]}',
		);
		expect(whisperCalls()).toHaveLength(0);
	});

	it("reports an unreadable recording separately and omits its path", async () => {
		mocks.access.mockImplementation(async (file: string) => {
			if (file === options.videoPath)
				throw Object.assign(new Error("Access denied to /private/video.mp4"), {
					code: "EACCES",
				});
		});
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow("could not read");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledExactlyOnceWith(
			"warn",
			'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"source-unreadable","code":"EACCES"}]}',
		);
		expect(mocks.exec).not.toHaveBeenCalled();
	});

	it("reports an FFmpeg extraction failure even if another track has no audio", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "win32",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav"],
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			throw Object.assign(new Error("FFmpeg exited"), {
				code: 1,
				stderr: args.includes("/video.mic.wav")
					? "Invalid data found when processing input /private/recording.mic.wav"
					: "Stream map '' matches no streams.",
			});
		});
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow(
			"could not extract audio",
		);
		expect(mocks.recordAppProcessDiagnostic.mock.calls).toEqual([
			[
				"warn",
				'[caption-audio] {"outcome":"failed","failures":[{"source":"microphone audio sidecar","reason":"extraction-failed","code":1}]}',
			],
			[
				"warn",
				'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"no-audio-stream","code":1}]}',
			],
		]);
		expect(whisperCalls()).toHaveLength(0);
	});

	it("extracts mono audio, transcribes, segments word timings and cleans up", async () => {
		const result = await generateAutoCaptionsFromVideo(options);
		expect(result.cues[0].text).toBe("Hello world.");
		expect(result.cues[0].words).toHaveLength(2);
		expect(mocks.exec.mock.calls[0][1]).toEqual(
			expect.arrayContaining(["-ac", "1", "-ar", "16000"]),
		);
		expect(whisperCalls()).toHaveLength(1);
		expect(whisperCalls()[0][1]).toEqual(expect.arrayContaining(["-mc", "0"]));
		expect(mocks.rm).toHaveBeenCalledTimes(3);
	});

	it("uses the selected managed model over stale engine paths and requests word timestamps", async () => {
		const result = await generateAutoCaptionsFromVideo({
			videoPath: "/video.mp4",
			captionModelId: "whisper-base",
			engine: "parakeet",
			parakeetModelPath: "/stale/parakeet",
		});
		expect(mocks.managedModel).toHaveBeenCalledWith("whisper-base");
		expect(mocks.parakeet).not.toHaveBeenCalled();
		expect(whisperCalls()[0][1]).toEqual(
			expect.arrayContaining(["-m", "/verified/base.bin", "-ojf", "-l", "auto"]),
		);
		expect(result.cues[0].words?.[0]).toMatchObject({ text: "Hello", startMs: 0, endMs: 900 });
	});
	it("does not start transcription if the selected installation is unavailable", async () => {
		mocks.managedModel.mockRejectedValue(
			new Error("Download the selected caption model first."),
		);
		await expect(
			generateAutoCaptionsFromVideo({
				videoPath: "/video.mp4",
				captionModelId: "whisper-small",
			}),
		).rejects.toThrow("Download");
		expect(whisperCalls()).toHaveLength(0);
	});

	it("retries SRT only for a runtime that rejects full JSON", async () => {
		mocks.exec.mockImplementation(async (file: string, args: string[]) => {
			if (file === whisperPath && args.includes("-ojf"))
				throw new Error("unknown argument: -ojf");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues).toHaveLength(1);
		expect(whisperCalls()).toHaveLength(2);
		expect(whisperCalls()[1][1]).not.toContain("-ojf");
	});

	it("keeps transcription when optional silence detection fails", async () => {
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("-af")) throw new Error("silence filter failed");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
	});

	it("still returns the transcript when both segmentation attempts fail", async () => {
		const segment = vi
			.spyOn(captionSegmentation, "segmentCuesIntoPhrases")
			.mockImplementation(() => {
				throw new Error("segmentation unavailable");
			});
		try {
			expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe(
				"Hello world.",
			);
		} finally {
			segment.mockRestore();
		}
	});

	it("keeps Parakeet phrase boundaries and word timings when silence detection fails", async () => {
		mocks.managedModel.mockResolvedValue({
			id: "parakeet-v3",
			engine: "parakeet",
			path: "/verified/parakeet",
		});
		const words = [
			{ text: "Hello", startMs: 0, endMs: 900 },
			{ text: "world.", startMs: 1000, endMs: 1800, leadingSpace: true },
			{ text: "Next", startMs: 2500, endMs: 3000, leadingSpace: true },
			{ text: "phrase.", startMs: 3100, endMs: 3900, leadingSpace: true },
		];
		mocks.parakeet.mockResolvedValue([
			{
				id: "caption-1",
				startMs: 0,
				endMs: 3900,
				text: "Hello world. Next phrase.",
				words,
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("-af")) throw new Error("silence filter failed");
			return { stderr: "" };
		});
		const result = await generateAutoCaptionsFromVideo({
			videoPath: "/video.mp4",
			captionModelId: "parakeet-v3",
		});
		expect(result.cues.map(({ text }) => text)).toEqual(["Hello world.", "Next phrase."]);
		expect(
			result.cues
				.flatMap((cue) => cue.words ?? [])
				.map(({ text, startMs, endMs }) => ({
					text,
					startMs,
					endMs,
				})),
		).toEqual(words.map(({ text, startMs, endMs }) => ({ text, startMs, endMs })));
	});
});

it("falls back to linked webcam audio when mic exists and other secondary sources fail", async () => {
	mocks.session.mockResolvedValue({ webcamPath: "/webcam.mp4" });
	mocks.companions.mockResolvedValue([
		{
			platform: "mac",
			micPath: "/video.mic.wav",
			systemPath: "/video.system.wav",
			usablePaths: ["/video.mic.wav", "/video.system.wav"],
		},
	]);
	mocks.exec.mockImplementation(async (file: string, args: string[]) => {
		if (file === "/ffmpeg" && args.includes("pcm_s16le")) {
			const source = args[args.indexOf("-i") + 1];
			if (source === "/video.mp4" || source === "/video.system.wav")
				throw new Error("No audio");
		}
		return { stderr: "" };
	});
	const result = await generateAutoCaptionsFromVideo(options);
	expect(result.cues.length).toBeGreaterThan(0);
	expect(
		mocks.exec.mock.calls.some(
			([file, args]) => file === "/ffmpeg" && args.includes("/webcam.mp4"),
		),
	).toBe(true);
});

describe("Parakeet caption generation", () => {
	it("defaults to installed Parakeet and preserves acoustic word timing", async () => {
		mocks.parakeet.mockResolvedValue([
			{
				id: "c",
				text: "Hello world.",
				startMs: 100,
				endMs: 1100,
				words: [
					{ text: "Hello", startMs: 100, endMs: 400 },
					{ text: "world.", startMs: 800, endMs: 1100, leadingSpace: true },
				],
			},
		]);
		const result = await generateAutoCaptionsFromVideo({ videoPath: "/video.mp4" });
		expect(mocks.parakeet).toHaveBeenCalledWith(
			expect.stringMatching(/\.wav$/),
			"/parakeet-model",
		);
		expect(whisperCalls()).toHaveLength(0);
		expect(result.cues[0].words?.map((word) => [word.startMs, word.endMs])).toEqual([
			[100, 400],
			[800, 1100],
		]);
	});
	it("explicit Parakeet overrides a stale saved Whisper model", async () => {
		mocks.parakeet.mockResolvedValue([]);
		const result = await generateAutoCaptionsFromVideo({
			...options,
			engine: "parakeet",
			parakeetModelPath: "/new-model",
		});
		expect(mocks.parakeet).toHaveBeenCalledWith(expect.any(String), "/new-model");
		expect(whisperCalls()).toHaveLength(0);
		expect(result.cues).toEqual([]);
	});
});

describe("dead air detection", () => {
	const approve = async (file: string) => file;
	it("protects system audio after only microphone transcription succeeds", async () => {
		mocks.companions.mockResolvedValue([
			{
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav", "/video.system.wav"],
			},
		]);
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			if (args.includes("0:a:1") || args.includes("/video.mp4"))
				throw Object.assign(new Error(), {
					stderr: "Stream map '0:a:1' matches no streams.",
				});
			if (args.includes("/video.system.wav")) {
				if (!args.includes("-nostats")) throw new Error("system extraction failed");
				return {
					stderr: "[silencedetect @ 0x1] silence_start: 1\n[silencedetect @ 0x1] silence_end: 2",
				};
			}
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([
			{ startMs: 1000, endMs: 2000 },
		]);
	});
	it("allows fillers on single-stream recordings", async () => {
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			if (args.includes("0:a:1"))
				throw Object.assign(new Error(), {
					stderr: "Stream map '0:a:1' matches no streams.",
				});
			return { stderr: "" };
		});
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([
			{ startMs: 0, endMs: Infinity },
		]);
	});
	it.each([false, true])("allows regular system siblings only (linked=%s)", async (linked) => {
		const file = path.resolve("/import/video.mp4");
		const systemPath = path.resolve("/import/video.system.wav");
		mocks.companions.mockResolvedValue([
			{ systemPath, micPath: "", usablePaths: [systemPath] },
		]);
		mocks.realpath.mockResolvedValue(linked ? path.resolve("/import/other.wav") : systemPath);
		mocks.lstat.mockResolvedValue({ isFile: () => !linked });
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			if (!args.includes("0:a:0"))
				throw Object.assign(new Error(), {
					stderr: "Stream map '0:a:1' matches no streams.",
				});
			return {
				stderr: "[silencedetect @ 0x1] silence_start: 1\n[silencedetect @ 0x1] silence_end: 2",
			};
		});
		const result = detectRecordingSilenceIntervals(file, async (candidate) =>
			candidate === file ? file : null,
		);
		if (linked) {
			await expect(result).rejects.toThrow("not approved");
			expect(mocks.exec).not.toHaveBeenCalled();
		} else {
			await expect(result).resolves.toEqual([{ startMs: 1000, endMs: 2000 }]);
			expect(mocks.exec.mock.calls.some(([, args]) => args.includes(systemPath))).toBe(true);
		}
	});
	it.each([500, -500])("aligns signed webcam offset %i with recording time", async (offset) => {
		mocks.session.mockResolvedValue({ webcamPath: "/webcam.mp4", timeOffsetMs: offset });
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			if (!args.includes("0:a:0"))
				throw Object.assign(new Error(), {
					stderr: "Stream map '0:a:1' matches no streams.",
				});
			return {
				stderr: args.includes("/webcam.mp4")
					? "[silencedetect @ 0x1] silence_start: 1\n[silencedetect @ 0x1] silence_end: 3"
					: "[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 5",
			};
		});
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve)).toEqual([
			{ startMs: 1000 + offset, endMs: 3000 + offset },
		]);
	});
	it.each([
		null,
		"/external/other.mp4",
	])("blocks denied or redirected companions before decoding (%s)", async (target) => {
		mocks.session.mockResolvedValue({ webcamPath: "/camera.mp4" });
		await expect(
			detectRecordingSilenceIntervals(options.videoPath, async (file) =>
				file === "/camera.mp4" ? target : file,
			),
		).rejects.toThrow("not approved");
		expect(mocks.exec).not.toHaveBeenCalled();
	});
	it("keeps speech from every embedded and companion track, including delayed audio", async () => {
		mocks.companions.mockResolvedValue([
			{
				micPath: "/mic.wav",
				systemPath: "/system.wav",
				usablePaths: ["/mic.wav", "/system.wav"],
			},
		]);
		mocks.delay.mockImplementation(async (path) => (path === "/mic.wav" ? 500 : 0));
		const silenceByStream: Record<string, string> = {
			"/mic.wav:0:a:0": "1 8",
			"/video.mp4:0:a:0": "2 7",
			"/video.mp4:0:a:1": "3 6",
			"/system.wav:0:a:0": "4 5",
		};
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			const file = args[args.indexOf("-i") + 1];
			const map = args[args.indexOf("-map") + 1];
			const times = silenceByStream[`${file}:${map}`];
			if (!times)
				throw Object.assign(new Error(), {
					stderr: `Stream map '${map}' matches no streams.`,
				});
			const [start, end] = times.split(" ");
			return {
				stderr: `[silencedetect @ 0x1] silence_start: ${start}\n[silencedetect @ 0x1] silence_end: ${end}`,
			};
		});
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve)).toEqual([
			{ startMs: 4000, endMs: 5000 },
		]);
		expect(mocks.exec.mock.calls[0][1]).toContainEqual(
			expect.stringContaining("adelay=500:all=1"),
		);
	});
	it("aborts when an additional track fails to decode", async () => {
		mocks.companions.mockResolvedValue([
			{ micPath: "/mic.wav", systemPath: "/system.wav", usablePaths: ["/mic.wav"] },
		]);
		mocks.exec
			.mockResolvedValueOnce({
				stderr: "[silencedetect @ 0x1] silence_start: 1\n[silencedetect @ 0x1] silence_end: 5",
			})
			.mockRejectedValueOnce(
				Object.assign(new Error(), { stderr: "Stream map '0:a:1' matches no streams." }),
			)
			.mockRejectedValueOnce(new Error("decode failed"));
		await expect(detectRecordingSilenceIntervals(options.videoPath, approve)).rejects.toThrow(
			"decode failed",
		);
	});
});

describe("effective audio tracks for filler protection", () => {
	const approve = async (file: string) => file;
	function tracks(silence: Record<string, string>) {
		mocks.exec.mockImplementation(async (_bin: string, args: string[]) => {
			if (!args.includes("-map")) return { stderr: "" };
			const input = args[args.indexOf("-i") + 1];
			const map = args[args.indexOf("-map") + 1];
			const times = silence[`${input}:${map}`];
			if (times === undefined)
				throw Object.assign(new Error(), {
					stderr: `Stream map '${map}' matches no streams.`,
				});
			return {
				stderr: times
					? `[silencedetect @ 0x1] silence_start: 1\n[silencedetect @ 0x1] silence_end: ${times}`
					: "",
			};
		});
	}
	it("keeps embedded system speech when a native recording lost its system sidecar", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.m4a",
				systemPath: "/video.system.m4a",
				usablePaths: ["/video.mic.m4a"],
			},
		]);
		tracks({ "/video.mic.m4a:0:a:0": "", "/video.mp4:0:a:0": "" });
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([]);
		expect(
			(await generateAutoCaptionsFromVideo(options)).cues[0].overlappingSystemSpeech,
		).toBeDefined();
		expect(whisperCalls()).toHaveLength(2);
	});
	it.each([
		false,
		true,
	])("uses the native system sidecar once and protects extra speakers (extra stream=%s)", async (extra) => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.m4a",
				systemPath: "/video.system.m4a",
				usablePaths: ["/video.system.m4a"],
			},
		]);
		tracks({
			"/video.system.m4a:0:a:0": "",
			"/video.mp4:0:a:0": "",
			...(extra ? { "/video.mp4:0:a:1": "3" } : {}),
		});
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([
			{ startMs: extra ? 1000 : 0, endMs: extra ? 3000 : Infinity },
		]);
	});
	it("falls back to embedded audio after native mic extraction fails", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.m4a",
				systemPath: "/video.system.m4a",
				usablePaths: ["/video.mic.m4a"],
			},
		]);
		tracks({ "/video.mp4:0:a:0": "" });
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
	});
	it("intersects every embedded stream when native system audio may be missing", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.m4a",
				systemPath: "/video.system.m4a",
				usablePaths: ["/video.mic.m4a"],
			},
		]);
		tracks({ "/video.mic.m4a:0:a:0": "", "/video.mp4:0:a:0": "5", "/video.mp4:0:a:1": "3" });
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([
			{ startMs: 1000, endMs: 3000 },
		]);
	});
	it("keeps embedded system speech alongside a browser mic", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.m4a",
				usablePaths: ["/video.mic.wav"],
			},
		]);
		tracks({ "/video.mic.wav:0:a:0": "", "/video.mp4:0:a:0": "2" });
		expect(await detectRecordingSilenceIntervals(options.videoPath, approve, true)).toEqual([
			{ startMs: 1000, endMs: 2000 },
		]);
	});
	it.each([
		true,
		false,
	])("protects system speech in an append (system stem present=%s)", async (hasSystem) => {
		const stem = "/.recordly-media/12345678-1234-1234-1234-123456789012";
		const micPath = stem + ".mic.wav",
			systemPath = stem + ".system.wav",
			file = stem + ".mp4";
		mocks.companions.mockResolvedValue([
			{
				platform: "win",
				micPath,
				systemPath,
				usablePaths: hasSystem ? [micPath, systemPath] : [micPath],
			},
		]);
		tracks({ [micPath + ":0:a:0"]: "", [file + ":0:a:0"]: "", [systemPath + ":0:a:0"]: "2" });
		expect(await detectRecordingSilenceIntervals(file, approve, true)).toEqual(
			hasSystem ? [{ startMs: 1000, endMs: 2000 }] : [],
		);
	});
	it.each([
		"system",
		"mix",
		"neither",
	])("uses the embedded mix only after a failed system pass (available: %s)", async (available) => {
		const stem = "/.recordly-media/12345678-1234-1234-1234-123456789012";
		const micPath = stem + ".mic.wav",
			systemPath = stem + ".system.wav",
			videoPath = stem + ".mp4";
		mocks.companions.mockResolvedValue([
			{ platform: "win", micPath, systemPath, usablePaths: [micPath, systemPath] },
		]);
		tracks({
			[micPath + ":0:a:0"]: "",
			...(available === "system" ? { [systemPath + ":0:a:0"]: "" } : {}),
			...(available !== "neither" ? { [videoPath + ":0:a:0"]: "" } : {}),
		});
		const mic = { text: "Hello", startMs: 0, endMs: 900 };
		const reply = { text: "Reply", startMs: 1000, endMs: 1900, leadingSpace: true };
		mocks.parakeet
			.mockResolvedValueOnce([{ id: "mic", ...mic, words: [mic] }])
			.mockResolvedValue([
				{ id: "other", text: "Hello Reply", startMs: 0, endMs: 1900, words: [mic, reply] },
			]);
		const { cues } = await generateAutoCaptionsFromVideo({ videoPath });
		const extracted = mocks.exec.mock.calls
			.filter(([, args]) => args.includes("pcm_s16le"))
			.map(([, args]) => args[args.indexOf("-i") + 1]);
		expect(extracted).toEqual(
			available === "system" ? [micPath, systemPath] : [micPath, systemPath, videoPath],
		);
		expect(cues.map((cue) => cue.text)).toEqual(
			available === "neither" ? ["Hello"] : ["Hello", "Reply"],
		);
		expect(cues[0].overlappingSystemSpeech).toEqual(
			available === "system" ? [{ startMs: 0, endMs: 900 }] : undefined,
		);
	});
	it.each([
		500, -500, -1000,
	])("aligns webcam-only transcript and word times by %i ms", async (offset) => {
		mocks.session.mockResolvedValue({ webcamPath: "/camera.mp4", timeOffsetMs: offset });
		tracks({ "/camera.mp4:0:a:0": "" });
		const { cues } = await generateAutoCaptionsFromVideo(options);
		expect(cues[0]).toMatchObject({
			startMs: Math.max(0, offset),
			endMs: 2080 + offset,
			text: offset === -1000 ? "world." : "Hello world.",
		});
		expect(cues[0].words?.map(({ startMs, endMs }) => [startMs, endMs])).toEqual(
			[
				[0, 900],
				[900, 2000],
			]
				.filter(([, end]) => end + offset > 0)
				.map(([start, end]) => [Math.max(0, start + offset), end + offset]),
		);
	});
});
