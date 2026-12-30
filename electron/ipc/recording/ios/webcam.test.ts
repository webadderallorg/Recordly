import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import ffmpegStatic from "ffmpeg-static";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IOSSessionStorage } from "./storage";
import {
	beginIOSWebcam,
	onIOSWebcamSaved,
	readIOSWebcam,
	settleIOSWebcam,
	waitForIOSWebcams,
} from "./webcam";

const ffmpeg = ffmpegStatic as unknown as string;
vi.mock("electron", () => ({ app: { getPath: () => "/private/tmp", isPackaged: false } }));
vi.mock("../../ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => ffmpeg }));
const validate = vi.hoisted(() => vi.fn());
vi.mock("../diagnostics", () => ({ validateRecordedVideo: validate }));

const sessionId = "3d594650-3436-4a5a-b6a7-5ff45ecf73d0";
let root: string;
let storage: IOSSessionStorage;
beforeEach(async () => {
	validate.mockReset();
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ios-webcam-")));
	const directory = path.join(root, `ios-${sessionId}`);
	await fs.mkdir(directory);
	storage = { sessionId, directory, journalPath: path.join(directory, "capture-journal.json") };
});
afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

it("restores a validated MP4 and its clock after quit interrupts close", async () => {
	const source = await beginIOSWebcam(storage, 167);
	try {
		const webcamPath = source.replace(/webm$/, "mp4");
		await fs.writeFile(webcamPath, "webcam");
		expect(await waitForIOSWebcams(undefined, 1)).toBe(false);
		expect(await readIOSWebcam(storage)).toBeUndefined();
		// Simulate a fresh main process with no renderer or pending streams.
		vi.resetModules();
		const restarted = await import("./webcam");
		expect(await restarted.readIOSWebcam(storage)).toEqual({ webcamPath, timeOffsetMs: 167 });
		expect(validate).toHaveBeenCalledExactlyOnceWith(webcamPath);
	} finally {
		await settleIOSWebcam(source);
	}
});

it("skips an invalid unfinished recording and a symlink rather than exposing unrelated media", async () => {
	const source = await beginIOSWebcam(storage, 18);
	try {
		const mp4 = source.replace(/webm$/, "mp4");
		await fs.writeFile(mp4, "truncated");
		await fs.symlink(mp4, source);
		vi.resetModules();
		const restarted = await import("./webcam");
		validate.mockRejectedValueOnce(new Error("Invalid video"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(await restarted.readIOSWebcam(storage)).toBeUndefined();
			expect(validate).toHaveBeenCalledExactlyOnceWith(mp4);
		} finally {
			warn.mockRestore();
		}
	} finally {
		await settleIOSWebcam(source);
	}
});

it("keeps the quit barrier until the editor association completes", async () => {
	const source = await beginIOSWebcam(storage, 35);
	await fs.writeFile(source, "webcam");
	let finish!: () => void;
	const callback = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const unsubscribe = onIOSWebcamSaved(callback);
	try {
		const saving = settleIOSWebcam(source, source);
		await vi.waitFor(() =>
			expect(callback).toHaveBeenCalledExactlyOnceWith(storage, {
				webcamPath: source,
				timeOffsetMs: 35,
			}),
		);
		expect(await waitForIOSWebcams(undefined, 1)).toBe(false);
		finish();
		await saving;
		expect(await waitForIOSWebcams()).toBe(true);
	} finally {
		unsubscribe();
	}
});

it.skipIf(!ffmpeg || !existsSync(ffmpeg)).each([
	["libvpx", "webm", ".webm"],
	["libx264", "matroska", ".mp4"],
])(
	"finishes live %s webcam bytes once without overwriting the original",
	async (codec, container, extension) => {
		const source = await beginIOSWebcam(storage, 272);
		try {
			// A pipe, like MediaRecorder, cannot seek back to populate Duration.
			const { stdout } = await promisify(execFile)(
				ffmpeg,
				[
					"-v",
					"error",
					"-f",
					"lavfi",
					"-i",
					"testsrc=duration=1:size=160x120:rate=15",
					"-c:v",
					codec,
					"-pix_fmt",
					"yuv420p",
					"-f",
					container,
					"pipe:1",
				],
				{ encoding: "buffer" },
			);
			await fs.writeFile(source, stdout);
			vi.resetModules();
			const { validateRecordedVideo } =
				await vi.importActual<typeof import("../diagnostics")>("../diagnostics");
			await expect(validateRecordedVideo(source)).rejects.toThrow("invalid duration");
			validate.mockImplementation(validateRecordedVideo);
			const restarted = await import("./webcam");
			const [a, b] = await Promise.all([
				restarted.readIOSWebcam(storage),
				restarted.readIOSWebcam(storage),
			]);
			expect(a).toEqual(b);
			expect(validate).toHaveBeenCalledOnce();
			expect(a?.timeOffsetMs).toBe(272);
			expect(a?.webcamPath).not.toBe(source);
			expect(path.extname(a!.webcamPath)).toBe(extension);
			await expect(validateRecordedVideo(a!.webcamPath)).resolves.toMatchObject({
				durationSeconds: 1,
			});
			expect(await fs.readFile(source)).toEqual(stdout);
			expect(await restarted.readIOSWebcam(storage)).toEqual(a);
		} finally {
			await settleIOSWebcam(source);
		}
	},
);
