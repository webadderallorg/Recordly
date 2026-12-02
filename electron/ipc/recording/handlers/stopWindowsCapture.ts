import { once } from "node:events";
import {
	persistPendingCursorTelemetry,
	snapshotCursorTelemetryForPersistence,
} from "../../cursor/telemetry";
import {
	selectedSource,
	setNativeScreenRecordingActive,
	setWindowsCapturePaused,
	setWindowsCaptureProcess,
	setWindowsCaptureStopRequested,
	setWindowsCaptureTargetPath,
	setWindowsCaptureTempPath,
	setWindowsMicAudioPath,
	setWindowsNativeCaptureActive,
	setWindowsOrphanedMicAudioPath,
	setWindowsPendingVideoPath,
	setWindowsSystemAudioPath,
	windowsCaptureOutputBuffer,
	windowsCaptureProcess,
	windowsCaptureTargetPath,
	windowsCaptureTempPath,
	windowsMicAudioPath,
	windowsOrphanedMicAudioPath,
	windowsSystemAudioPath,
} from "../../state";
import type { NativeCaptureDiagnostics } from "../../types";
import { moveFileWithOverwrite } from "../../utils";
import {
	getFileSizeIfPresent,
	recordNativeCaptureDiagnostics,
	validateRecordedVideo,
} from "../diagnostics";
import { parseNativeCaptureInterruption } from "../interruption";
import {
	recordWindowsCaptureWaitingForClose,
	recoverNativeWindowsCaptureOutput,
	waitForWindowsCaptureStop,
} from "../windows";
import {
	cleanupWindowsOrphanedMicAudioPath,
	pathExists,
	resolveExistingPath,
	writeWindowsRecordingDiagnostics,
} from "./nativeCaptureSupport";

const mp4Extension = /\.mp4$/i;
const WINDOWS_CAPTURE_CLOSE_GRACE_MS = 1_000;

export async function stopWindowsCapture() {
	const proc = windowsCaptureProcess;
	const sourceType = selectedSource?.sourceType;
	const startedAt = performance.now();
	let stopStage: NativeCaptureDiagnostics["stopStage"] = "request-helper-stop";
	const stopDetails = () => ({
		sourceType,
		stopStage,
		stopElapsedMs: Math.round(performance.now() - startedAt),
		helperClosed: proc ? windowsCaptureProcess !== proc : undefined,
		helperExitCode: proc?.exitCode,
		helperSignal: proc?.signalCode,
		helperKillRequested: proc?.killed,
	});
	let stagedTempVideoPath = windowsCaptureTempPath;
	let stagedTempSystemAudioPath =
		windowsCaptureTempPath?.replace(mp4Extension, ".system.wav") ?? null;
	let stagedTempMicAudioPath = windowsCaptureTempPath?.replace(mp4Extension, ".mic.wav") ?? null;
	try {
		if (!proc) {
			throw new Error("Native Windows capture process is not running");
		}

		const preferredVideoPath = windowsCaptureTargetPath;
		const preferredOrphanedMicAudioPath = windowsOrphanedMicAudioPath;
		const diagnosticsSystemAudioPath = windowsSystemAudioPath;
		const diagnosticsMicAudioPath = windowsMicAudioPath;
		setWindowsCaptureStopRequested(true);
		proc.stdin.write("stop\n");
		stopStage = "wait-for-helper";
		const tempVideoPath = await waitForWindowsCaptureStop(proc);
		stagedTempVideoPath = tempVideoPath;
		const finalVideoPath = preferredVideoPath ?? tempVideoPath;

		// Native Windows capture results are initially written to a safe temporary path
		// (to avoid encoding failures with non-ASCII characters). We move them to the final
		// destination now using Node.js, which handles Unicode paths correctly.
		stopStage = "move-recording";
		if (tempVideoPath !== finalVideoPath) {
			await moveFileWithOverwrite(tempVideoPath, finalVideoPath);
		}

		const hasMp4Extension = mp4Extension.test(tempVideoPath);
		if (windowsSystemAudioPath && hasMp4Extension) {
			const tempAudioPath = tempVideoPath.replace(mp4Extension, ".system.wav");
			stagedTempSystemAudioPath = tempAudioPath;
			const finalAudioPath = windowsSystemAudioPath;
			if (await pathExists(tempAudioPath)) {
				await moveFileWithOverwrite(tempAudioPath, finalAudioPath);
				const tempJson = tempAudioPath + ".json";
				if (await pathExists(tempJson)) {
					await moveFileWithOverwrite(tempJson, finalAudioPath + ".json");
				}
			}
		}

		if (windowsMicAudioPath && hasMp4Extension) {
			const tempMicPath = tempVideoPath.replace(mp4Extension, ".mic.wav");
			stagedTempMicAudioPath = tempMicPath;
			const finalMicPath = windowsMicAudioPath;
			if (await pathExists(tempMicPath)) {
				await moveFileWithOverwrite(tempMicPath, finalMicPath);
				const tempJson = tempMicPath + ".json";
				if (await pathExists(tempJson)) {
					await moveFileWithOverwrite(tempJson, finalMicPath + ".json");
				}
			}
		}
		stopStage = "validate-recording";
		const validation = await validateRecordedVideo(finalVideoPath);

		setWindowsCaptureProcess(null);
		setWindowsNativeCaptureActive(false);
		setNativeScreenRecordingActive(false);
		setWindowsCaptureTargetPath(null);
		setWindowsCaptureTempPath(null);
		setWindowsCaptureStopRequested(false);
		setWindowsCapturePaused(false);
		setWindowsOrphanedMicAudioPath(null);
		await cleanupWindowsOrphanedMicAudioPath(preferredOrphanedMicAudioPath);
		setWindowsPendingVideoPath(finalVideoPath);
		stopStage = "complete";
		const diagnostics = stopDetails();
		recordNativeCaptureDiagnostics({
			...diagnostics,
			backend: "windows-wgc",
			phase: "stop",
			outputPath: finalVideoPath,
			systemAudioPath: diagnosticsSystemAudioPath,
			microphonePath: diagnosticsMicAudioPath,
			processOutput: windowsCaptureOutputBuffer.trim() || undefined,
			fileSizeBytes: validation.fileSizeBytes,
		});
		await writeWindowsRecordingDiagnostics(finalVideoPath, {
			phase: "stop",
			outputPath: finalVideoPath,
			systemAudioPath: diagnosticsSystemAudioPath,
			microphonePath: diagnosticsMicAudioPath,
			processOutput: windowsCaptureOutputBuffer.trim() || undefined,
			details: {
				...diagnostics,
				fileSizeBytes: validation.fileSizeBytes,
				durationSeconds: validation.durationSeconds,
			},
		});

		// Persist cursor telemetry before returning so the editor can find it immediately
		snapshotCursorTelemetryForPersistence();
		try {
			await persistPendingCursorTelemetry(finalVideoPath);
		} catch (error) {
			console.warn("Failed to persist cursor telemetry during native stop:", error);
		}

		const interruption = parseNativeCaptureInterruption(windowsCaptureOutputBuffer);
		return {
			success: true,
			path: finalVideoPath,
			...(interruption
				? {
						error: `Recording interrupted: ${interruption}. A partial recording was saved.`,
					}
				: {}),
		};
	} catch (error) {
		console.error("Failed to stop native Windows capture:", error);
		const closingProcess = windowsCaptureProcess;
		if (closingProcess) {
			setNativeScreenRecordingActive(false);
			try {
				if (!closingProcess.killed) closingProcess.kill();
			} catch {
				// Retain the writer reservation even when termination is refused.
			}
			// Termination and pipe closure are separate events. Let the manual stop
			// recover a closed file before handing ownership to interrupted recovery.
			if (closingProcess.killed && windowsCaptureProcess === closingProcess) {
				await once(closingProcess, "close", {
					signal: AbortSignal.timeout(WINDOWS_CAPTURE_CLOSE_GRACE_MS),
				}).catch(() => undefined);
			}
		}
		if (windowsCaptureProcess) {
			// Let the close handler recover if the writer is still open after the grace period.
			setWindowsCaptureStopRequested(false);
			recordWindowsCaptureWaitingForClose(windowsCaptureProcess, {
				...stopDetails(),
				backend: "windows-wgc",
				phase: "stop",
				outputPath: stagedTempVideoPath ?? windowsCaptureTargetPath,
				systemAudioPath: stagedTempSystemAudioPath ?? windowsSystemAudioPath,
				microphonePath: stagedTempMicAudioPath ?? windowsMicAudioPath,
				processOutput: windowsCaptureOutputBuffer.trim() || undefined,
				error: String(error),
			});
			return {
				success: false,
				message: "Recording is still closing. Its files have been preserved for recovery.",
				error: `${String(error)}${stagedTempVideoPath ? ` Recording files: ${stagedTempVideoPath}` : ""}`,
			};
		}
		setWindowsNativeCaptureActive(false);
		const closedRecovery = await recoverNativeWindowsCaptureOutput();
		const fallbackPath =
			closedRecovery?.path ??
			(await resolveExistingPath(
				windowsCaptureTargetPath,
				windowsCaptureTempPath,
				stagedTempVideoPath,
			));
		const recoveredSystemAudioPath = await resolveExistingPath(
			windowsSystemAudioPath,
			stagedTempSystemAudioPath,
		);
		const recoveredMicAudioPath = await resolveExistingPath(
			windowsMicAudioPath,
			stagedTempMicAudioPath,
		);
		const fallbackOrphanedMicAudioPath = windowsOrphanedMicAudioPath;
		const diagnosticsSystemAudioPath = recoveredSystemAudioPath ?? windowsSystemAudioPath;
		const diagnosticsMicAudioPath = recoveredMicAudioPath ?? windowsMicAudioPath;
		setWindowsNativeCaptureActive(false);
		setNativeScreenRecordingActive(false);
		setWindowsCaptureProcess(null);
		setWindowsCaptureStopRequested(false);
		setWindowsCapturePaused(false);
		setWindowsOrphanedMicAudioPath(null);

		if (fallbackPath) {
			try {
				const validation = await validateRecordedVideo(fallbackPath);
				setWindowsPendingVideoPath(fallbackPath);
				setWindowsCaptureTargetPath(null);
				setWindowsCaptureTempPath(null);
				setWindowsSystemAudioPath(recoveredSystemAudioPath);
				setWindowsMicAudioPath(recoveredMicAudioPath);
				await cleanupWindowsOrphanedMicAudioPath(fallbackOrphanedMicAudioPath);
				const diagnostics = stopDetails();
				recordNativeCaptureDiagnostics({
					...diagnostics,
					recovery: "recovered",
					backend: "windows-wgc",
					phase: "stop",
					outputPath: fallbackPath,
					systemAudioPath: diagnosticsSystemAudioPath,
					microphonePath: diagnosticsMicAudioPath,
					processOutput: windowsCaptureOutputBuffer.trim() || undefined,
					fileSizeBytes: validation.fileSizeBytes,
					error: String(error),
				});
				await writeWindowsRecordingDiagnostics(fallbackPath, {
					phase: "stop",
					outputPath: fallbackPath,
					systemAudioPath: diagnosticsSystemAudioPath,
					microphonePath: diagnosticsMicAudioPath,
					processOutput: windowsCaptureOutputBuffer.trim() || undefined,
					error: String(error),
					details: {
						...diagnostics,
						fileSizeBytes: validation.fileSizeBytes,
						durationSeconds: validation.durationSeconds,
						recoveredAfterStopFailure: true,
					},
				});
				return { success: true, path: fallbackPath };
			} catch {
				// File is absent or failed validation.
			}
		}

		setWindowsPendingVideoPath(null);
		await cleanupWindowsOrphanedMicAudioPath(fallbackOrphanedMicAudioPath);

		const fileSizeBytes = await getFileSizeIfPresent(fallbackPath);
		const diagnostics = stopDetails();
		recordNativeCaptureDiagnostics({
			...diagnostics,
			recovery: "unrecoverable",
			backend: "windows-wgc",
			phase: "stop",
			outputPath: fallbackPath,
			systemAudioPath: diagnosticsSystemAudioPath,
			microphonePath: diagnosticsMicAudioPath,
			processOutput: windowsCaptureOutputBuffer.trim() || undefined,
			fileSizeBytes,
			error: String(error),
		});
		await writeWindowsRecordingDiagnostics(fallbackPath, {
			phase: "stop",
			outputPath: fallbackPath,
			systemAudioPath: diagnosticsSystemAudioPath,
			microphonePath: diagnosticsMicAudioPath,
			processOutput: windowsCaptureOutputBuffer.trim() || undefined,
			error: String(error),
			details: {
				...diagnostics,
				fileSizeBytes,
			},
		});

		return {
			success: false,
			message: "Failed to stop native Windows capture",
			error: `${String(error)}${fallbackPath ? ` Recording files: ${fallbackPath}` : ""}`,
		};
	}
}
