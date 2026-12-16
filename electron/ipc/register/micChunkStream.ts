import fs from "node:fs/promises";
import { ipcMain } from "electron";
import { resolveRecordedVideoStoragePath } from "../recording/storagePath";
import { getRecordingsDir } from "../utils";

/**
 * Safety-net copy of the fallback microphone recording, written to disk as
 * chunks arrive instead of staying only in renderer memory. The normal
 * microphone pipeline still builds its own Blob from in-memory chunks when
 * the recording stops cleanly (see storeMicrophoneSidecar) - this stream
 * exists purely so a renderer crash mid-recording still leaves recoverable
 * audio on disk. Discarded once the normal pipeline finishes successfully.
 */
let activeMicStreamPath: string | null = null;

async function discardActiveMicStream() {
	const audioPath = activeMicStreamPath;
	activeMicStreamPath = null;
	if (audioPath) {
		await fs.rm(audioPath, { force: true }).catch(() => undefined);
	}
}

export function registerMicChunkStreamHandlers() {
	ipcMain.handle("mic-chunk-start", async (_, fileName: unknown) => {
		try {
			await discardActiveMicStream();
			const recordingsDir = await getRecordingsDir();
			const audioPath = resolveRecordedVideoStoragePath(recordingsDir, fileName);
			await fs.writeFile(audioPath, Buffer.alloc(0));
			activeMicStreamPath = audioPath;
			return { success: true };
		} catch (error) {
			activeMicStreamPath = null;
			console.error("Failed to start microphone safety-net stream:", error);
			return { success: false, error: String(error) };
		}
	});

	ipcMain.handle("mic-chunk-append", async (_, chunk: ArrayBuffer) => {
		if (!activeMicStreamPath) {
			return { success: false, error: "No active microphone stream" };
		}
		try {
			await fs.appendFile(activeMicStreamPath, Buffer.from(chunk));
			return { success: true };
		} catch (error) {
			console.error("Failed to append microphone safety-net chunk:", error);
			return { success: false, error: String(error) };
		}
	});

	ipcMain.handle("mic-chunk-discard", async () => {
		await discardActiveMicStream();
		return { success: true };
	});
}

/**
 * Hands the safety-net file to the caller (crash recovery) and clears the
 * active-stream pointer. Does NOT delete the file - the caller owns it now.
 */
export function takeActiveMicStreamPath(): string | null {
	const path = activeMicStreamPath;
	activeMicStreamPath = null;
	return path;
}
