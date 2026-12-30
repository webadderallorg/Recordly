import type { ChildProcessByStdio } from "node:child_process";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { getSystemErrorMap } from "node:util";
import type { SaveDialogOptions } from "electron";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { nativeT } from "../../nativeI18n";
import {
	getAvailableExportPath,
	getSelectedExportPath,
	saveExportToAvailablePath,
} from "../export/availableExportPath";
import {
	closeExportStream,
	isOwnedExportPath,
	openExportStream,
	registerOwnedExportPath,
	releaseOwnedExportPath,
	reserveExportForSave,
	writeToExportStream,
} from "../export/exportStream";
import {
	cancelNativeStaticLayoutSession,
	cancelNativeVideoExportSession,
	enqueueNativeVideoExportFrameWrite,
	enqueueNativeVideoExportFrameWrites,
	exportNativeStaticLayoutVideo,
	flushNativeVideoExportPendingWriteRequests,
	getExportHardwareInfo,
	getNativeExportCapabilities,
	getNativeVideoExportMaxQueuedWriteBytes,
	getNativeVideoExportSessionError,
	isHardwareAcceleratedVideoEncoder,
	isIgnorableNativeVideoExportStreamError,
	muxExportedVideoAudioBuffer,
	muxNativeVideoExportAudio,
	type NativeStaticLayoutExportOptions,
	type NativeVideoExportSession,
	nativeStaticLayoutExportSessions,
	nativeVideoExportSessions,
	probeNativeVideoMetadata,
	registerNativeVideoExportSession,
	releaseNativeVideoExportSession,
	removeTemporaryExportFile,
	resolveNativeVideoEncoder,
	sendNativeVideoExportWriteFrameResult,
	settleNativeVideoExportWriteFrameRequest,
	watchExportOwner,
} from "../export/native-video";
import { saveAgentAudio } from "../export/saveAgentAudio";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { observeShareExportSource, progressiveShareFfmpegArgs } from "../growingShareUpload";
import {
	buildNativeH264StreamExportArgs,
	buildNativeVideoExportArgs,
	getNativeVideoInputByteSize,
	type NativeExportEncodingMode,
	type NativeVideoExportFinishOptions,
} from "../nativeVideoExport";
import { isLinkedPreview, isPreviewCacheFile } from "../preview-proxy/storage";
import {
	getAssetRootPath,
	isAllowedLocalReadPath,
	resolveApprovedLocalMediaPath,
} from "../project/manager";
import { approveUserPath } from "../utils";
import {
	type CaptionSidecarPayload,
	getCaptionSidecarExtensions,
	parseCaptionSidecarPayload,
	withCaptionSidecarMessage,
	writeCaptionSidecarsBestEffort,
} from "./exportCaptionSidecars";
import { recordAppProcessDiagnostic, startMainDiagnosticOperation } from "./exportDiagnostics";

function getPartialExportDestinationPath(destinationPath: string) {
	const parsed = path.parse(destinationPath);
	const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	return path.join(parsed.dir, `.recordly-partial-${parsed.name}-${suffix}${parsed.ext}`);
}

const MAX_IN_MEMORY_EXPORT_BYTES = 0x7fffffff;
const systemErrorCodes = new Set(Array.from(getSystemErrorMap().values(), ([code]) => code));
const exportFileSystemCalls = new Set(["close", "copyfile", "lstat", "mkdir", "open", "rename"]);
type ExportDestinationKind = "volume-root" | "folder";

function isVolumeRoot(directory: string) {
	return directory === path.parse(directory).root;
}

function exportDestinationKind(destination: string): ExportDestinationKind {
	return isVolumeRoot(path.dirname(destination)) ? "volume-root" : "folder";
}

function recordExportOutputFailure(
	operationId: string,
	destinationKind: ExportDestinationKind,
	error: unknown,
) {
	const { code, syscall } = error instanceof Error ? (error as NodeJS.ErrnoException) : {};
	void recordAppProcessDiagnostic(
		"warn",
		`[export-save] failed ${JSON.stringify({
			operationId,
			destinationKind,
			code: code && systemErrorCodes.has(code) ? code : undefined,
			syscall: syscall && exportFileSystemCalls.has(syscall) ? syscall : undefined,
		})}`,
	);
}

function getInMemoryExportTooLargeMessage(byteLength: number) {
	if (byteLength <= MAX_IN_MEMORY_EXPORT_BYTES) {
		return null;
	}

	return "Export is too large for the legacy in-memory save path. Please retry with temp-file streaming enabled.";
}

// Check each ancestor because isPreviewCacheFile identifies direct cache entries.
function rejectPreviewDestination(candidate: string) {
	while (true) {
		if (isPreviewCacheFile(candidate)) throw new Error("Cannot export into the preview cache");
		const parent = path.dirname(candidate);
		if (candidate === parent) return;
		candidate = parent;
	}
}

async function checkExportDestination(destination: string) {
	const directory = await fs.realpath(path.dirname(destination));
	rejectPreviewDestination(path.join(directory, path.basename(destination)));
}

async function ensureExportDirectory(destinationPath: string) {
	const directory = path.dirname(destinationPath);
	// Check the nearest existing parent before creating missing folders.
	let ancestor = directory;
	while (true) {
		try {
			const existing = await fs.realpath(ancestor);
			rejectPreviewDestination(
				path.join(
					existing,
					path.relative(ancestor, directory),
					path.basename(destinationPath),
				),
			);
			break;
		} catch (error) {
			const parent = path.dirname(ancestor);
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === ancestor)
				throw error;
			ancestor = parent;
		}
	}
	// On Windows, mkdir throws EPERM on volume roots even with recursive enabled.
	if (!isVolumeRoot(directory)) await fs.mkdir(directory, { recursive: true });
	await checkExportDestination(destinationPath);
}

async function resolveExportTarget(destination: string) {
	// realpath cannot resolve a chain ending in a missing file. Resolve
	// each link relative to its physical parent before exclusive creation.
	let candidate = destination;
	const seen = new Set<string>();
	while (seen.size < 40) {
		const directory = await fs.realpath(path.dirname(candidate));
		candidate = path.join(directory, path.basename(candidate));
		rejectPreviewDestination(candidate);
		if (seen.has(candidate)) break;
		seen.add(candidate);
		const stat = await fs
			.lstat(candidate, { bigint: true })
			.catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
			});
		if (!stat?.isSymbolicLink()) return { target: candidate, expected: stat };
		// Keep ".." intact until realpath resolves any intermediate symlinks.
		const link = await fs.readlink(candidate);
		if (link.endsWith(path.sep) || [".", ".."].includes(path.basename(link)))
			throw new Error("Invalid export file");
		candidate = path.isAbsolute(link) ? link : directory + path.sep + link;
	}
	throw new Error("Too many export links");
}

async function writeDirectExport(destination: string, data: ArrayBuffer) {
	await ensureExportDirectory(destination);
	const { target, expected } = await resolveExportTarget(destination);
	if (!expected) return fs.writeFile(target, Buffer.from(data), { flag: "wx" });

	if (!expected.isFile()) throw new Error("Invalid export file");
	const handle = await fs.open(
		target,
		constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
	);
	try {
		const actual = await handle.stat({ bigint: true });
		if (
			actual.dev !== expected.dev ||
			actual.ino !== expected.ino ||
			(await isLinkedPreview(actual))
		)
			throw new Error("Invalid export target");
		await handle.truncate(0);
		await handle.writeFile(Buffer.from(data));
	} finally {
		await handle.close();
	}
}

export async function moveExportedTempFile(tempPath: string, destinationPath: string) {
	await ensureExportDirectory(destinationPath);
	try {
		await fs.rename(tempPath, destinationPath);
		return;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "EXDEV" && code !== "EPERM" && code !== "ENOTEMPTY" && code !== "EEXIST") {
			throw error;
		}
		// Cross-device or Windows permission quirks — fall back to copy + unlink so
		// exporting to a different volume still works.
	}

	const partialDestinationPath = getPartialExportDestinationPath(destinationPath);
	try {
		await fs.copyFile(tempPath, partialDestinationPath);
		try {
			await fs.rename(partialDestinationPath, destinationPath);
		} catch (renameError) {
			const code = (renameError as NodeJS.ErrnoException).code;
			if (code !== "EEXIST" && code !== "EPERM") {
				throw renameError;
			}

			const backupDestinationPath = getPartialExportDestinationPath(destinationPath);
			let movedExistingDestination = false;
			try {
				await fs.rename(destinationPath, backupDestinationPath);
				movedExistingDestination = true;
			} catch (backupError) {
				if ((backupError as NodeJS.ErrnoException).code !== "ENOENT") {
					throw backupError;
				}
			}

			try {
				await fs.rename(partialDestinationPath, destinationPath);
			} catch (replaceError) {
				if (movedExistingDestination) {
					await fs.rename(backupDestinationPath, destinationPath).catch(() => undefined);
				}
				throw replaceError;
			}

			if (movedExistingDestination) {
				await fs.rm(backupDestinationPath, { force: true }).catch((cleanupError) => {
					console.warn(
						`[export] Failed to remove backup file after replace (${backupDestinationPath}):`,
						cleanupError,
					);
				});
			}
		}
		try {
			await fs.rm(tempPath, { force: true });
		} catch (unlinkError) {
			// Copy succeeded, so the export itself is safe; surface the leaked temp
			// path instead of silently swallowing the failure so operators can
			// reclaim disk space manually if the OS temp reaper misses it.
			console.warn(
				`[export] Failed to remove temp file after cross-volume copy (${tempPath}):`,
				unlinkError,
			);
		}
	} catch (error) {
		await fs.rm(partialDestinationPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

function saveStreamedExport(
	tempPath: string,
	requestedPath: string,
	sidecarExtensions: readonly string[],
) {
	return saveExportToAvailablePath(
		requestedPath,
		async (destination, reservation) => {
			// Windows requires the reservation to be closed before replacing the file.
			await reservation.close();
			await moveExportedTempFile(tempPath, destination);
		},
		sidecarExtensions,
	);
}

async function resolveAllowedReadableFilePath(
	filePath: string,
	label: string,
	options: { mediaOnly?: boolean } = {},
) {
	if (typeof filePath !== "string" || filePath.trim().length === 0) {
		throw new Error(`${label} requires a file path`);
	}

	if (options.mediaOnly ?? true) {
		const resolvedMediaPath = await resolveApprovedLocalMediaPath(filePath);
		if (!resolvedMediaPath) {
			throw new Error(`${label} is not an approved readable media file`);
		}

		return resolvedMediaPath;
	}

	const resolvedPath = path.resolve(filePath);
	if (!isAllowedLocalReadPath(resolvedPath)) {
		throw new Error(`${label} is not approved for local reads`);
	}

	const realPath = await fs.realpath(resolvedPath).catch(() => null);
	if (!realPath) {
		throw new Error(`${label} does not exist`);
	}

	const stat = await fs.stat(realPath).catch(() => null);
	if (!stat?.isFile()) {
		throw new Error(`${label} is not a readable file`);
	}

	if (!isAllowedLocalReadPath(realPath)) {
		throw new Error(`${label} is not approved for local reads`);
	}

	return realPath;
}

async function sanitizeNativeStaticLayoutExportOptions(
	options: NativeStaticLayoutExportOptions,
): Promise<NativeStaticLayoutExportOptions> {
	const sanitized: NativeStaticLayoutExportOptions = {
		...options,
		inputPath: await resolveAllowedReadableFilePath(options.inputPath, "Native input"),
	};
	const mutableOptions = sanitized as unknown as Record<string, unknown>;
	if (
		typeof sanitized.backgroundVideoPath === "string" &&
		sanitized.backgroundVideoPath.startsWith("/wallpapers/")
	) {
		const name = decodeURIComponent(sanitized.backgroundVideoPath.slice("/wallpapers/".length));
		if (!name || path.basename(name) !== name || name === ".." || name === ".")
			throw Error("Invalid bundled video wallpaper");
		sanitized.backgroundVideoPath = path.join(getAssetRootPath(), "wallpapers", name);
	}

	for (const [field, label] of [
		["backgroundImagePath", "Native background image"],
		["backgroundVideoPath", "Native video wallpaper"],
		["webcamInputPath", "Native webcam input"],
		["cursorAtlasPath", "Native cursor atlas"],
	] as const) {
		const value = mutableOptions[field];
		if (typeof value === "string" && value.trim().length > 0) {
			mutableOptions[field] = await resolveAllowedReadableFilePath(value, label);
		} else if (value === "" || value === undefined) {
			mutableOptions[field] = null;
		} else if (value !== null) {
			throw new Error(`${label} must be a file path`);
		}
	}

	for (const [field, label] of [
		["cursorTelemetryPath", "Native cursor telemetry"],
		["cursorAtlasMetadataPath", "Native cursor atlas metadata"],
		["zoomTelemetryPath", "Native zoom telemetry"],
		["timelineMapPath", "Native timeline map"],
	] as const) {
		const value = mutableOptions[field];
		if (typeof value === "string" && value.trim().length > 0) {
			mutableOptions[field] = await resolveAllowedReadableFilePath(value, label, {
				mediaOnly: false,
			});
		} else if (value === "" || value === undefined) {
			mutableOptions[field] = null;
		} else if (value !== null) {
			throw new Error(`${label} must be a file path`);
		}
	}

	const audioOptions = sanitized.audioOptions;
	if (audioOptions?.audioSourcePath) {
		sanitized.audioOptions = {
			...audioOptions,
			audioSourcePath: await resolveAllowedReadableFilePath(
				audioOptions.audioSourcePath,
				"Native audio source",
			),
		};
	}

	return sanitized;
}

function isTempPathSafe(tempPath: string): boolean {
	const tempRoot = path.resolve(app.getPath("temp"));
	const candidate = path.resolve(tempPath);
	if (candidate === tempRoot) {
		return false;
	}
	const withSep = tempRoot.endsWith(path.sep) ? tempRoot : tempRoot + path.sep;
	return candidate.startsWith(withSep);
}

function getExportSaveDialogDefaultPath(fileName: string, sidecarExtensions: readonly string[]) {
	const requestedPath = path.join(app.getPath("downloads"), fileName);
	return getAvailableExportPath(requestedPath, sidecarExtensions).catch(() => requestedPath);
}

function reportExportCrash() {
	dialog.showErrorBox(app.getName(), nativeT("exportInterrupted"));
}

/**
 * Files saved by an export save (the dialog, or an earlier file of the same
 * multi-ratio export). Only these may receive later multi-ratio files without a
 * dialog; read approvals (e.g. the project's source video) are not enough.
 */
const savedExportPaths = new Set<string>();

function approveSavedExportPath(filePath: string) {
	approveUserPath(filePath);
	savedExportPaths.add(path.resolve(filePath));
}

export function registerExportHandlers() {
	ipcMain.handle(
		"suggest-export-file-name",
		async (_event, fileName: unknown, sidecarFormat: unknown) => {
			if (
				typeof fileName !== "string" ||
				/[<>:"/\\|?*\p{Cc}]/u.test(fileName) ||
				!/\.(mp4|gif)$/i.test(fileName)
			) {
				return null;
			}
			const sidecarExtensions = getCaptionSidecarExtensions(
				sidecarFormat === "srt" || sidecarFormat === "vtt" || sidecarFormat === "both"
					? { format: sidecarFormat }
					: null,
			);
			return path.basename(await getExportSaveDialogDefaultPath(fileName, sidecarExtensions));
		},
	);

	ipcMain.handle(
		"native-video-export-start",
		async (
			event,
			options: {
				width: number;
				height: number;
				frameRate: number;
				bitrate: number;
				encodingMode: NativeExportEncodingMode;
				inputMode?: "rawvideo" | "h264-stream";
				deliveryProfile?: "cloud";
			},
		) => {
			try {
				if (
					options.width <= 0 ||
					options.height <= 0 ||
					options.width % 2 !== 0 ||
					options.height % 2 !== 0
				) {
					throw new Error("Native export requires positive, even output dimensions");
				}

				const ffmpegPath = await getFfmpegBinaryPath();
				const inputMode = options.inputMode ?? "rawvideo";
				const sessionId = `recordly-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
				const outputPath = path.join(app.getPath("temp"), `${sessionId}.mp4`);
				observeShareExportSource(event.sender.id, outputPath);

				let encoderName: string;
				let ffmpegArgs: string[];

				if (inputMode === "h264-stream") {
					// Pre-encoded H.264 Annex B from browser VideoEncoder — just stream-copy into MP4
					encoderName = "h264-stream-copy";
					ffmpegArgs = buildNativeH264StreamExportArgs({
						frameRate: options.frameRate,
						outputPath,
					});
				} else {
					encoderName = await resolveNativeVideoEncoder(ffmpegPath, options);
					ffmpegArgs = buildNativeVideoExportArgs(encoderName, options, outputPath);
				}

				// The renderer may have exited while probing the encoder.
				if (event.sender.isDestroyed() || !event.senderFrame) {
					throw new Error("Export window closed during setup");
				}
				const ffmpegProcess = spawn(ffmpegPath, progressiveShareFfmpegArgs(ffmpegArgs), {
					stdio: ["pipe", "ignore", "pipe"],
				}) as ChildProcessByStdio<Writable, null, Readable>;
				// For rawvideo, frames are a fixed RGBA size. For h264-stream, chunks are variable.
				const inputByteSize =
					inputMode === "rawvideo"
						? getNativeVideoInputByteSize(options.width, options.height)
						: 0;

				const session: NativeVideoExportSession = {
					ffmpegProcess,
					currentProcess: null,
					outputPath,
					inputByteSize,
					inputMode,
					maxQueuedWriteBytes:
						inputMode === "h264-stream"
							? 32 * 1024 * 1024
							: getNativeVideoExportMaxQueuedWriteBytes(inputByteSize),
					stderrOutput: "",
					encoderName,
					processError: null,
					stdinError: null,
					terminating: false,
					writeSequence: Promise.resolve(),
					sender: event.sender,
					pendingWriteRequestIds: new Set<number>(),
					completionPromise: new Promise<void>((resolve, reject) => {
						ffmpegProcess.once("error", (error) => {
							const processError =
								error instanceof Error ? error : new Error(String(error));
							if (session.terminating) {
								resolve();
								return;
							}

							session.processError = processError;
							void recordAppProcessDiagnostic(
								"error",
								`[native-export] FFmpeg spawn failed encoder=${encoderName} input=${inputMode} ${processError.message}`,
							);
							reject(processError);
						});
						ffmpegProcess.stdin.once("error", (error) => {
							const stdinError =
								error instanceof Error ? error : new Error(String(error));
							if (
								session.terminating &&
								isIgnorableNativeVideoExportStreamError(stdinError)
							) {
								return;
							}

							session.stdinError = stdinError;
						});
						ffmpegProcess.once("close", (code, signal) => {
							if (session.terminating) {
								resolve();
								return;
							}

							if (code === 0) {
								resolve();
								return;
							}
							const stderrTail = session.stderrOutput
								.trim()
								.split(/\r?\n/)
								.slice(-4)
								.join(" | ")
								.slice(-700);
							void recordAppProcessDiagnostic(
								"error",
								`[native-export] FFmpeg exit encoder=${encoderName} input=${inputMode} code=${code} signal=${signal ?? "none"} ${stderrTail}`,
							);

							reject(
								new Error(
									getNativeVideoExportSessionError(
										session,
										`FFmpeg exited with code ${code ?? "unknown"}${signal ? ` (signal ${signal})` : ""}`,
									),
								),
							);
						});
					}),
				};
				void session.completionPromise.catch(() => undefined);

				ffmpegProcess.stderr.on("data", (chunk: Buffer) => {
					session.stderrOutput = (session.stderrOutput + chunk.toString()).slice(-8192);
				});

				registerNativeVideoExportSession(sessionId, session, reportExportCrash);

				console.log(
					`[native-export] Started ${isHardwareAcceleratedVideoEncoder(encoderName) ? "hardware" : "software"} session ${sessionId} with ${encoderName}`,
				);

				return {
					success: true,
					sessionId,
					encoderName,
				};
			} catch (error) {
				console.error(
					"[native-export] Failed to start native video export session:",
					error,
				);
				return {
					success: false,
					error: String(error),
				};
			}
		},
	);

	ipcMain.handle("probe-native-video-metadata", async (_, filePath: string) => {
		try {
			if (typeof filePath !== "string" || filePath.trim().length === 0) {
				throw new Error("Native metadata probe requires a file path");
			}

			const ffmpegPath = await getFfmpegBinaryPath();
			const resolvedFilePath = await resolveAllowedReadableFilePath(
				filePath,
				"Native metadata probe",
			);
			const metadata = await probeNativeVideoMetadata(ffmpegPath, resolvedFilePath);
			return {
				success: true,
				metadata,
			};
		} catch (error) {
			console.warn("[probe-native-video-metadata] Failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle("get-native-export-capabilities", async () => {
		try {
			return {
				success: true,
				capabilities: await getNativeExportCapabilities(),
			};
		} catch (error) {
			console.warn("[native-export-capabilities] Failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle("get-export-hardware-info", async () => {
		try {
			return {
				success: true,
				hardware: await getExportHardwareInfo(),
			};
		} catch (error) {
			console.warn("[export-hardware-info] Failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle(
		"native-static-layout-export",
		async (event, options: NativeStaticLayoutExportOptions) => {
			try {
				if (!options || typeof options.inputPath !== "string") {
					throw new Error("Native static layout export requires an input path");
				}
				const sanitizedOptions = await sanitizeNativeStaticLayoutExportOptions(options);

				const result = await exportNativeStaticLayoutVideo(
					await getFfmpegBinaryPath(),
					sanitizedOptions,
					(progress) => {
						if (event.sender.isDestroyed()) {
							return;
						}

						event.sender.send("native-static-layout-export-progress", progress);
					},
					(filePath) => observeShareExportSource(event.sender.id, filePath),
					(session) => {
						if (event.sender.isDestroyed() || !event.senderFrame)
							throw new Error("Export window closed during setup");
						session.ownerId = event.sender.id;
						return watchExportOwner(
							event.sender,
							session,
							() => void cancelNativeStaticLayoutSession(session),
							reportExportCrash,
						);
					},
				);
				registerOwnedExportPath(result.outputPath, event.sender);
				const primaryBackend = result.metrics.chunks[0]?.backend;
				return {
					success: true,
					tempPath: result.outputPath,
					encoderName:
						primaryBackend === "macos-metal-compositor" ||
						primaryBackend === "nvidia-cuda-compositor" ||
						primaryBackend === "windows-d3d11-compositor"
							? primaryBackend
							: result.metrics.chunkCount > 1
								? "chunked-h264-nvenc"
								: "static-layout-h264-nvenc",
					metrics: result.metrics,
				};
			} catch (error) {
				console.warn("[native-static-layout-export] Failed:", error);
				return {
					success: false,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
	);

	ipcMain.handle("native-static-layout-export-cancel", async (event, sessionId: string) => {
		const session = nativeStaticLayoutExportSessions.get(sessionId);
		if (!session || session.ownerId !== event.sender.id) {
			return { success: true };
		}

		await cancelNativeStaticLayoutSession(session);
		return { success: true };
	});

	ipcMain.on(
		"native-video-export-write-frames-async",
		(
			event,
			payload: {
				sessionId: string;
				requestId: number;
				frameDataList: Uint8Array[];
			},
		) => {
			const sessionId = payload?.sessionId;
			const requestId = payload?.requestId;
			const frameDataList = payload?.frameDataList;

			if (
				typeof sessionId !== "string" ||
				typeof requestId !== "number" ||
				!Array.isArray(frameDataList) ||
				frameDataList.length === 0
			) {
				return;
			}

			const session = nativeVideoExportSessions.get(sessionId);
			if (!session) {
				sendNativeVideoExportWriteFrameResult(event.sender, sessionId, requestId, {
					success: false,
					error: "Invalid native export session",
				});
				return;
			}

			session.sender = event.sender;
			session.pendingWriteRequestIds.add(requestId);

			if (session.terminating) {
				settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
					success: false,
					error: "Native video export session was cancelled",
				});
				return;
			}

			if (
				session.inputMode !== "h264-stream" &&
				frameDataList.some((frameData) => frameData.byteLength !== session.inputByteSize)
			) {
				settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
					success: false,
					error: "Native video export batch contained invalid frame sizes",
				});
				return;
			}

			void enqueueNativeVideoExportFrameWrites(session, frameDataList)
				.then(() => {
					settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
						success: true,
					});
				})
				.catch((error) => {
					session.stdinError = error instanceof Error ? error : new Error(String(error));
					settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
						success: false,
						error: getNativeVideoExportSessionError(
							session,
							session.stdinError.message,
						),
					});
				});
		},
	);

	ipcMain.on(
		"native-video-export-write-frame-async",
		(
			event,
			payload: {
				sessionId: string;
				requestId: number;
				frameData: Uint8Array;
			},
		) => {
			const sessionId = payload?.sessionId;
			const requestId = payload?.requestId;
			const frameData = payload?.frameData;

			if (typeof sessionId !== "string" || typeof requestId !== "number" || !frameData) {
				return;
			}

			const session = nativeVideoExportSessions.get(sessionId);
			if (!session) {
				sendNativeVideoExportWriteFrameResult(event.sender, sessionId, requestId, {
					success: false,
					error: "Invalid native export session",
				});
				return;
			}

			session.sender = event.sender;
			session.pendingWriteRequestIds.add(requestId);

			if (session.terminating) {
				settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
					success: false,
					error: "Native video export session was cancelled",
				});
				return;
			}

			if (
				session.inputMode !== "h264-stream" &&
				frameData.byteLength !== session.inputByteSize
			) {
				settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
					success: false,
					error: `Native video export expected ${session.inputByteSize} bytes per frame but received ${frameData.byteLength}`,
				});
				return;
			}

			void enqueueNativeVideoExportFrameWrite(session, frameData)
				.then(() => {
					settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
						success: true,
					});
				})
				.catch((error) => {
					session.stdinError = error instanceof Error ? error : new Error(String(error));
					settleNativeVideoExportWriteFrameRequest(sessionId, session, requestId, {
						success: false,
						error: getNativeVideoExportSessionError(
							session,
							session.stdinError.message,
						),
					});
				});
		},
	);

	ipcMain.handle(
		"native-video-export-finish",
		async (_, sessionId: string, options?: NativeVideoExportFinishOptions) => {
			const session = nativeVideoExportSessions.get(sessionId);
			if (!session) {
				return { success: false, error: "Invalid native export session" };
			}

			try {
				await session.writeSequence;
				if (
					!session.ffmpegProcess.stdin.destroyed &&
					!session.ffmpegProcess.stdin.writableEnded
				) {
					session.ffmpegProcess.stdin.end();
				}
				await session.completionPromise;
				if (session.terminating)
					throw new Error("Native video export session was cancelled");

				const finalization = muxNativeVideoExportAudio(
					session.outputPath,
					options ?? {},
					undefined,
					session,
				);
				session.finalization = finalization;
				const finalized = await finalization;
				if (session.terminating) {
					throw new Error("Native video export session was cancelled");
				}
				releaseNativeVideoExportSession(sessionId);
				// Register the finalized path so only app-produced paths can flow back
				// through finalize-exported-video / discard-exported-temp.
				registerOwnedExportPath(finalized.outputPath);
				if (finalized.outputPath !== session.outputPath) {
					// muxNativeVideoExportAudio removes the intermediate on success, but
					// clear our registry entry defensively in case a future refactor
					// changes that contract.
					releaseOwnedExportPath(session.outputPath);
				}

				// Return a temp path instead of reading the file back into memory so we
				// never hit V8's per-ArrayBuffer limit on >2 GiB exports. The renderer
				// uses finalize-exported-video to move the file to its final path.
				return {
					success: true,
					tempPath: finalized.outputPath,
					encoderName: session.encoderName,
					metrics: finalized.metrics,
				};
			} catch (error) {
				flushNativeVideoExportPendingWriteRequests(sessionId, session, String(error));
				if (!session.terminating) {
					await removeTemporaryExportFile(session.outputPath);
					if (!session.terminating) releaseNativeVideoExportSession(sessionId);
				}
				return {
					success: false,
					error: String(error),
				};
			}
		},
	);

	ipcMain.handle(
		"mux-exported-video-audio-from-path",
		async (_, videoPath: string, options?: NativeVideoExportFinishOptions) => {
			if (typeof videoPath !== "string" || !isOwnedExportPath(videoPath)) {
				return {
					success: false,
					error: "Video path is not an app-managed export temp",
				};
			}
			try {
				const finalized = await muxNativeVideoExportAudio(videoPath, options ?? {});
				if (finalized.outputPath !== videoPath) {
					registerOwnedExportPath(finalized.outputPath);
					// muxNativeVideoExportAudio removes the intermediate on success, so
					// the input is no longer owned by the registry after the call
					// returns.
					releaseOwnedExportPath(videoPath);
				}
				return {
					success: true,
					tempPath: finalized.outputPath,
					metrics: finalized.metrics,
				};
			} catch (error) {
				// Only clean up the input path if it is still an owned temp (i.e.
				// muxNativeVideoExportAudio failed before consuming it).
				if (isOwnedExportPath(videoPath)) {
					await removeTemporaryExportFile(videoPath);
					releaseOwnedExportPath(videoPath);
				}
				return { success: false, error: String(error) };
			}
		},
	);

	ipcMain.handle(
		"mux-exported-video-audio",
		async (_, videoData: ArrayBuffer, options?: NativeVideoExportFinishOptions) => {
			try {
				const sizeError = getInMemoryExportTooLargeMessage(videoData.byteLength);
				if (sizeError) {
					return {
						success: false,
						error: sizeError,
					};
				}

				const result = await muxExportedVideoAudioBuffer(videoData, options ?? {});
				// Register the muxed output so finalize-exported-video / discard-
				// exported-temp accept it. Returning a temp path (instead of the
				// muxed bytes) keeps us off Node's >2 GiB fs.readFile cap and
				// avoids a redundant copy through the renderer.
				registerOwnedExportPath(result.outputPath);
				return {
					success: true,
					tempPath: result.outputPath,
					metrics: result.metrics,
				};
			} catch (error) {
				return {
					success: false,
					error: String(error),
				};
			}
		},
	);

	ipcMain.handle("export-stream-open", async (event, options?: { extension?: string }) => {
		try {
			const result = await openExportStream(options);
			observeShareExportSource(event.sender.id, result.tempPath);
			return { success: true, streamId: result.streamId, tempPath: result.tempPath };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});

	ipcMain.handle(
		"export-stream-write",
		async (_event, streamId: string, position: number, chunk: Uint8Array) => {
			try {
				await writeToExportStream(streamId, position, chunk);
				return { success: true };
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);

	ipcMain.handle(
		"export-stream-close",
		async (_event, streamId: string, options?: { abort?: boolean }) => {
			try {
				const result = await closeExportStream(streamId, options);
				return {
					success: true,
					tempPath: result.tempPath,
					bytesWritten: result.bytesWritten,
				};
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);

	ipcMain.handle("native-video-export-cancel", async (_, sessionId: string) => {
		const session = nativeVideoExportSessions.get(sessionId);
		if (!session) {
			return { success: true };
		}

		flushNativeVideoExportPendingWriteRequests(
			sessionId,
			session,
			"Native video export session was cancelled",
		);

		await cancelNativeVideoExportSession(sessionId, session);
		return { success: true };
	});

	ipcMain.handle(
		"save-exported-video",
		async (
			event,
			videoData: ArrayBuffer,
			fileName: string,
			captionSidecar?: CaptionSidecarPayload,
		) => {
			const operation = startMainDiagnosticOperation(
				"export.save-file",
				"editor",
				event.sender.id,
			);
			try {
				operation.step("prepare-output");
				const sidecarPayload = parseCaptionSidecarPayload(captionSidecar);
				const sizeError = getInMemoryExportTooLargeMessage(videoData.byteLength);
				if (sizeError) {
					operation.finish("blocked");
					return {
						success: false,
						message: sizeError,
						error: sizeError,
					};
				}

				// Determine file type from extension
				const isGif = fileName.toLowerCase().endsWith(".gif");
				const filters = isGif
					? [{ name: nativeT("gifImage"), extensions: ["gif"] }]
					: [{ name: nativeT("mp4Video"), extensions: ["mp4"] }];
				const parentWindow = BrowserWindow.fromWebContents(event.sender);
				const saveDialogOptions: SaveDialogOptions = {
					title: isGif ? nativeT("saveGif") : nativeT("saveVideo"),
					defaultPath: await getExportSaveDialogDefaultPath(
						fileName,
						getCaptionSidecarExtensions(sidecarPayload),
					),
					filters,
					properties: ["createDirectory", "showOverwriteConfirmation"],
				};

				operation.step("await-save-dialog");
				const result = parentWindow
					? await dialog.showSaveDialog(parentWindow, saveDialogOptions)
					: await dialog.showSaveDialog(saveDialogOptions);

				if (result.canceled || !result.filePath) {
					operation.finish("cancelled");
					return {
						success: false,
						canceled: true,
						message: "Export canceled",
					};
				}

				operation.step("write-output-file");
				// The allocator creates a file before the write callback runs.
				await checkExportDestination(result.filePath);
				const destinationPath = await saveExportToAvailablePath(
					getSelectedExportPath(
						result.filePath,
						saveDialogOptions.defaultPath!,
						fileName,
					),
					async (destination, reservation) => {
						await checkExportDestination(destination);
						await reservation.writeFile(Buffer.from(videoData));
						const written = await reservation.stat({ bigint: true });
						const current = await fs.lstat(destination, { bigint: true });
						if (written.dev !== current.dev || written.ino !== current.ino)
							throw new Error("Export destination changed");
					},
					getCaptionSidecarExtensions(sidecarPayload),
				);
				if (sidecarPayload) operation.step("write-caption-sidecars");
				const captionSidecarResult = await writeCaptionSidecarsBestEffort(
					destinationPath,
					sidecarPayload,
				);
				approveSavedExportPath(destinationPath);
				operation.finish("succeeded");

				return {
					success: true,
					path: destinationPath,
					message: withCaptionSidecarMessage(
						"Video exported successfully",
						captionSidecarResult,
					),
					captionSidecarFailed: Boolean(captionSidecarResult.error),
				};
			} catch (error) {
				operation.finish("failed");
				console.error("Failed to save exported video:", error);
				return {
					success: false,
					message: "Failed to save exported video",
					error: String(error),
				};
			}
		},
	);

	ipcMain.handle(
		"write-exported-video-to-path",
		async (
			_event,
			videoData: ArrayBuffer,
			outputPath: string,
			captionSidecar?: CaptionSidecarPayload,
		) => {
			try {
				const sidecarPayload = parseCaptionSidecarPayload(captionSidecar);
				const sizeError = getInMemoryExportTooLargeMessage(videoData.byteLength);
				if (sizeError) {
					return {
						success: false,
						message: sizeError,
						canceled: false,
						error: sizeError,
					};
				}

				const resolvedPath = path.resolve(outputPath);
				await writeDirectExport(resolvedPath, videoData);
				const captionSidecarResult = await writeCaptionSidecarsBestEffort(
					resolvedPath,
					sidecarPayload,
				);
				approveUserPath(resolvedPath);

				return {
					success: true,
					path: resolvedPath,
					message: withCaptionSidecarMessage(
						"Video exported successfully",
						captionSidecarResult,
					),
					captionSidecarFailed: Boolean(captionSidecarResult.error),
					canceled: false,
				};
			} catch (error) {
				console.error("Failed to write exported video to path:", error);
				return {
					success: false,
					message: "Failed to write exported video",
					canceled: false,
					error: String(error),
				};
			}
		},
	);

	ipcMain.handle(
		"finalize-exported-video",
		async (
			event,
			payload: {
				tempPath: string;
				fileName: string;
				outputPath?: string | null;
				besidePath?: string | null;
				captionSidecar?: CaptionSidecarPayload;
			},
		) => {
			const operation = startMainDiagnosticOperation(
				"export.save-file",
				"editor",
				event.sender.id,
			);
			const tempPath = payload?.tempPath;
			const fileName = payload?.fileName;
			if (typeof tempPath !== "string" || typeof fileName !== "string") {
				operation.finish("blocked");
				return { success: false, error: "Invalid finalize-exported-video payload" };
			}

			const finishSave = isTempPathSafe(tempPath) ? reserveExportForSave(tempPath) : null;
			if (!finishSave) {
				operation.finish("blocked");
				return {
					success: false,
					error: "Temp path is not an app-managed export temp",
				};
			}

			let destinationKind: ExportDestinationKind | undefined;
			try {
				operation.step("check-temp-output");
				try {
					await fs.access(tempPath);
				} catch {
					operation.finish("failed");
					return {
						success: false,
						error: `Exported video temp file is missing: ${tempPath}`,
					};
				}

				operation.step("prepare-output");
				const sidecarPayload = parseCaptionSidecarPayload(payload.captionSidecar);
				if (payload.outputPath) {
					const resolvedPath = path.resolve(payload.outputPath);
					destinationKind = exportDestinationKind(resolvedPath);
					operation.step("write-output-file");
					if (/\.(wav|m4a)$/i.test(resolvedPath)) {
						await checkExportDestination(resolvedPath);
						await saveAgentAudio(tempPath, resolvedPath, finishSave);
						await removeTemporaryExportFile(tempPath);
					} else {
						await moveExportedTempFile(tempPath, resolvedPath);
					}
					releaseOwnedExportPath(tempPath);
					if (sidecarPayload) operation.step("write-caption-sidecars");
					const captionSidecarResult = await writeCaptionSidecarsBestEffort(
						resolvedPath,
						sidecarPayload,
					);
					approveUserPath(resolvedPath);
					operation.finish("succeeded");
					return {
						success: true,
						path: resolvedPath,
						canceled: false,
						message: withCaptionSidecarMessage(
							"Video exported successfully",
							captionSidecarResult,
						),
						captionSidecarFailed: Boolean(captionSidecarResult.error),
					};
				}

				// Multi-ratio exports save later files beside one this app already wrote,
				// without asking again. Never overwrite: number the name like the dialog path.
				const besidePath =
					typeof payload.besidePath === "string"
						? path.resolve(payload.besidePath)
						: null;
				if (besidePath && savedExportPaths.has(besidePath)) {
					const name = path.basename(fileName);
					if (!name || name === "." || name === "..") {
						operation.finish("blocked");
						return { success: false, error: "Invalid batch export file name" };
					}
					const requestedPath = path.join(path.dirname(besidePath), name);
					destinationKind = exportDestinationKind(requestedPath);
					operation.step("write-output-file");
					const destinationPath = await saveStreamedExport(
						tempPath,
						requestedPath,
						getCaptionSidecarExtensions(sidecarPayload),
					);
					releaseOwnedExportPath(tempPath);
					if (sidecarPayload) operation.step("write-caption-sidecars");
					const captionSidecarResult = await writeCaptionSidecarsBestEffort(
						destinationPath,
						sidecarPayload,
					);
					approveSavedExportPath(destinationPath);
					operation.finish("succeeded");
					return {
						success: true,
						path: destinationPath,
						canceled: false,
						message: withCaptionSidecarMessage(
							"Video exported successfully",
							captionSidecarResult,
						),
						captionSidecarFailed: Boolean(captionSidecarResult.error),
					};
				}

				const isGif = fileName.toLowerCase().endsWith(".gif");
				const filters = isGif
					? [{ name: nativeT("gifImage"), extensions: ["gif"] }]
					: [{ name: nativeT("mp4Video"), extensions: ["mp4"] }];
				const parentWindow = BrowserWindow.fromWebContents(event.sender);
				const saveDialogOptions: SaveDialogOptions = {
					title: isGif ? nativeT("saveGif") : nativeT("saveVideo"),
					defaultPath: await getExportSaveDialogDefaultPath(
						fileName,
						getCaptionSidecarExtensions(sidecarPayload),
					),
					filters,
					properties: ["createDirectory", "showOverwriteConfirmation"],
				};

				operation.step("await-save-dialog");
				const result = parentWindow
					? await dialog.showSaveDialog(parentWindow, saveDialogOptions)
					: await dialog.showSaveDialog(saveDialogOptions);

				if (result.canceled || !result.filePath) {
					operation.finish("cancelled");
					// Leave the temp file in place so the renderer can offer "Save Again"
					// without re-rendering. The renderer owns cleanup on discard.
					return {
						success: false,
						canceled: true,
						message: "Export canceled",
					};
				}

				const selectedPath = getSelectedExportPath(
					result.filePath,
					saveDialogOptions.defaultPath!,
					fileName,
				);
				destinationKind = exportDestinationKind(selectedPath);
				operation.step("write-output-file");
				// The allocator creates a file before the write callback runs.
				await checkExportDestination(result.filePath);
				const destinationPath = await saveStreamedExport(
					tempPath,
					selectedPath,
					getCaptionSidecarExtensions(sidecarPayload),
				);
				releaseOwnedExportPath(tempPath);
				if (sidecarPayload) operation.step("write-caption-sidecars");
				const captionSidecarResult = await writeCaptionSidecarsBestEffort(
					destinationPath,
					sidecarPayload,
				);
				approveSavedExportPath(destinationPath);
				operation.finish("succeeded");

				return {
					success: true,
					path: destinationPath,
					canceled: false,
					message: withCaptionSidecarMessage(
						"Video exported successfully",
						captionSidecarResult,
					),
					captionSidecarFailed: Boolean(captionSidecarResult.error),
				};
			} catch (error) {
				operation.finish("failed");
				if (destinationKind)
					recordExportOutputFailure(operation.id, destinationKind, error);
				console.error("Failed to finalize exported video:", error);
				return {
					success: false,
					canceled: false,
					message: "Failed to save exported video",
					error: String(error),
				};
			} finally {
				finishSave();
			}
		},
	);

	ipcMain.handle("discard-exported-temp", async (_event, tempPath: string) => {
		if (typeof tempPath !== "string" || tempPath.length === 0) {
			return { success: false, error: "Invalid temp path" };
		}
		if (!isTempPathSafe(tempPath) || !isOwnedExportPath(tempPath)) {
			return {
				success: false,
				error: "Temp path is not an app-managed export temp",
			};
		}
		try {
			await removeTemporaryExportFile(tempPath);
			releaseOwnedExportPath(tempPath);
			return { success: true };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
}
