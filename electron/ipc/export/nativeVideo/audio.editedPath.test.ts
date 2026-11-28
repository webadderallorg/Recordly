import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ directory: "", mux: vi.fn(), getFfmpeg: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => state.directory } }));
vi.mock("../../ffmpeg/binary", () => ({
	getFfmpegBinaryPath: state.getFfmpeg,
	getFfprobeBinaryPath: () => "synthetic-ffprobe",
}));
vi.mock("../../growingShareUpload", () => ({ replaceShareExportSource: vi.fn() }));
vi.mock("./process", () => ({ runFfmpegAudioMux: state.mux }));
vi.mock("./constants", () => ({
	getNowMs: () => 0,
	formatFfmpegSeconds: (ms: number) => (ms / 1000).toFixed(3),
	MISSING_NATIVE_STATIC_BACKGROUND_COLOR: "#ffffff",
}));

import {
	closeExportStream,
	isOwnedExportPath,
	openExportStream,
	writeToExportStream,
} from "../exportStream";
import { muxNativeVideoExportAudio } from "./audio";

beforeEach(async () => {
	state.directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-edited-audio-"));
	state.getFfmpeg.mockReset().mockResolvedValue("synthetic-ffmpeg");
	state.mux.mockReset().mockImplementation(async (_ffmpeg, args: string[]) => {
		await fs.writeFile(args.at(-1)!, "muxed");
	});
});
afterEach(async () => {
	await fs.rm(state.directory, { recursive: true, force: true });
});

async function streamedWav() {
	const { streamId } = await openExportStream({ extension: "wav" });
	await writeToExportStream(streamId, 0, new Uint8Array([82, 73, 70, 70]));
	const { tempPath } = await closeExportStream(streamId);
	return tempPath!;
}

it("muxes a long timeline's streamed audio file and deletes it afterwards", async () => {
	const video = path.join(state.directory, "take.mp4");
	await fs.writeFile(video, "video");
	const audio = await streamedWav();
	const result = await muxNativeVideoExportAudio(video, {
		audioMode: "edited-track",
		editedAudioPath: audio,
		editedAudioMimeType: "audio/wav",
	});
	expect(state.mux.mock.calls[0][1]).toContain(audio);
	expect(result.metrics.tempEditedAudioBytes).toBe(4);
	await expect(fs.stat(audio)).rejects.toMatchObject({ code: "ENOENT" });
	expect(isOwnedExportPath(audio)).toBe(false);
});

it("refuses an audio path the export pipeline did not create", async () => {
	const video = path.join(state.directory, "take.mp4");
	const foreign = path.join(state.directory, "private-notes.wav");
	await fs.writeFile(video, "video");
	await fs.writeFile(foreign, "keep me");
	await expect(
		muxNativeVideoExportAudio(video, { audioMode: "edited-track", editedAudioPath: foreign }),
	).rejects.toThrow("not an export temp file");
	expect(state.mux).not.toHaveBeenCalled();
	expect(await fs.readFile(foreign, "utf8")).toBe("keep me");
});

it("cleans up streamed audio if FFmpeg cannot start", async () => {
	const video = path.join(state.directory, "take.mp4");
	await fs.writeFile(video, "video");
	const audio = await streamedWav();
	state.getFfmpeg.mockRejectedValue(new Error("FFmpeg unavailable"));
	await expect(
		muxNativeVideoExportAudio(video, { audioMode: "edited-track", editedAudioPath: audio }),
	).rejects.toThrow("FFmpeg unavailable");
	await expect(fs.stat(audio)).rejects.toMatchObject({ code: "ENOENT" });
	expect(isOwnedExportPath(audio)).toBe(false);
	expect(await fs.readFile(video, "utf8")).toBe("video");
});
