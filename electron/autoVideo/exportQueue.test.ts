import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	AUTO_VIDEO_CLAIM_TIMEOUT_MS,
	AUTO_VIDEO_EXPORT_TIMEOUT_MS,
	AutoVideoExportQueue,
	type FileStat,
	resolveAutoVideoOutputPath,
} from "./exportQueue";

const RUN_STARTED = 1_000_000;
const RECORDING = path.resolve("/recordings/recording-1.mp4");
const OUTPUT = path.resolve("/videos/demo.mp4");

function createQueue(files: Record<string, FileStat>, now = () => RUN_STARTED + 60_000) {
	return new AutoVideoExportQueue({
		stat: async (filePath) => files[filePath] ?? null,
		now,
	});
}

function file(createdMs: number, size = 1024, mtimeMs = createdMs): FileStat {
	return { birthtimeMs: createdMs, mtimeMs, size };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("AutoVideoExportQueue", () => {
	it("hands the request to the editor for a video recorded during the run", async () => {
		const files = { [RECORDING]: file(RUN_STARTED + 5_000) };
		const queue = createQueue(files);
		const result = queue.request({
			outputPath: OUTPUT,
			quality: "high",
			notBeforeMs: RUN_STARTED,
		});

		const request = await queue.claim(RECORDING);
		expect(request).toEqual({ requestId: "auto-video-1", outputPath: OUTPUT, quality: "high" });
		// Only one editor gets it.
		await expect(queue.claim(RECORDING)).resolves.toBeNull();

		files[OUTPUT] = file(RUN_STARTED + 70_000);
		await queue.report(request?.requestId, null);
		await expect(result).resolves.toEqual({ success: true, path: OUTPUT });
		expect(queue.hasPending).toBe(false);
	});

	it("ignores older videos, missing or empty files, and relative paths", async () => {
		const older = path.resolve("/recordings/older.mp4");
		const empty = path.resolve("/recordings/empty.mp4");
		const queue = createQueue({
			[older]: file(RUN_STARTED - 60_000),
			[empty]: file(RUN_STARTED + 1_000, 0),
		});
		void queue.request({ outputPath: OUTPUT, quality: "good", notBeforeMs: RUN_STARTED });

		await expect(queue.claim(older)).resolves.toBeNull();
		await expect(queue.claim(empty)).resolves.toBeNull();
		await expect(queue.claim(path.resolve("/recordings/missing.mp4"))).resolves.toBeNull();
		await expect(queue.claim("recording-1.mp4")).resolves.toBeNull();
		await expect(queue.claim(42)).resolves.toBeNull();
		expect(queue.hasPending).toBe(true);
	});

	it("answers null when nothing is waiting", async () => {
		const queue = createQueue({ [RECORDING]: file(RUN_STARTED) });
		await expect(queue.claim(RECORDING)).resolves.toBeNull();
	});

	it("reports the editor's error when no new file was written", async () => {
		// An old file at the output path must not count as this export.
		const files = {
			[RECORDING]: file(RUN_STARTED + 5_000),
			[OUTPUT]: file(RUN_STARTED - 600_000),
		};
		const queue = createQueue(files);
		const result = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		const request = await queue.claim(RECORDING);

		await queue.report(request?.requestId, "  Encoder failed  ");
		await expect(result).resolves.toEqual({ success: false, error: "Encoder failed" });
	});

	it("uses a generic error when the editor gives none", async () => {
		const queue = createQueue({ [RECORDING]: file(RUN_STARTED + 5_000) });
		const result = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		const request = await queue.claim(RECORDING);
		await queue.report(request?.requestId, null);
		await expect(result).resolves.toEqual({
			success: false,
			error: "The editor could not export the video",
		});
	});

	it("ignores reports for unknown or unclaimed requests", async () => {
		const queue = createQueue({ [RECORDING]: file(RUN_STARTED + 5_000) });
		void queue.request({ outputPath: OUTPUT, quality: "good", notBeforeMs: RUN_STARTED });
		await queue.report("auto-video-1", "too early");
		await queue.report("auto-video-99", "unknown");
		expect(queue.hasPending).toBe(true);
	});

	it("gives up when the recording never opens in the editor after it stopped", async () => {
		vi.useFakeTimers();
		const queue = createQueue({});
		const result = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		// Stopping and finalizing a long recording does not count against the wait.
		await vi.advanceTimersByTimeAsync(AUTO_VIDEO_CLAIM_TIMEOUT_MS * 4);
		expect(queue.hasPending).toBe(true);

		queue.startClaimTimeout();
		await vi.advanceTimersByTimeAsync(AUTO_VIDEO_CLAIM_TIMEOUT_MS - 1);
		expect(queue.hasPending).toBe(true);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toEqual({
			success: false,
			error: "The recording did not open in the editor, so it was not exported",
		});
	});

	it("gives up when a claimed export never reports back", async () => {
		vi.useFakeTimers();
		const queue = createQueue({ [RECORDING]: file(RUN_STARTED + 5_000) });
		const result = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		queue.startClaimTimeout();
		await queue.claim(RECORDING);
		// The claim timeout no longer applies once the editor has started.
		await vi.advanceTimersByTimeAsync(AUTO_VIDEO_CLAIM_TIMEOUT_MS);
		expect(queue.hasPending).toBe(true);
		await vi.advanceTimersByTimeAsync(AUTO_VIDEO_EXPORT_TIMEOUT_MS);
		await expect(result).resolves.toEqual({
			success: false,
			error: "The export did not finish in time",
		});
	});

	it("replaces an unclaimed request and supports cancelling", async () => {
		const queue = createQueue({});
		const first = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		const second = queue.request({
			outputPath: OUTPUT,
			quality: "good",
			notBeforeMs: RUN_STARTED,
		});
		await expect(first).resolves.toEqual({
			success: false,
			error: "A newer export replaced this one",
		});
		queue.cancel();
		await expect(second).resolves.toEqual({
			success: false,
			error: "The export was cancelled",
		});
		expect(queue.hasPending).toBe(false);
	});
});

describe("resolveAutoVideoOutputPath", () => {
	const scriptPath = path.resolve("/scripts/Create repo.json");

	it("resolves output relative to the script's folder", () => {
		expect(resolveAutoVideoOutputPath(scriptPath, "videos/demo.mp4")).toBe(
			path.resolve("/scripts/videos/demo.mp4"),
		);
		expect(resolveAutoVideoOutputPath(scriptPath, path.resolve("/tmp/demo.mp4"))).toBe(
			path.resolve("/tmp/demo.mp4"),
		);
	});

	it("defaults to a timestamped file next to the script", () => {
		expect(
			resolveAutoVideoOutputPath(scriptPath, undefined, new Date(2026, 10, 28, 9, 5, 7)),
		).toBe(path.resolve("/scripts/Create repo 2026-11-28 09.05.07.mp4"));
	});

	it("expands ~ to the home folder", () => {
		const home = path.resolve("/Users/someone");
		expect(resolveAutoVideoOutputPath(scriptPath, "~/Movies/demo.mp4", new Date(), home)).toBe(
			path.join(home, "Movies/demo.mp4"),
		);
		// Only a leading "~/" is special.
		expect(resolveAutoVideoOutputPath(scriptPath, "videos/~demo.mp4", new Date(), home)).toBe(
			path.resolve("/scripts/videos/~demo.mp4"),
		);
	});
});
