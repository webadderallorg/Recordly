import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { getConfiguredCaptionModelsDir } from "../../storageLocations";
import {
	deleteWhisperSmallModel,
	getWhisperSmallModelStatus,
	sendWhisperModelDownloadProgress,
} from "./whisper";

vi.mock("../constants", () => ({ WHISPER_MODEL_DIR: "legacy" }));
vi.mock("../../storageLocations", () => ({ getConfiguredCaptionModelsDir: vi.fn() }));
vi.mock("node:fs/promises", () => ({ default: { access: vi.fn(), rm: vi.fn() } }));
vi.mock("./modelDownloadTransport", () => ({ receiveCaptionDownload: vi.fn() }));

const progress = { status: "downloading", progress: 42 } as const;

it("sends Whisper progress only while the window is alive", () => {
	const send = vi.fn();
	const isDestroyed = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
	const sender = { send, isDestroyed } as unknown as Electron.WebContents;
	sendWhisperModelDownloadProgress(sender, progress);
	sendWhisperModelDownloadProgress(sender, progress);
	expect(send).toHaveBeenCalledExactlyOnceWith("whisper-small-model-download-progress", progress);
});

it("keeps downloading if the window closes between the check and the IPC send", () => {
	const send = vi.fn(() => {
		throw new Error("Object has been destroyed");
	});
	const sender = { send, isDestroyed: () => false } as unknown as Electron.WebContents;
	expect(() => sendWhisperModelDownloadProgress(sender, progress)).not.toThrow();
});

it("no-ops safely when webContents is null or undefined", () => {
	expect(() => sendWhisperModelDownloadProgress(null, progress)).not.toThrow();
	expect(() => sendWhisperModelDownloadProgress(undefined, progress)).not.toThrow();
});

it.each([
	undefined,
	"selected",
])("uses the same model path for status and deletion with root %s", async (root) => {
	vi.mocked(getConfiguredCaptionModelsDir).mockReturnValue(root);
	const expected = path.join(root ? path.join(root, "whisper") : "legacy", "ggml-small.bin");
	expect(await getWhisperSmallModelStatus()).toMatchObject({ exists: true, path: expected });
	await deleteWhisperSmallModel();
	expect(fs.rm).toHaveBeenLastCalledWith(expected, { force: true });
});
