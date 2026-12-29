import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import { BrowserWindow } from "electron";
import { readWindowsCaptureHelperStages } from "../../../src/lib/feedback/nativeCaptureDiagnostics";
import { getWindowsCaptureExePath } from "../paths/binaries";
import {
	lastNativeCaptureDiagnostics,
	nativeScreenRecordingActive,
	selectedSource,
	setNativeScreenRecordingActive,
	setWindowsCapturePaused,
	setWindowsCaptureProcess,
	setWindowsCaptureStopRequested,
	setWindowsCaptureTargetPath,
	setWindowsCaptureTempPath,
	setWindowsNativeCaptureActive,
	setWindowsPendingVideoPath,
	windowsCaptureOutputBuffer,
	windowsCaptureProcess,
	windowsCaptureStopRequested,
	windowsCaptureTargetPath,
	windowsCaptureTempPath,
	windowsMicAudioPath,
	windowsNativeCaptureActive,
	windowsSystemAudioPath,
} from "../state";
import type { AudioSyncAdjustment, NativeCaptureDiagnostics } from "../types";
import { moveFileWithOverwrite } from "../utils";
import { recordNativeCaptureDiagnostics, validateRecordedVideo } from "./diagnostics";
import { emitRecordingInterrupted } from "./events";
import { parseNativeCaptureInterruption } from "./interruption";
import { attachNativeCaptureStdinLifecycle } from "./nativeCaptureCommand";
import type { CaptureStopResult } from "./ownerRecovery";

const WINDOWS_CAPTURE_STOP_TIMEOUT_MS = 45_000;
type CaptureDiagnostics = Omit<NativeCaptureDiagnostics, "timestamp">;
const waitingForClose = new WeakMap<ChildProcessWithoutNullStreams, CaptureDiagnostics>();

export type NativeWindowsVideoPaddingResult = {
	padded: boolean;
	durationSeconds: number;
	containerDurationSeconds: number;
	targetDurationSeconds: number;
	padDurationSeconds: number;
};

export type NativeWindowsAudioMuxResult = {
	muxed: boolean;
	videoDurationSeconds: number;
	muxTimeoutMs: number;
	audioInputs: string[];
	audio: Record<
		string,
		{
			path: string;
			sizeBytes: number;
			durationSeconds: number;
			startDelayMs: number | null;
			adjustment: AudioSyncAdjustment;
		}
	>;
	outputPath?: string;
	keptAudioSidecars?: boolean;
};

export async function isNativeWindowsCaptureAvailable(): Promise<boolean> {
	if (process.platform !== "win32") return false;

	const os = await import("node:os");
	const [major, , build] = os.release().split(".").map(Number);
	const supported = major >= 10 && build >= 19041;
	if (!supported) return false;

	try {
		await fs.access(getWindowsCaptureExePath(), fsConstants.X_OK);
	} catch {
		return false;
	}

	return true;
}

export function waitForWindowsCaptureStart(proc: ChildProcessWithoutNullStreams) {
	return new Promise<{
		captureSize: {
			width: number;
			height: number;
			physicalOrigin?: { x: number; y: number };
		} | null;
		systemAudioCaptureUnavailable: boolean;
	}>((resolve, reject) => {
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error("Timed out waiting for native Windows capture to start"));
		}, 12000);

		let stdoutBuffer = "";
		const onStdout = (chunk: Buffer) => {
			stdoutBuffer += chunk.toString();
			if (stdoutBuffer.includes("Recording started")) {
				cleanup();
				const match = stdoutBuffer.match(/^CAPTURE_SIZE:(\d+)x(\d+)\r?$/m);
				const width = Number(match?.[1]);
				const height = Number(match?.[2]);
				const origin = stdoutBuffer.match(/^CAPTURE_ORIGIN:(-?\d+),(-?\d+)\r?$/m);
				const physicalOrigin = origin
					? { x: Number(origin[1]), y: Number(origin[2]) }
					: undefined;
				const captureSize =
					width > 0 && height > 0
						? { width, height, ...(physicalOrigin ? { physicalOrigin } : {}) }
						: null;
				resolve({
					captureSize,
					systemAudioCaptureUnavailable: /^SYSTEM_AUDIO_CAPTURE_UNAVAILABLE\r?$/m.test(
						stdoutBuffer,
					),
				});
			}
		};

		const onError = (error: Error) => {
			cleanup();
			reject(error);
		};

		const onClose = (code: number | null) => {
			cleanup();
			reject(
				new Error(
					windowsCaptureOutputBuffer.trim() ||
						`Native Windows capture exited before recording started (code ${code ?? "unknown"})`,
				),
			);
		};

		const cleanup = () => {
			clearTimeout(timer);
			proc.stdout.off("data", onStdout);
			proc.off("error", onError);
			proc.off("close", onClose);
		};

		proc.stdout.on("data", onStdout);
		proc.once("error", onError);
		// `exit` can arrive before stderr flushes the startup failure reason.
		proc.once("close", onClose);
	});
}

export function waitForWindowsCaptureStop(
	proc: ChildProcessWithoutNullStreams,
	timeoutMs = WINDOWS_CAPTURE_STOP_TIMEOUT_MS,
) {
	const stdinState = attachNativeCaptureStdinLifecycle(proc);
	return new Promise<string>((resolve, reject) => {
		if (stdinState.error) {
			reject(stdinState.error);
			return;
		}
		let settled = false;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			callback();
		};

		const timer = setTimeout(() => {
			finish(() => {
				const stages = readWindowsCaptureHelperStages(windowsCaptureOutputBuffer);
				const stage = stages[stages.length - 1];
				try {
					if (!proc.killed) proc.kill();
				} catch {
					// The process may already be gone; the caller only needs the timeout error.
				}
				reject(
					new Error(
						`Timed out waiting for native Windows capture to stop${stage ? ` (last helper stage: ${stage})` : ""}`,
					),
				);
			});
		}, timeoutMs);

		// Closing the frame pool and draining audio can use most of the deadline.
		// Give MP4 finalization its own budget once, without extending a stalled
		// resume, repeated logging, or an indefinitely hung sink writer.
		const onProgress = () => {
			const stages = readWindowsCaptureHelperStages(windowsCaptureOutputBuffer);
			const latest = stages[stages.length - 1];
			if (latest !== "finalizing video") return;
			proc.stderr.off("data", onProgress);
			timer.refresh();
		};

		const onClose = (code: number | null) => {
			finish(() => {
				const match = windowsCaptureOutputBuffer.match(
					/(?:^|\n)Recording (?:stopped|interrupted)\. Output path: ([^\r\n]+)/,
				);
				if (match?.[1]) {
					resolve(match[1].trim());
					return;
				}
				const capturedPath = windowsCaptureTempPath || windowsCaptureTargetPath;
				if (code === 0 && capturedPath) {
					resolve(capturedPath);
					return;
				}
				reject(
					new Error(
						windowsCaptureOutputBuffer.trim() ||
							`Native Windows capture exited with code ${code ?? "unknown"}`,
					),
				);
			});
		};

		const onError = (error: Error) => {
			finish(() => {
				reject(error);
			});
		};

		const cleanup = () => {
			clearTimeout(timer);
			proc.stderr.off("data", onProgress);
			proc.off("close", onClose);
			proc.stdin.off("error", onError);
			proc.off("error", onError);
		};

		proc.stderr.on("data", onProgress);
		proc.once("close", onClose);
		proc.stdin.once("error", onError);
		proc.once("error", onError);
	});
}

export function recordWindowsCaptureWaitingForClose(
	proc: ChildProcessWithoutNullStreams,
	diagnostics: CaptureDiagnostics,
) {
	waitingForClose.set(proc, diagnostics);
	recordNativeCaptureDiagnostics({ ...diagnostics, recovery: "waiting-for-close" });
}

export function attachWindowsCaptureLifecycle(
	proc: ChildProcessWithoutNullStreams,
	onInterrupted?: () => Promise<CaptureStopResult | null> | void,
) {
	attachNativeCaptureStdinLifecycle(proc);
	proc.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
		const waiting = waitingForClose.get(proc);
		waitingForClose.delete(proc);
		if (windowsCaptureProcess && windowsCaptureProcess !== proc) return;
		const wasActive = windowsNativeCaptureActive;
		setWindowsCaptureProcess(null);

		if (!wasActive || windowsCaptureStopRequested) {
			return;
		}

		const message =
			parseNativeCaptureInterruption(windowsCaptureOutputBuffer) ||
			"Recording stopped unexpectedly.";
		const closedDetails: CaptureDiagnostics = {
			...waiting,
			backend: "windows-wgc",
			phase: "stop",
			sourceType: waiting?.sourceType ?? selectedSource?.sourceType,
			helperClosed: true,
			helperExitCode: code,
			helperSignal: signal,
			helperKillRequested: proc.killed,
			processOutput: windowsCaptureOutputBuffer.trim() || waiting?.processOutput,
			error: waiting?.error ?? message,
			recovery: undefined,
		};
		const closed =
			waiting || nativeScreenRecordingActive
				? recordNativeCaptureDiagnostics(closedDetails)
				: undefined;
		setNativeScreenRecordingActive(false);
		setWindowsNativeCaptureActive(false);
		setWindowsCaptureStopRequested(false);
		// Reserve recovery before captureExited releases the recording owner.
		const recoveryTargetPath = windowsCaptureTargetPath ?? windowsCaptureTempPath;
		const recovery = onInterrupted?.();
		if (waiting && recovery) {
			const recordOutcome = (result: CaptureStopResult | null) => {
				const latest = lastNativeCaptureDiagnostics;
				const isSameCapture =
					latest === closed ||
					(Boolean(recoveryTargetPath) &&
						latest?.backend === "windows-wgc" &&
						latest.phase === "mux" &&
						latest.outputPath === recoveryTargetPath);
				recordNativeCaptureDiagnostics(
					{
						...closedDetails,
						outputPath: result?.path ?? closedDetails.outputPath,
						recovery: result?.success ? "recovered" : "unrecoverable",
					},
					// Keep the result in support history without replacing a newer capture.
					{
						updateLatest:
							isSameCapture && !windowsCaptureProcess && !nativeScreenRecordingActive,
					},
				);
			};
			void recovery.then(recordOutcome, () => recordOutcome(null));
		}

		const sourceName = selectedSource?.name ?? "Screen";
		BrowserWindow.getAllWindows().forEach((window) => {
			if (!window.isDestroyed()) {
				window.webContents.send("recording-state-changed", {
					recording: false,
					sourceName,
				});
			}
		});

		emitRecordingInterrupted("capture-stopped", message);
	});
}

/** Recover only a closed helper's finalized output; never read an active MP4. */
export async function recoverNativeWindowsCaptureOutput() {
	if (windowsNativeCaptureActive || windowsCaptureProcess) return null;
	const match = windowsCaptureOutputBuffer.match(
		/(?:^|\n)Recording (?:stopped|interrupted)\. Output path: ([^\r\n]+)/,
	);
	const capturedPath = match?.[1]?.trim() || windowsCaptureTempPath;
	if (!capturedPath) return null;
	const targetPath = windowsCaptureTargetPath;
	const tempPath = windowsCaptureTempPath;
	const output = windowsCaptureOutputBuffer;
	const systemAudioPath = windowsSystemAudioPath;
	const micAudioPath = windowsMicAudioPath;
	const finalPath = targetPath ?? capturedPath;
	const isCurrent = () =>
		!windowsNativeCaptureActive &&
		!windowsCaptureProcess &&
		windowsCaptureTargetPath === targetPath &&
		windowsCaptureTempPath === tempPath &&
		windowsCaptureOutputBuffer === output &&
		windowsSystemAudioPath === systemAudioPath &&
		windowsMicAudioPath === micAudioPath;
	try {
		// Validate before publishing it into the recording library. Failed encoder
		// finalization remains on disk for manual recovery, never a false success.
		await validateRecordedVideo(capturedPath);
		if (!isCurrent()) return null;
		for (const [kind, destination] of [
			["system", systemAudioPath],
			["mic", micAudioPath],
		] as const) {
			if (!destination) continue;
			const source = capturedPath.replace(/\.mp4$/i, `.${kind}.wav`);
			for (const suffix of ["", ".json"]) {
				if (source === destination) continue;
				try {
					await fs.access(source + suffix);
				} catch {
					continue;
				}
				if (!isCurrent()) return null;
				await moveFileWithOverwrite(source + suffix, destination + suffix);
			}
		}
		if (!isCurrent()) return null;
		if (capturedPath !== finalPath) await moveFileWithOverwrite(capturedPath, finalPath);
		if (!isCurrent()) return null;
		setNativeScreenRecordingActive(false);
		setWindowsCapturePaused(false);
		setWindowsPendingVideoPath(finalPath);
		setWindowsCaptureTargetPath(null);
		setWindowsCaptureTempPath(null);
		const interruption = parseNativeCaptureInterruption(output);
		return {
			success: true,
			path: finalPath,
			...(interruption
				? {
						error: `Recording interrupted: ${interruption}. A partial recording was saved.`,
					}
				: {}),
		};
	} catch (error) {
		console.warn("Failed to recover interrupted native Windows recording:", error);
		return null;
	}
}

export async function muxNativeWindowsVideoWithAudio(
	videoPath: string,
	systemAudioPath: string | null,
	micAudioPath: string | null,
): Promise<NativeWindowsAudioMuxResult> {
	const start = Date.now();
	console.log("[PERF:MAIN] muxNativeWindowsVideoWithAudio: STARTED");
	const audio: NativeWindowsAudioMuxResult["audio"] = {};
	const audioInputs: string[] = [];

	const videoPathWithoutExt = videoPath.replace(/\.[^.]+$/u, "");

	// Optimization: instead of heavy FFmpeg muxing, we just move the audio sidecars
	// to their final companion paths so the editor can find them as separate tracks.
	if (systemAudioPath) {
		const finalSystemPath = `${videoPathWithoutExt}.system.wav`;
		try {
			const stat = await fs.stat(systemAudioPath);
			if (stat.size > 0) {
				if (systemAudioPath !== finalSystemPath) {
					await moveFileWithOverwrite(systemAudioPath, finalSystemPath);
				}
				audioInputs.push("system");
				audio.system = {
					path: finalSystemPath,
					sizeBytes: stat.size,
					durationSeconds: 0,
					startDelayMs: null,
					adjustment: { mode: "none", delayMs: 0, tempoRatio: 1, durationDeltaMs: 0 },
				};
			}
		} catch (err) {
			console.error(`[mux-win] Failed to handle system audio:`, err);
		}
	}

	if (micAudioPath) {
		const finalMicPath = `${videoPathWithoutExt}.mic.wav`;
		try {
			const stat = await fs.stat(micAudioPath);
			if (stat.size > 0) {
				if (micAudioPath !== finalMicPath) {
					await moveFileWithOverwrite(micAudioPath, finalMicPath);
				}
				audioInputs.push("mic");
				audio.mic = {
					path: finalMicPath,
					sizeBytes: stat.size,
					durationSeconds: 0,
					startDelayMs: null,
					adjustment: { mode: "none", delayMs: 0, tempoRatio: 1, durationDeltaMs: 0 },
				};
			}
		} catch (err) {
			console.error(`[mux-win] Failed to handle mic audio:`, err);
		}
	}

	console.log(`[PERF:MAIN] muxNativeWindowsVideoWithAudio: COMPLETED in ${Date.now() - start}ms`);

	return {
		muxed: false,
		videoDurationSeconds: 0, // No longer needed here
		muxTimeoutMs: 0,
		audioInputs,
		audio,
		keptAudioSidecars: true,
	};
}
