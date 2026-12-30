import fs from "node:fs/promises";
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

it.each([
	"webm",
	"mp4",
])("restores a validated %s and its clock after quit interrupts close", async (extension) => {
	const source = await beginIOSWebcam(storage, 167);
	try {
		const webcamPath = source.replace(/webm$/, extension);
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
		await fs.writeFile(source, "truncated");
		await fs.symlink(source, source.replace(/webm$/, "mp4"));
		vi.resetModules();
		const restarted = await import("./webcam");
		validate.mockRejectedValueOnce(new Error("Invalid video"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(await restarted.readIOSWebcam(storage)).toBeUndefined();
			expect(validate).toHaveBeenCalledExactlyOnceWith(source);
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
