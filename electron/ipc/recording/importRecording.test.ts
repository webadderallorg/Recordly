import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { interpolateCursorPosition } from "../../../src/components/video-editor/videoPlayback/cursorPosition";
import * as telemetry from "../cursor/telemetry";
import * as typing from "../cursor/typing";
import type { CursorTelemetryPoint } from "../types";

const mocks = vi.hoisted(() => ({
	directory: "",
	addedDuration: 1,
	baseDuration: 1,
	current: "",
	recording: "",
	args: [] as string[][],
	approve: vi.fn(),
}));
vi.mock("../../appPaths", () => ({ USER_DATA_PATH: "/tmp/recordly-test-user" }));
vi.mock("node:child_process", () => ({
	execFile: (
		_file: string,
		args: string[],
		_options: unknown,
		callback: (error: null, stdout: string, stderr: string) => void,
	) => {
		mocks.args.push(args);
		callback(null, "", "");
	},
}));
vi.mock("./sequenceWebcam", () => ({
	composeSequenceWebcam: vi.fn(),
	sequenceWebcamOutputs: () => [],
}));
vi.mock("../ffmpeg/metadata", () => ({
	probeNativeVideoMetadata: async (_binary: string, file: string) => ({
		width: 640,
		height: 360,
		frameRate: 30,
		duration: file.endsWith("base.mkv") ? mocks.baseDuration : mocks.addedDuration,
		hasAudio: true,
	}),
}));
vi.mock("../ffmpeg/binary", () => ({
	getFfmpegBinaryPath: () => "ffmpeg",
	getFfprobeBinaryPath: () => "ffprobe",
}));
vi.mock("../../mediaServer", () => ({
	getMediaServerBaseUrl: () => "http://127.0.0.1:4321",
	buildMediaUrl: (_server: string, file: string) => file,
}));
vi.mock("../project/manager", () => ({
	rememberApprovedLocalReadPath: mocks.approve,
	resolveApprovedLocalMediaPath: async (file: string) =>
		file === mocks.current ||
		file === path.join(mocks.directory, "external.mp4") ||
		mocks.approve.mock.calls.some(([approved]) => approved === file)
			? file
			: null,
}));
vi.mock("../utils", () => ({
	getRecordingsDir: async () => mocks.directory,
	getTypingTelemetryPathForVideo: (file: string) => `${file}.typing.json`,
	getTelemetryPathForVideo: (file: string) => `${file}.cursor.json`,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
}));
vi.mock("./library", () => ({ listRecordings: async () => [{ path: mocks.recording }] }));

import { importRecording } from "./importRecording";

beforeEach(async () => {
	mocks.directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-import-companions-"));
	mocks.current = path.join(mocks.directory, "recording-1.mp4");
	mocks.recording = path.join(mocks.directory, "recording-2.mp4");
	mocks.addedDuration = 1;
	mocks.baseDuration = 1;
	mocks.args.splice(0);
	mocks.approve.mockClear();
	for (const file of [mocks.current, mocks.recording]) {
		const stem = file.replace(/\.mp4$/, "");
		await Promise.all(
			[file, `${stem}.system.m4a`, `${stem}.mic.wav`].map((file) =>
				fs.writeFile(file, "media"),
			),
		);
		await fs.writeFile(
			`${stem}.mic.wav.json`,
			`\uFEFF${JSON.stringify({ startDelayMs: 273 })}`,
		);
	}
});
afterEach(async () => {
	await fs.rm(mocks.directory, { recursive: true, force: true });
});
it("keeps the imported media when optional activity cannot be read", async () => {
	const read = vi
		.spyOn(typing, "readTypingActivity")
		.mockRejectedValueOnce(Object.assign(new Error("private"), { code: "EACCES" }));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const result = await importRecording(mocks.current, mocks.recording);
		expect(read).toHaveBeenCalled();
		expect(result.totalDurationMs).toBe(2000);
		expect(mocks.approve).toHaveBeenCalledWith(result.path);
		expect(warn).toHaveBeenCalledWith(
			"Skipping unreadable optional typing activity during import.",
		);
	} finally {
		read.mockRestore();
		warn.mockRestore();
	}
});
it("imports both mixed native/browser tracks with retained microphone timing", async () => {
	const result = await importRecording(mocks.current, mocks.recording);
	const normalizations = mocks.args.filter(
		(args) => args.at(-1)?.endsWith(".mkv") && args.includes("-filter_complex"),
	);
	expect(normalizations).toHaveLength(2);
	for (const [index, file] of [mocks.current, mocks.recording].entries()) {
		const args = normalizations[index];
		const stem = file.replace(/\.mp4$/, "");
		expect(args.slice(0, 11)).toEqual([
			"-hide_banner",
			"-loglevel",
			"error",
			"-nostdin",
			"-y",
			"-i",
			file,
			"-i",
			`${stem}.system.m4a`,
			"-i",
			`${stem}.mic.wav`,
		]);
		const filter = args[args.indexOf("-filter_complex") + 1];
		expect(filter).toContain("[1:a:0]aresample");
		expect(filter).toContain("[2:a:0]aresample");
		expect(filter).toContain("adelay=273:all=1");
		expect(args).not.toContain("anullsrc=r=48000:cl=stereo");
	}
	expect(result.sourceStartMs).toBe(1000);
	expect(result.totalDurationMs).toBe(2000);
	expect(mocks.approve).toHaveBeenCalledExactlyOnceWith(result.path);
});

async function importedCursor(file: string): Promise<CursorTelemetryPoint[]> {
	const data = await fs.readFile(`${file}.cursor.json`, "utf8");
	return JSON.parse(data).samples;
}

it("stops a stationary recorded cursor at the start of an external video", async () => {
	const point = { cx: 0.5, cy: 0.9 };
	await fs.writeFile(
		`${mocks.current}.cursor.json`,
		JSON.stringify([
			{ ...point, timeMs: 50 },
			{ ...point, timeMs: 1010, cursorVisible: true },
		]),
	);
	const result = await importRecording(mocks.current, path.join(mocks.directory, "external.mp4"));
	const samples = await importedCursor(result.path);
	expect(interpolateCursorPosition(samples, 0)).toEqual(point);
	expect(interpolateCursorPosition(samples, 999)).toEqual(point);
	expect(interpolateCursorPosition(samples, 1000)).toBeNull();
	expect(interpolateCursorPosition(samples, 1500)).toBeNull();
});

it("does not extend the next recording's cursor backwards into a blank clip", async () => {
	const point = { cx: 0.25, cy: 0.75 };
	await fs.writeFile(
		`${mocks.recording}.cursor.json`,
		JSON.stringify([{ ...point, timeMs: 40 }]),
	);
	const result = await importRecording(mocks.current, mocks.recording);
	const samples = await importedCursor(result.path);
	expect(interpolateCursorPosition(samples, 999)).toBeNull();
	expect(interpolateCursorPosition(samples, 1000)).toEqual(point);
});

it("preserves explicit visibility transitions after a cut", async () => {
	const point = { cx: 0.25, cy: 0.75 };
	await fs.writeFile(`${mocks.current}.cursor.json`, JSON.stringify([{ ...point, timeMs: 0 }]));
	await fs.writeFile(
		`${mocks.recording}.cursor.json`,
		JSON.stringify([
			{ ...point, timeMs: 40, cursorVisible: true },
			{ ...point, timeMs: 200, cursorVisible: false },
		]),
	);
	const result = await importRecording(mocks.current, mocks.recording);
	const samples = await importedCursor(result.path);
	expect(interpolateCursorPosition(samples, 1000)).toBeNull();
	expect(interpolateCursorPosition(samples, 1040)).toEqual(point);
	expect(interpolateCursorPosition(samples, 1200)).toBeNull();
});

it("does not synthesize a pointer for manual zoom markers alone", async () => {
	const marker = { cx: 0.25, cy: 0.75, timeMs: 50, interactionType: "manual-zoom" };
	await fs.writeFile(`${mocks.current}.cursor.json`, JSON.stringify([marker]));
	const result = await importRecording(mocks.current, mocks.recording);
	expect(await importedCursor(result.path)).toEqual([marker]);
});

it("keeps a plain clip cursor-free between two recordings across repeated imports", async () => {
	const left = { cx: 0.25, cy: 0.5 };
	const right = { cx: 0.75, cy: 0.5 };
	await fs.writeFile(
		`${mocks.current}.cursor.json`,
		JSON.stringify({ samples: [{ ...left, timeMs: 100 }] }),
	);
	await fs.writeFile(
		`${mocks.recording}.cursor.json`,
		JSON.stringify({ samples: [{ ...right, timeMs: 100 }] }),
	);
	const first = await importRecording(mocks.current, path.join(mocks.directory, "external.mp4"));
	mocks.baseDuration = 2;
	const second = await importRecording(first.path, mocks.recording);
	const samples = await importedCursor(second.path);
	for (const time of [999, 1000, 1999, 2000, 2100, 1999, 1000, 999]) {
		expect(interpolateCursorPosition(samples, time)).toEqual(
			time < 1000 ? left : time < 2000 ? null : right,
		);
	}
});

it("does not create cursor data for two plain clips", async () => {
	const result = await importRecording(mocks.current, path.join(mocks.directory, "external.mp4"));
	await expect(fs.stat(`${result.path}.cursor.json`)).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps the import and removes incomplete optional activity after a failed write", async () => {
	const write = vi
		.spyOn(telemetry, "persistTypingSnapshot")
		.mockImplementationOnce(async (file) => {
			await fs.writeFile(file + ".typing.json", "{");
			throw new Error("disk full");
		});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const result = await importRecording(mocks.current, mocks.recording);
		expect(write).toHaveBeenCalledOnce();
		expect(mocks.approve).toHaveBeenCalledWith(result.path);
		await expect(fs.stat(result.path + ".typing.json")).rejects.toMatchObject({
			code: "ENOENT",
		});
		expect(warn).toHaveBeenCalledWith("Imported recording without typing activity.");
	} finally {
		write.mockRestore();
		warn.mockRestore();
	}
});

it.each([
	0.6, 1, 2,
])("preserves activity across a fractional cut and respects the %is appended duration", async (duration) => {
	mocks.baseDuration = 10.4;
	mocks.addedDuration = duration;
	const base = { timeMs: 10000, cx: 0.2, cy: 0.4 };
	const first = { timeMs: 0, cx: 0.8, cy: 0.6 };
	const second = { timeMs: 1000, cx: 0.3, cy: 0.1 };
	await fs.writeFile(
		mocks.current + ".typing.json",
		JSON.stringify({ version: 2, samples: [base] }),
	);
	await fs.writeFile(
		mocks.recording + ".typing.json",
		JSON.stringify({ version: 2, samples: [first, second] }),
	);
	const result = await importRecording(mocks.current, mocks.recording);
	const samples = await typing.readTypingActivity(result.path + ".typing.json");
	if (duration === 0.6) {
		expect(samples).toEqual([{ timeMs: 10000, cx: 0.5, cy: 0.5 }]);
	} else {
		expect(samples).toEqual([
			base,
			{ ...first, timeMs: 11000 },
			...(duration === 2 ? [{ ...second, timeMs: 12000 }] : []),
		]);
	}
});
