import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { takeActiveMicStreamPath } from "../register/micChunkStream";
import { finalizeActiveWebcamStream } from "../register/webcamChunkStream";
import { nativeScreenRecordingActive, setCurrentRecordingSession } from "../state";
import { stopNativeMacCaptureForCrashRecovery } from "./mac";

const execFileAsync = promisify(execFile);

/**
 * Runs when the HUD renderer crashes while a recording is active. The
 * renderer owns none of the capture - the native screen helper, webcam
 * chunk writer, and cursor sampler all live in the main process or a
 * separate OS process - so everything already on disk can be finalized
 * into an openable project without the renderer's help.
 *
 * Scope: macOS native screen capture only (what this app actually uses for
 * recording). Browser-captured screen recording and the Windows/Linux
 * native paths aren't covered here.
 */
export async function recoverRecordingAfterRendererCrash(): Promise<{
	recovered: boolean;
	hadActiveRecording: boolean;
	videoPath?: string;
}> {
	if (process.platform !== "darwin" || !nativeScreenRecordingActive) {
		return { recovered: false, hadActiveRecording: false };
	}

	console.error(
		"[crash-recovery] Renderer crashed during an active recording. Attempting recovery.",
	);

	const result = await stopNativeMacCaptureForCrashRecovery();
	if (!result?.success || !result.path) {
		console.error("[crash-recovery] Could not recover the native screen recording.");
		return { recovered: false, hadActiveRecording: true };
	}
	const videoPath = result.path;

	const webcamResult = await finalizeActiveWebcamStream();
	const webcamPath = webcamResult.success ? (webcamResult.path ?? null) : null;

	const micStreamPath = takeActiveMicStreamPath();
	if (micStreamPath) {
		// Best-effort conversion to the `.mic.wav` sidecar the editor looks for.
		// Skips the filter chain the normal pipeline applies (mic profile,
		// noise/echo settings) - this is a crash fallback, not the primary path.
		const sidecarPath = `${videoPath.replace(/\.[^.]+$/, "")}.mic.wav`;
		try {
			await execFileAsync(
				getFfmpegBinaryPath(),
				[
					"-y",
					"-hide_banner",
					"-nostdin",
					"-nostats",
					"-i",
					micStreamPath,
					"-vn",
					"-ac",
					"1",
					"-ar",
					"48000",
					"-c:a",
					"pcm_s16le",
					sidecarPath,
				],
				{ timeout: 120000, maxBuffer: 10 * 1024 * 1024 },
			);
		} catch (error) {
			console.warn("[crash-recovery] Failed to recover fallback microphone audio:", error);
		} finally {
			await fs.rm(micStreamPath, { force: true }).catch(() => undefined);
		}
	}

	if (webcamPath) {
		setCurrentRecordingSession({
			videoPath,
			webcamPath,
			timeOffsetMs: 0,
			hideOverlayCursorByDefault: false,
		});
	}

	return { recovered: true, hadActiveRecording: true, videoPath };
}
