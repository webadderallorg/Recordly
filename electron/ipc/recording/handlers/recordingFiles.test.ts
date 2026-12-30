import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	directory: "",
	claimWebcamStorage: vi.fn(),
	finish: vi.fn(),
	finalize: vi.fn(),
	validate: vi.fn(),
	approve: vi.fn(),
	trusted: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../../../trustedRenderer", () => ({ isTrustedRenderer: mocks.trusted }));
vi.mock("../../ffmpeg/binary", () => ({ getFfmpegBinaryPath: () => "/ffmpeg" }));
vi.mock("../../project/manager", () => ({ rememberApprovedLocalReadPath: mocks.approve }));
vi.mock("../../register/iosCapture", () => ({
	getIOSCaptureController: () => ({ claimWebcamStorage: mocks.claimWebcamStorage }),
}));
vi.mock("../../utils", () => ({ getRecordingsDir: async () => mocks.directory }));
vi.mock("../diagnostics", () => ({ validateRecordedVideo: mocks.validate }));
vi.mock("../mac", () => ({ finalizeStoredVideo: mocks.finalize }));
vi.mock("../webmDuration", () => ({ finishWebmRecording: mocks.finish }));

vi.mock("../../cursor/telemetry", () => ({ persistCursorSnapshot: vi.fn() }));

import { persistCursorSnapshot } from "../../cursor/telemetry";
import { waitForIOSWebcams } from "../ios/webcam";
import { RecordingFileStreams } from "../recordingFileStreams";
import { registerRecordingFiles } from "./recordingFiles";

let streams: RecordingFileStreams;
let invoke: Parameters<typeof ipcMain.handle>[1];
beforeEach(async () => {
	vi.clearAllMocks();
	mocks.trusted.mockReturnValue(true);
	mocks.directory = await fs.realpath(
		await fs.mkdtemp(path.join(os.tmpdir(), "recordly-store-finalize-")),
	);
	mocks.finish.mockReset().mockImplementation(async (_ffmpeg, source) => source);
	mocks.validate.mockReset().mockResolvedValue({ fileSizeBytes: 21, durationSeconds: 1 });
	mocks.finalize
		.mockReset()
		.mockImplementation(async (source) => ({ success: true, path: source }));
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	streams = new RecordingFileStreams();
	registerRecordingFiles(streams);
	invoke = new Map(vi.mocked(ipcMain.handle).mock.calls).get("store-recorded-video")!;
});
afterEach(async () => {
	vi.restoreAllMocks();
	await fs.rm(mocks.directory, { recursive: true, force: true });
});
const data = () => new TextEncoder().encode("captured webcam bytes").buffer;
const event = {} as Electron.IpcMainInvokeEvent;

it.each([
	"whole file",
	"stream",
])("leaves screen finalization for the screen recording when saving the webcam first (%s)", async (transport) => {
	const ipc = new Map(vi.mocked(ipcMain.handle).mock.calls);
	const frame = {};
	const sender = Object.assign(new EventEmitter(), {
		id: 7,
		mainFrame: frame,
		isDestroyed: () => false,
	});
	const streamEvent = { sender, senderFrame: frame } as unknown as Electron.IpcMainInvokeEvent;
	const save = async (fileName: string) => {
		if (transport === "whole file") return invoke(event, data(), fileName);
		const opened = await ipc.get("open-recording-file-stream")!(
			streamEvent,
			fileName,
			"video/webm",
		);
		expect(opened).toMatchObject({ success: true });
		await expect(
			ipc.get("append-recording-file-stream")!(streamEvent, opened.streamId, data()),
		).resolves.toMatchObject({ success: true });
		return ipc.get("close-recording-file-stream")!(streamEvent, opened.streamId);
	};

	const webcamPath = path.join(mocks.directory, "recording-1-webcam.webm");
	const screenPath = path.join(mocks.directory, "recording-1.webm");
	await expect(save("recording-1-webcam.webm")).resolves.toMatchObject({
		success: true,
		path: webcamPath,
	});
	await expect(save("recording-1.webm")).resolves.toMatchObject({
		success: true,
		path: screenPath,
	});
	expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(webcamPath);
	expect(mocks.finalize).toHaveBeenCalledExactlyOnceWith(screenPath, []);
	expect(mocks.approve.mock.calls).toEqual([[webcamPath], [screenPath]]);
});
it("rejects an untrusted whole-file store before creating or approving a recording", async () => {
	mocks.trusted.mockReturnValue(false);
	await expect(invoke(event, data(), "recording-1-webcam.webm")).resolves.toMatchObject({
		success: false,
		error: expect.stringContaining("Untrusted recording caller"),
	});
	expect(await fs.readdir(mocks.directory)).toEqual([]);
	expect(mocks.finish).not.toHaveBeenCalled();
	expect(mocks.approve).not.toHaveBeenCalled();
});
it.each([
	"data",
	[1, 2],
	null,
	new Uint8Array([1]),
])("rejects non-ArrayBuffer recording data %j without writing it", async (input) => {
	await expect(invoke(event, input, "recording-1-webcam.webm")).resolves.toMatchObject({
		success: false,
		error: expect.stringContaining("Invalid recording data"),
	});
	expect(await fs.readdir(mocks.directory)).toEqual([]);
	expect(mocks.finish).not.toHaveBeenCalled();
	expect(mocks.approve).not.toHaveBeenCalled();
});
it("rejects a whole-file payload beyond the transport limit before writing", async () => {
	const oversized = new ArrayBuffer(512 * 1024 * 1024 + 1);
	await expect(invoke(event, oversized, "recording-1-webcam.webm")).resolves.toMatchObject({
		success: false,
		error: expect.stringContaining("Invalid recording data"),
	});
	expect(await fs.readdir(mocks.directory)).toEqual([]);
	expect(mocks.finish).not.toHaveBeenCalled();
	expect(mocks.approve).not.toHaveBeenCalled();
});
it("publishes the remuxed webcam path and approves it for the editor", async () => {
	const source = path.join(mocks.directory, "recording-1-webcam.webm");
	const mp4 = source.replace(/\.webm$/, ".mp4");
	mocks.finish.mockImplementationOnce(async (_ffmpeg, sourcePath) => {
		expect(await fs.readFile(sourcePath, "utf8")).toBe("captured webcam bytes");
		return mp4;
	});
	await expect(invoke(event, data(), "recording-1-webcam.webm")).resolves.toEqual({
		success: true,
		path: mp4,
	});
	expect(mocks.finish).toHaveBeenCalledWith("/ffmpeg", source);
	expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(mp4);
	expect(mocks.approve).toHaveBeenCalledWith(mp4);
});
it("preserves and publishes the original when remuxing throws", async () => {
	mocks.finish.mockRejectedValueOnce(new Error("ffmpeg unavailable"));
	const source = path.join(mocks.directory, "recording-1-webcam.webm");
	await expect(invoke(event, data(), "recording-1-webcam.webm")).resolves.toEqual({
		success: true,
		path: source,
	});
	expect(await fs.readFile(source, "utf8")).toBe("captured webcam bytes");
	expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(source);
});
it("leaves an existing MP4 container unchanged", async () => {
	const source = path.join(mocks.directory, "recording-1-webcam.mp4");
	await expect(invoke(event, data(), "recording-1-webcam.mp4")).resolves.toEqual({
		success: true,
		path: source,
	});
	expect(mocks.finish).not.toHaveBeenCalled();
	expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(source);
	expect(await fs.readFile(source, "utf8")).toBe("captured webcam bytes");
});
it("reports the saved path when post-remux finalization fails", async () => {
	const mp4 = path.join(mocks.directory, "recording-1-webcam.mp4");
	mocks.finish.mockResolvedValueOnce(mp4);
	mocks.validate.mockRejectedValueOnce(new Error("webcam validation unavailable"));
	await expect(invoke(event, data(), "recording-1-webcam.webm")).resolves.toMatchObject({
		success: false,
		path: mp4,
	});
});
it.each([
	false,
	true,
])("does not overwrite an existing recording or symlink target (symlink: %s)", async (symlink) => {
	const source = path.join(mocks.directory, "recording-1-webcam.webm");
	const existing = symlink ? path.join(mocks.directory, "older-recording.webm") : source;
	await fs.writeFile(existing, "earlier recording");
	if (symlink) await fs.symlink(existing, source);
	await expect(invoke(event, data(), "recording-1-webcam.webm")).resolves.toMatchObject({
		success: false,
	});
	expect(await fs.readFile(existing, "utf8")).toBe("earlier recording");
	expect(mocks.finish).not.toHaveBeenCalled();
	expect(mocks.finalize).not.toHaveBeenCalled();
});

it.each([
	true,
	false,
])("keeps the original screen snapshot through remux (interrupted=%s)", async (interrupted) => {
	const ipc = new Map(vi.mocked(ipcMain.handle).mock.calls);
	const frame = {};
	const sender = Object.assign(new EventEmitter(), {
		id: 7,
		mainFrame: frame,
		isDestroyed: () => false,
	});
	const owner = { sender, senderFrame: frame } as unknown as Electron.IpcMainInvokeEvent;
	const { streamId } = await ipc.get("open-recording-file-stream")!(
		owner,
		"recording-10.webm",
		"video/webm",
	);
	await ipc.get("append-recording-file-stream")!(owner, streamId, data());
	const first = [{ cx: 0.3, cy: 0.2, timeMs: 12 }];
	let live = first;
	const seal = streams.bindCursor(streamId, 7, () => live);
	const saved = path.join(mocks.directory, "recording-10.mp4");
	mocks.finish.mockResolvedValue(saved);
	if (interrupted) {
		sender.emit("destroyed");
		live = [];
		await vi.waitFor(() =>
			expect(persistCursorSnapshot).toHaveBeenCalledExactlyOnceWith(saved, first),
		);
	} else {
		seal();
		live = [];
		await ipc.get("close-recording-file-stream")!(owner, streamId);
		expect(mocks.finalize).toHaveBeenCalledExactlyOnceWith(saved, first);
	}
});
async function openPhoneCamera() {
	const ipc = new Map(vi.mocked(ipcMain.handle).mock.calls);
	const frame = {};
	const sender = Object.assign(new EventEmitter(), {
		id: 7,
		mainFrame: frame,
		isDestroyed: () => false,
	});
	const owner = { sender, senderFrame: frame } as unknown as Electron.IpcMainInvokeEvent;
	const sessionId = "3d594650-3436-4a5a-b6a7-5ff45ecf73d0";
	const directory = path.join(mocks.directory, `ios-${sessionId}`);
	await fs.mkdir(directory);
	const fileName = `ios-${sessionId}-webcam.webm`;
	mocks.claimWebcamStorage.mockReturnValueOnce({
		sessionId,
		directory,
		journalPath: path.join(directory, "capture-journal.json"),
	});
	const opened = await ipc.get("open-recording-file-stream")!(owner, fileName, "video/webm", 215);
	expect(opened).toMatchObject({ success: true, path: path.join(directory, fileName) });
	expect(mocks.claimWebcamStorage).toHaveBeenCalledWith(fileName, 7);
	return { ipc, owner, sender, sessionId, directory, fileName, opened };
}

it.each([
	"validation",
	"remux",
	"sync",
	"empty",
	"discard",
])("retains phone webcam timing only for recoverable media after %s", async (mode) => {
	const { ipc, owner, directory, fileName, opened } = await openPhoneCamera();
	if (mode !== "empty")
		await ipc.get("append-recording-file-stream")!(owner, opened.streamId, data());
	if (mode === "sync") {
		const close = streams.close.bind(streams);
		vi.spyOn(streams, "close").mockImplementationOnce(async (...args) => {
			await close(...args);
			throw new Error("failed to sync");
		});
	}
	if (mode === "validation" || mode === "remux")
		mocks.validate.mockRejectedValueOnce(new Error("temporary validation failure"));
	if (mode === "remux") mocks.finish.mockRejectedValueOnce(new Error("temporary remux failure"));
	const channel =
		mode === "discard" ? "discard-recording-file-stream" : "close-recording-file-stream";
	await ipc.get(channel)!(owner, opened.streamId);
	expect(await waitForIOSWebcams(undefined, 50)).toBe(true);
	const metadata = path.join(directory, "webcam.json");
	if (mode === "empty" || mode === "discard") {
		await expect(fs.access(metadata)).rejects.toMatchObject({ code: "ENOENT" });
	} else {
		expect(JSON.parse(await fs.readFile(metadata, "utf8"))).toMatchObject({
			fileName,
			timeOffsetMs: 215,
			pending: true,
		});
		expect(await fs.readFile(opened.path, "utf8")).toBe("captured webcam bytes");
	}
});

it.each([
	"webm",
	"mp4",
])("streams the iOS webcam into the session folder and finalizes its %s sidecar", async (extension) => {
	const { ipc, owner, sender, sessionId, directory, fileName, opened } = await openPhoneCamera();
	const target = path.join(directory, fileName.replace(/webm$/, extension));
	await ipc.get("append-recording-file-stream")!(owner, opened.streamId, data());
	if (extension === "mp4")
		mocks.finish.mockImplementationOnce(async (_, source) => {
			await fs.rename(source, target);
			return target;
		});
	const quitting = waitForIOSWebcams();
	if (extension === "mp4") sender.emit("destroyed");
	else
		await expect(
			ipc.get("close-recording-file-stream")!(owner, opened.streamId),
		).resolves.toMatchObject({ success: true, path: target });
	expect(await quitting).toBe(true);
	expect(JSON.parse(await fs.readFile(path.join(directory, "webcam.json"), "utf8"))).toEqual({
		sessionId,
		fileName: path.basename(target),
		timeOffsetMs: 215,
	});
	expect(await fs.readFile(target, "utf8")).toBe("captured webcam bytes");
	expect(mocks.approve).toHaveBeenCalledWith(target);
	expect(mocks.validate).toHaveBeenCalledWith(target);
	expect(mocks.finalize).not.toHaveBeenCalled();
});
