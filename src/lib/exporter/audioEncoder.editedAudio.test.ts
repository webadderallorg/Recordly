import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioProcessor } from "./audioEncoder";

afterEach(() => {
	vi.unstubAllGlobals();
});

const wav = () => new Blob([new Uint8Array(40)], { type: "audio/wav" });

describe("edited audio hand-off to FFmpeg", () => {
	it("streams the mixed track to an export temp file instead of one IPC buffer", async () => {
		const chunks: number[] = [];
		vi.stubGlobal("window", {
			electronAPI: {
				openExportStream: vi.fn(async () => ({
					success: true,
					streamId: "s",
					tempPath: "/tmp/recordly-export-x/s.wav",
				})),
				writeExportStreamChunk: vi.fn(
					async (_id: string, _pos: number, chunk: Uint8Array) => {
						chunks.push(chunk.byteLength);
						return { success: true };
					},
				),
				closeExportStream: vi.fn(async () => ({
					success: true,
					tempPath: "/tmp/recordly-export-x/s.wav",
				})),
				discardExportedTemp: vi.fn(async () => ({ success: true })),
			},
		});
		const audio = new AudioProcessor();
		await expect(audio.prepareEditedAudioForMux(wav())).resolves.toEqual({
			editedAudioPath: "/tmp/recordly-export-x/s.wav",
			editedAudioMimeType: "audio/wav",
		});
		expect(window.electronAPI.openExportStream).toHaveBeenCalledWith({ extension: "wav" });
		expect(chunks).toEqual([40]);
		audio.cancel();
		expect(window.electronAPI.discardExportedTemp).toHaveBeenCalledWith(
			"/tmp/recordly-export-x/s.wav",
		);
	});

	it("falls back to an in-memory buffer when streaming is unavailable or fails", async () => {
		vi.stubGlobal("window", { electronAPI: {} });
		const audio = new AudioProcessor();
		const unavailable = await audio.prepareEditedAudioForMux(wav());
		expect(unavailable.editedAudioData?.byteLength).toBe(40);
		expect(unavailable.editedAudioPath).toBeUndefined();

		vi.stubGlobal("window", {
			electronAPI: {
				openExportStream: vi.fn(async () => ({ success: false, error: "disk full" })),
				writeExportStreamChunk: vi.fn(),
				closeExportStream: vi.fn(),
			},
		});
		const failed = await audio.prepareEditedAudioForMux(wav());
		expect(failed.editedAudioData?.byteLength).toBe(40);
	});

	it("discards the temp file if cancellation arrives while streaming", async () => {
		const audio = new AudioProcessor();
		const tempPath = "/tmp/recordly-export-x/s.wav";
		const discardExportedTemp = vi.fn(async () => ({ success: true }));
		vi.stubGlobal("window", {
			electronAPI: {
				openExportStream: async () => ({ success: true, streamId: "s", tempPath }),
				writeExportStreamChunk: async () => ({ success: true }),
				closeExportStream: async () => {
					audio.cancel();
					return { success: true, tempPath };
				},
				discardExportedTemp,
			},
		});
		await expect(audio.prepareEditedAudioForMux(wav())).rejects.toThrow("Export cancelled");
		expect(discardExportedTemp).toHaveBeenCalledExactlyOnceWith(tempPath);
	});
});
