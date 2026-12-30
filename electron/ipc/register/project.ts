import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import {
	checkpointScopePath,
	finishNamedRename,
	projectCheckpointFolder,
} from "../../agentCheckpointScope";
import { checkpointSnapshots, withStableCheckpoints } from "../../agentCheckpoints";
import { RECORDINGS_DIR } from "../../appPaths";
import { buildMediaUrl, getMediaServerBaseUrl, inspectMediaPreview } from "../../mediaServer";
import { nativeT } from "../../nativeI18n";
import { recordingEditorLoading } from "../../recordingEditorLoading";
import { isTrustedRenderer } from "../../trustedRenderer";
import {
	COMPANION_AUDIO_LAYOUTS,
	LEGACY_PROJECT_FILE_EXTENSIONS,
	PROJECT_FILE_EXTENSION,
} from "../constants";
import {
	createProjectFileExclusively,
	getProjectBackupPaths,
	writeProjectFileAtomically,
} from "../project/atomicSave";
import { canonicalMediaSources } from "../project/canonicalMediaSources";
import { createUntitledProject } from "../project/createUntitledProject";
import { duplicateLibraryProject } from "../project/duplicateLibraryProject";
import {
	prepareLibraryDeletion,
	protectedLibrarySources,
	recordingUsesSources,
	removableLibrarySources,
} from "../project/libraryDeletion";
import {
	cacheProjectThumbnail,
	forgetPendingProjectCopy,
	getProjectsDir,
	getProjectsDirPath,
	getProjectThumbnailPath,
	getProjectThumbnailPaths,
	isLoadableProjectData,
	isPathInsideDirectory,
	isTrustedProjectPath,
	listProjectLibraryEntries,
	loadProjectFromPath,
	persistRecordingsDirectorySetting,
	readProjectPreview,
	rememberApprovedLocalReadPath,
	rememberProjectCopy,
	rememberRecentProject,
	replaceApprovedSessionLocalReadPaths,
	requireLibraryProject,
	resolveApprovedLocalMediaPath,
	saveProjectThumbnail,
	updateRecentProjectPaths,
} from "../project/manager";
import { withProjectAccess, withStableProjectNames } from "../project/projectAccess";
import { persistRecentMetadata } from "../project/recentMetadata";
import { relinkProjectRecording } from "../project/relinkRecording";
import { renameLibraryProject } from "../project/renameLibraryProject";
import { persistRecordingSessionManifest, resolveRecordingSession } from "../project/session";
import { removeThumbnail } from "../project/thumbnailOwnership";
import { trashLibraryProjects } from "../project/trashProjects";
import { discardRecordingFiles, stripFileExtension } from "../recording/discardFiles";
import { findDuplicateRecordingSources } from "../recording/duplicateSources";
import { discardRecordingImport, importRecording } from "../recording/importRecording";
import {
	listRecordings,
	resolveRecordingTake,
	setRecordingsRemoved,
	trashRecordingSources,
} from "../recording/library";
import { getRecordingThumbnail } from "../recording/thumbnail";
import {
	anotherEditorRetainedProject,
	canSaveRetainedProject,
	currentProjectContextVersion,
	currentProjectPath,
	currentRecordingSession,
	currentVideoPath,
	ffmpegScreenRecordingActive,
	nativeScreenRecordingActive,
	setCurrentProjectPath,
	setCurrentRecordingSession,
	setCurrentVideoPath,
	setWindowsPendingVideoPath,
	windowsNativeCaptureActive,
	windowsPendingVideoPath,
} from "../state";
import type { RecordingSessionData } from "../types";
import {
	approveUserPath,
	getDirectoryForDialog,
	getRecordingsDir,
	getRecordingsDirPath,
	isAutoRecordingPath,
	normalizePath,
	normalizeVideoSourcePath,
	parseJsonWithByteOrderMark,
} from "../utils";

async function retireDeletionMarker(marker: string, delay = 1000): Promise<void> {
	try {
		await fs.rm(marker, { force: true });
	} catch (error) {
		if (delay === 1000) console.warn("Retrying source deletion marker cleanup", error);
		setTimeout(
			() => void retireDeletionMarker(marker, Math.min(60000, delay * 2)),
			delay,
		).unref();
	}
}

// Reserve source deletion before scanning writers. MCP publishes its staging
// file before checking this marker and revalidating media. At least one side
// sees the other, or the reference scan observes the completed project.
async function withSourceDeletion<T>(task: () => Promise<T>) {
	return withStableProjectNames(() =>
		withStableCheckpoints(async () => {
			const root = await getProjectsDir();
			const marker = path.join(root, `.recordly-trash-${process.pid}-${randomUUID()}.tmp`);
			await fs.writeFile(marker, "", { flag: "wx", mode: 0o600 });
			try {
				for (const name of await fs.readdir(root)) {
					const match = /^\.recordly-write-([1-9]\d{0,9})-[a-f0-9-]{36}\.tmp$/.exec(name);
					if (!match) continue;
					try {
						process.kill(Number(match[1]), 0); // Existence probe only. Ignore crashed writers.
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
					}
					throw new Error("A project is being saved. Source files were kept.");
				}

				return await task();
			} finally {
				await retireDeletionMarker(marker);
			}
		}),
	);
}

// A project and its backups can reference other library files, including added music.
// A retake only owns the capture and its generated audio and webcam tracks.
function takeMediaPaths(take: string) {
	const base = stripFileExtension(take);
	return new Set([
		take,
		...COMPANION_AUDIO_LAYOUTS.flatMap(({ micSuffix, systemSuffix }) => [
			base + micSuffix,
			base + systemSuffix,
		]),
		...["-webcam", ".webcam"].flatMap((suffix) =>
			[".mp4", ".webm", ".mov", ".mkv", ".m4v"].map((ext) => base + suffix + ext),
		),
	]);
}

function libraryDeletionDependencies(protectedSources: unknown = [], discarding = () => false) {
	if (
		!Array.isArray(protectedSources) ||
		protectedSources.length > 10000 ||
		protectedSources.some((value) => typeof value !== "string" || value.length > 65536)
	)
		throw new Error("Invalid protected source references");
	const additionalSources = (protectedSources as string[])
		.map((value) => normalizeVideoSourcePath(value))
		.filter((value): value is string =>
			Boolean(value && !/^(https?:|blob:|data:)/i.test(value)),
		);

	return {
		list: listProjectLibraryEntries,
		backupPaths: getProjectBackupPaths,
		recordings: () => listRecordings(true),
		activeSources: () =>
			[
				...(discarding()
					? []
					: [
							currentVideoPath,
							currentRecordingSession?.videoPath,
							currentRecordingSession?.webcamPath,
						]),
				...additionalSources,
			]
				.map((file) => normalizeVideoSourcePath(file))
				.filter((file): file is string => Boolean(file)),
		checkpointSources: async (owners: ReadonlyMap<string, string>) => {
			const sources = new Set<string>();
			const dir = path.join(app.getPath("userData"), "mcp");
			for await (const { snapshot, projectPath } of checkpointSnapshots(dir, owners)) {
				const media = await canonicalMediaSources(snapshot, {
					preserveMissing: true,
					projectPath,
				});
				if (!media.sourcePathsComplete)
					throw Error("Checkpoint references could not be checked");
				for (const source of media.sourcePaths) sources.add(source);
			}
			return sources;
		},
		readSources: async (
			file: string,
			kind: "primary" | "recovery",
			projectPath: string,
			includeCheckpoints = false,
		) => {
			try {
				// Listed primaries may be leaf symlinks; recovery generations remain strict.
				const stat = kind === "primary" ? await fs.stat(file) : await fs.lstat(file);
				if (!stat.isFile()) throw new Error("Project reference is not a regular file");
				const project = parseJsonWithByteOrderMark(await fs.readFile(file, "utf-8"));
				if (!isLoadableProjectData(project))
					throw new Error("Project reference could not be read");
				const result = await canonicalMediaSources(project, {
					preserveMissing: true,
					projectPath,
				});
				const id = includeCheckpoints && getProjectId(project);
				if (!id) return result;
				const dir = path.join(app.getPath("userData"), "mcp");
				return {
					...result,
					checkpointFolder: await projectCheckpointFolder(dir, projectPath, id),
				};
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
				throw error;
			}
		},
	};
}

function normalizeRecordingTimeOffsetMs(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
}

function normalizeCaptureSourceKind(value: unknown): RecordingSessionData["captureSourceKind"] {
	return value === "screen" || value === "window" ? value : undefined;
}

function normalizeBoolean(value: unknown, fallback = false): boolean {
	return typeof value === "boolean" ? value : fallback;
}

/**
 * Produces a filesystem-safe project base name without the project extension.
 */
function normalizeProjectSaveName(projectName?: string | null) {
	if (typeof projectName !== "string") {
		return null;
	}

	const trimmedName = projectName.trim();
	if (!trimmedName) {
		return null;
	}

	const withoutExtension = trimmedName.replace(
		new RegExp(`\\.${PROJECT_FILE_EXTENSION}$`, "i"),
		"",
	);
	const withoutInvalidFilesystemChars = withoutExtension.replace(/[<>:"/\\|?*]/g, "");
	const withoutControlChars = Array.from(withoutInvalidFilesystemChars)
		.filter((character) => character.charCodeAt(0) > 31)
		.join("");
	const sanitizedName = withoutControlChars
		.replace(/\s+/g, " ")
		.replace(/[. ]+$/g, "")
		.trim();

	return sanitizedName || null;
}

type NamedProjectSaveMode = "rename" | "copy";

function normalizeNamedProjectSaveMode(value: unknown): NamedProjectSaveMode {
	return value === "copy" ? "copy" : "rename";
}

/**
 * Extracts the persisted source video path from a saved project payload.
 */
function getProjectVideoPath(projectData: unknown) {
	if (!projectData || typeof projectData !== "object") {
		return null;
	}

	const candidate = projectData as { videoPath?: unknown };
	return typeof candidate.videoPath === "string" ? candidate.videoPath : null;
}

function getProjectId(projectData: unknown) {
	if (!projectData || typeof projectData !== "object") {
		return null;
	}

	const candidate = projectData as { projectId?: unknown };
	return typeof candidate.projectId === "string" && candidate.projectId.trim().length > 0
		? candidate.projectId
		: null;
}

function withProjectId(projectData: unknown, projectId: string) {
	if (!projectData || typeof projectData !== "object" || Array.isArray(projectData)) {
		return projectData;
	}

	return {
		...projectData,
		projectId,
	};
}

function ensureProjectDataHasProjectId(projectData: unknown) {
	const existingProjectId = getProjectId(projectData);
	if (existingProjectId) {
		return {
			projectId: existingProjectId,
			projectData,
		};
	}

	const projectId = randomUUID();
	return {
		projectId,
		projectData: withProjectId(projectData, projectId),
	};
}

async function resolveComparablePath(filePath: string) {
	return fs.realpath(filePath).catch(() => path.resolve(filePath));
}

// Once the project is durable, a cache failure must not trigger another save.
async function updateSavedProjectLibrary(projectPath: string, thumbnailDataUrl?: string | null) {
	const warning = await persistRecentMetadata(() => rememberRecentProject(projectPath));
	try {
		await saveProjectThumbnail(projectPath, thumbnailDataUrl);
	} catch (error) {
		console.warn("Could not save project thumbnail", error);
	}
	return warning;
}

/**
 * Prevents a named save from silently overwriting a different project file.
 */
async function ensureNamedProjectSaveDoesNotOverwriteDifferentProject(
	targetProjectPath: string,
	projectData: unknown,
	activeProjectPath?: string | null,
) {
	try {
		await fs.stat(targetProjectPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
			return { success: true };
		}
		throw error;
	}

	const targetResolvedPath = await resolveComparablePath(targetProjectPath);
	if (activeProjectPath) {
		const activeResolvedPath = await resolveComparablePath(activeProjectPath);
		if (activeResolvedPath === targetResolvedPath) {
			return { success: true };
		}
	}

	const incomingProjectId = getProjectId(projectData);
	const incomingVideoPath = getProjectVideoPath(projectData);

	try {
		const existingProjectRaw = await fs.readFile(targetProjectPath, "utf-8");
		const existingProjectData = parseJsonWithByteOrderMark(existingProjectRaw);
		const existingProjectId = getProjectId(existingProjectData);
		const existingVideoPath = getProjectVideoPath(existingProjectData);

		if (existingProjectId && incomingProjectId) {
			if (existingProjectId === incomingProjectId) {
				return { success: true };
			}

			return {
				success: false,
				message: "A different project already uses this name",
			};
		}

		if (existingVideoPath && incomingVideoPath && existingVideoPath !== incomingVideoPath) {
			return {
				success: false,
				message: "A different project already uses this name",
			};
		}

		if (!existingProjectId && !incomingProjectId && existingVideoPath && incomingVideoPath) {
			return {
				success: false,
				message: "Unable to verify project identity for the chosen name",
			};
		}

		return {
			success: false,
			message: "Unable to verify project identity for the chosen name",
		};
	} catch (error) {
		console.error("Failed to verify existing named project before overwrite:", error);
		return {
			success: false,
			message: "Unable to verify project identity for the chosen name",
		};
	}
}

export function registerProjectHandlers(onEditorOpen?: (sender: Electron.WebContents) => void) {
	const relinkingProjects = new Set<string>();
	// Project handlers expose private recordings, files and media capabilities.
	// Apply the document boundary to every entry point, including read-only IPC.
	const handle = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => {
		ipcMain.handle(channel, (event, ...args) => {
			if (!isTrustedRenderer(event)) return { success: false };
			return listener(event, ...args);
		});
	};
	handle("duplicate-library-project", async (_, source: string) => {
		try {
			const target = await duplicateLibraryProject(await requireLibraryProject(source));
			const warning = await rememberProjectCopy(target);
			return { success: true, path: target, warning };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle("rename-library-project", async (_, source: string, name: string) => {
		try {
			const entries = await listProjectLibraryEntries();
			const target = await renameLibraryProject(
				source,
				name,
				entries.entries.map((entry) => entry.path),
				async (value) => [
					await getProjectBackupPaths(value),
					{ paths: [await checkpointScopePath(value)], kind: "checkpoint" },
				],
				getProjectThumbnailPaths,
			);
			if (currentProjectPath && normalizePath(currentProjectPath) === normalizePath(source))
				setCurrentProjectPath(target);
			const warning = await rememberProjectCopy(target);
			return { success: true, path: target, warning };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	const imports = new Map<number, AbortController>();
	const pendingImports = new Map<number, Set<string>>();
	const watchedImportSenders = new WeakSet<Electron.WebContents>();
	const abandonImports = (owner: number) => {
		imports.get(owner)?.abort();
		const outputs = pendingImports.get(owner);
		pendingImports.delete(owner);
		void Promise.allSettled([...(outputs ?? [])].map(discardRecordingImport)).then(
			(results) => {
				for (const result of results)
					if (result.status === "rejected")
						console.warn("Could not discard abandoned import", result.reason);
			},
		);
	};
	handle("finish-recording-import", async (event, keepPath: string, commit = false) => {
		if (imports.has(event.sender.id))
			return { success: false, error: "Import is still running" };
		const outputs = pendingImports.get(event.sender.id);
		// Commit only after the renderer confirms that its project is still active.
		if (commit) outputs?.delete(keepPath);
		try {
			for (const output of outputs ?? []) {
				if (output === keepPath) continue;
				await discardRecordingImport(output);
				outputs?.delete(output);
			}
			if (!outputs?.size) pendingImports.delete(event.sender.id);
			return { success: true };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle("cancel-recording-import", (event) => {
		imports.get(event.sender.id)?.abort();
		return { success: true };
	});
	handle("get-recording-thumbnail", async (_, file: string) => {
		try {
			return { success: true, value: await getRecordingThumbnail(file) };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle(
		"cache-project-thumbnail",
		async (_, projectPath: string, revision: string, dataUrl: string) => {
			try {
				return {
					success: true,
					value: await cacheProjectThumbnail(projectPath, revision, dataUrl),
				};
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);
	handle("get-project-preview", async (_, projectPath: string) => {
		try {
			return { success: true, value: await readProjectPreview(projectPath) };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle("find-duplicate-recording-sources", async () => {
		try {
			if (
				nativeScreenRecordingActive ||
				windowsNativeCaptureActive ||
				ffmpegScreenRecordingActive
			)
				throw new Error("Stop recording before scanning source files");
			return { success: true, value: await findDuplicateRecordingSources() };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	// The HUD opens the editor before webcam, microphone and mux writes finish.
	// Match the filename here only as a conservative delay across directory aliases.
	// Full canonical paths still determine ownership for every deletion.
	// If the HUD dies it can no longer confirm that its background work finished.
	// Keep only a null marker until restart, never the interrupted WebContents.
	const pendingTakes = new Map<
		string,
		{
			owner: Electron.WebContents;
			ready: Promise<boolean>;
			finish: (completed: boolean) => void;
		} | null
	>();
	ipcMain.on("recording-sidecars-pending", (event, file: string, pending: boolean) => {
		if (!isTrustedRenderer(event) || typeof file !== "string" || typeof pending !== "boolean")
			return;
		const key = path.basename(file);
		const existing = pendingTakes.get(key);
		if (existing === null) return;
		if (existing) {
			if (!pending && existing.owner === event.sender) existing.finish(true);
			return;
		}
		if (!pending) return;
		let complete!: (completed: boolean) => void;
		const ready = new Promise<boolean>((resolve) => {
			complete = resolve;
		});
		const interrupted = () => finish(false);
		const finish = (completed: boolean) => {
			event.sender.off("destroyed", interrupted);
			event.sender.off("render-process-gone", interrupted);
			event.sender.off("did-navigate", interrupted);
			if (completed) pendingTakes.delete(key);
			else pendingTakes.set(key, null);
			complete(completed);
		};
		event.sender.once("destroyed", interrupted);
		event.sender.once("render-process-gone", interrupted);
		event.sender.once("did-navigate", interrupted);
		pendingTakes.set(key, { owner: event.sender, ready, finish });
	});
	handle("resolve-recording-take", async (_, file: string) => {
		if (typeof file !== "string") return null;
		const pending = pendingTakes.get(path.basename(file));
		if (pending === null || (pending && !(await pending.ready))) return null;
		return resolveRecordingTake(file);
	});
	handle("list-recordings", async (_, includeSources?: boolean) => {
		try {
			return { success: true, value: await listRecordings(includeSources === true) };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle("set-recordings-removed", async (_, paths: string[], removed: boolean) => {
		try {
			if (removed === true) {
				if (
					!Array.isArray(paths) ||
					!paths.length ||
					paths.some((file) => typeof file !== "string")
				)
					throw Error("Invalid recording selection");
				await withSourceDeletion(async () => {
					const references = await protectedLibrarySources(libraryDeletionDependencies());
					await setRecordingsRemoved(paths, true, (file) =>
						recordingUsesSources(file, references),
					);
				});
			} else {
				// Undo restores files and must remain available even if a project is unreadable.
				await setRecordingsRemoved(paths, removed);
			}
			return { success: true, value: null };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle("trash-recording-sources", async (_, paths: unknown, protectedSources?: string[]) => {
		try {
			if (
				nativeScreenRecordingActive ||
				windowsNativeCaptureActive ||
				ffmpegScreenRecordingActive
			)
				throw new Error("Stop recording before deleting source files");
			if (
				!Array.isArray(paths) ||
				!paths.length ||
				paths.some((file) => typeof file !== "string")
			)
				throw new Error("Invalid source file selection");
			return await withSourceDeletion(async () => {
				const protectedReferences = await protectedLibrarySources(
					libraryDeletionDependencies(protectedSources),
				);
				const preserved = (paths as string[]).filter((file) =>
					recordingUsesSources(file, protectedReferences),
				);
				const removable = (paths as string[]).filter((file) => !preserved.includes(file));
				const result = removable.length
					? await trashRecordingSources(removable)
					: { deleted: [], errors: [] as string[] };
				if (preserved.length)
					result.errors.push(
						`Kept ${preserved.length} source files used by saved projects or the current editor.`,
					);
				return { success: true, value: result };
			});
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle(
		"import-recording",
		async (
			event,
			currentPath: string,
			recordingPath: string,
			webcam?: import("../../../src/types/recordingLibrary").RecordingWebcamSource,
		) => {
			const owner = event.sender.id;
			if (!watchedImportSenders.has(event.sender)) {
				watchedImportSenders.add(event.sender);
				event.sender.once("destroyed", () => abandonImports(owner));
				event.sender.on("render-process-gone", () => abandonImports(owner));
				event.sender.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
					if (isMainFrame && !isInPlace) abandonImports(owner);
				});
			}
			if (imports.has(owner))
				return { success: false, error: "An import is already running" };
			const controller = new AbortController();
			imports.set(owner, controller);
			try {
				const value = await importRecording(
					currentPath,
					recordingPath,
					webcam,
					controller.signal,
				);
				if (controller.signal.aborted || event.sender.isDestroyed()) {
					await discardRecordingImport(value.path);
					throw new Error("Import cancelled because its editor closed or reloaded");
				}
				const outputs = pendingImports.get(owner) ?? new Set<string>();
				outputs.add(value.path);
				pendingImports.set(owner, outputs);
				return { success: true, value };
			} catch (error) {
				return { success: false, error: String(error) };
			} finally {
				imports.delete(owner);
			}
		},
	);
	handle("reveal-in-folder", async (_, filePath: string) => {
		try {
			// shell.showItemInFolder doesn't return a value, it throws on error
			shell.showItemInFolder(filePath);
			return { success: true };
		} catch (error) {
			console.error(`Error revealing item in folder: ${filePath}`, error);
			// Fallback to open the directory if revealing the item fails
			// This might happen if the file was moved or deleted after export,
			// or if the path is somehow invalid for showItemInFolder
			try {
				const openPathResult = await shell.openPath(path.dirname(filePath));
				if (openPathResult) {
					// openPath returned an error message
					return { success: false, error: openPathResult };
				}
				return { success: true, message: "Could not reveal item, but opened directory." };
			} catch (openError) {
				console.error(`Error opening directory: ${path.dirname(filePath)}`, openError);
				return { success: false, error: String(error) };
			}
		}
	});

	handle("open-recordings-folder", async () => {
		try {
			const recordingsDir = await getRecordingsDir();
			const openPathResult = await shell.openPath(recordingsDir);
			if (openPathResult) {
				return {
					success: false,
					error: openPathResult,
					message: "Failed to open recordings folder.",
				};
			}

			return { success: true };
		} catch (error) {
			console.error("Failed to open recordings folder:", error);
			return {
				success: false,
				error: String(error),
				message: "Failed to open recordings folder.",
			};
		}
	});

	handle("get-recordings-directory", async () => {
		try {
			const recordingsDir = await getRecordingsDirPath();
			return {
				success: true,
				path: recordingsDir,
				isDefault: recordingsDir === RECORDINGS_DIR,
			};
		} catch (error) {
			return {
				success: false,
				path: RECORDINGS_DIR,
				isDefault: true,
				error: String(error),
			};
		}
	});

	handle("choose-recordings-directory", async () => {
		try {
			const current = await getRecordingsDirPath();
			const result = await dialog.showOpenDialog({
				title: nativeT("chooseRecordings"),
				defaultPath: await getDirectoryForDialog(current),
				properties: ["openDirectory", "createDirectory", "promptToCreate"],
			});

			if (result.canceled || result.filePaths.length === 0) {
				return { success: false, canceled: true, path: current };
			}

			const selectedPath = path.resolve(result.filePaths[0]);
			await fs.mkdir(selectedPath, { recursive: true });
			await fs.access(selectedPath, fsConstants.W_OK);
			await persistRecordingsDirectorySetting(selectedPath);

			return {
				success: true,
				path: selectedPath,
				isDefault: selectedPath === RECORDINGS_DIR,
			};
		} catch (error) {
			return {
				success: false,
				error: String(error),
				message: "Failed to set recordings folder",
			};
		}
	});

	handle(
		"save-project-file",
		async (
			event,
			projectData: unknown,
			suggestedName?: string,
			existingProjectPath?: string,
			thumbnailDataUrl?: string | null,
		) => {
			if (anotherEditorRetainedProject(event.senderFrame))
				return {
					success: false,
					message: "Save from the editor that kept this project open.",
				};
			const saveContextVersion = currentProjectContextVersion;
			try {
				const preparedProject = ensureProjectDataHasProjectId(projectData);
				// The open project may still be writable when the library volume is offline.
				const trustedExistingProjectPath =
					existingProjectPath &&
					path.extname(existingProjectPath).toLowerCase() ===
						`.${PROJECT_FILE_EXTENSION}` &&
					(isTrustedProjectPath(existingProjectPath) ||
						canSaveRetainedProject(event.senderFrame, existingProjectPath) ||
						isPathInsideDirectory(existingProjectPath, await getProjectsDir()))
						? path.resolve(existingProjectPath)
						: null;

				if (trustedExistingProjectPath) {
					await writeProjectFileAtomically(
						trustedExistingProjectPath,
						JSON.stringify(preparedProject.projectData, null, 2),
					);
					if (currentProjectContextVersion === saveContextVersion)
						setCurrentProjectPath(trustedExistingProjectPath);
					const warning = await updateSavedProjectLibrary(
						trustedExistingProjectPath,
						thumbnailDataUrl,
					);
					return {
						success: true,
						warning,
						path: trustedExistingProjectPath,
						projectId: preparedProject.projectId,
						message: "Project saved successfully",
					};
				}

				if (existingProjectPath) {
					return {
						success: false,
						message:
							"Project path is no longer trusted. Use Save As to choose a project file.",
					};
				}

				const safeName = normalizeProjectSaveName(suggestedName) || `project-${Date.now()}`;
				const defaultName = `${safeName}.${PROJECT_FILE_EXTENSION}`;

				const result = await dialog.showSaveDialog({
					title: nativeT("saveRecordlyProject"),
					defaultPath: path.join(await getProjectsDir(), defaultName),
					filters: [
						{ name: nativeT("recordlyProject"), extensions: [PROJECT_FILE_EXTENSION] },
						{ name: "JSON", extensions: ["json"] },
					],
					properties: ["createDirectory", "showOverwriteConfirmation"],
				});

				if (result.canceled || !result.filePath) {
					return {
						success: false,
						canceled: true,
						message: "Save project canceled",
					};
				}

				await writeProjectFileAtomically(
					result.filePath,
					JSON.stringify(preparedProject.projectData, null, 2),
				);
				if (currentProjectContextVersion === saveContextVersion)
					setCurrentProjectPath(result.filePath);
				const warning = await updateSavedProjectLibrary(result.filePath, thumbnailDataUrl);

				return {
					success: true,
					warning,
					path: result.filePath,
					projectId: preparedProject.projectId,
					message: "Project saved successfully",
				};
			} catch (error) {
				console.error("Failed to save project file:", error);
				return {
					success: false,
					message: "Failed to save project file",
					error: String(error),
				};
			}
		},
	);

	handle(
		"save-project-file-named",
		async (
			event,
			projectData: unknown,
			projectName: string,
			thumbnailDataUrl?: string | null,
			mode?: unknown,
		) => {
			if (anotherEditorRetainedProject(event.senderFrame))
				return {
					success: false,
					message: "Save from the editor that kept this project open.",
				};
			const saveContextVersion = currentProjectContextVersion;
			const sourceProjectPath = currentProjectPath;
			try {
				const normalizedProjectName = normalizeProjectSaveName(projectName);
				if (!normalizedProjectName) {
					return {
						success: false,
						message: "Project name is required",
					};
				}

				const projectsDir = await getProjectsDir();
				const namedSaveMode = normalizeNamedProjectSaveMode(mode);
				const activeProjectPath = isTrustedProjectPath(sourceProjectPath)
					? sourceProjectPath
					: null;
				const targetProjectPath = path.join(
					projectsDir,
					`${normalizedProjectName}.${PROJECT_FILE_EXTENSION}`,
				);
				const [activeResolvedPath, targetResolvedPath] = await Promise.all([
					activeProjectPath
						? resolveComparablePath(activeProjectPath)
						: Promise.resolve(null),
					resolveComparablePath(targetProjectPath),
				]);
				const isSavingToDifferentPath =
					!activeResolvedPath || activeResolvedPath !== targetResolvedPath;
				const preparedProject =
					namedSaveMode === "copy" && isSavingToDifferentPath
						? (() => {
								const projectId = randomUUID();
								return {
									projectId,
									projectData: withProjectId(projectData, projectId),
								};
							})()
						: ensureProjectDataHasProjectId(projectData);

				// Filesystem copies can share a document ID, but own independent checkpoints.
				const renaming =
					isSavingToDifferentPath && activeProjectPath && namedSaveMode === "rename";
				const contents = JSON.stringify(preparedProject.projectData, null, 2);
				const publish = async () => {
					if (renaming) {
						// Even identical files can be independent copies. Never resume a
						// suspected interrupted rename by overwriting either project.
						const conflict = {
							success: false,
							message:
								"That name is already in use. If a rename was interrupted, inspect both projects and their checkpoints before removing either one.",
						};
						try {
							await createProjectFileExclusively(targetProjectPath, contents);
						} catch (error) {
							if ((error as NodeJS.ErrnoException).code === "EEXIST") return conflict;
							throw error;
						}
						// Only exclusive creation proves there was no live destination.
						// As in Library Rename, detach an orphan key, never its snapshots.
						try {
							await fs.rm(await checkpointScopePath(targetProjectPath), {
								force: true,
							});
						} catch (error) {
							await fs.unlink(targetProjectPath);
							throw error;
						}
					} else {
						const overwriteCheck =
							await ensureNamedProjectSaveDoesNotOverwriteDifferentProject(
								targetProjectPath,
								preparedProject.projectData,
								activeProjectPath,
							);
						if (!overwriteCheck.success) return overwriteCheck;
						await writeProjectFileAtomically(targetProjectPath, contents);
					}
					let warning = await updateSavedProjectLibrary(
						targetProjectPath,
						thumbnailDataUrl,
					);

					// A newer session may have reopened the source while this save was pending.
					// Keep the saved file, but do not remove files belonging to that session.
					if (
						currentProjectContextVersion === saveContextVersion &&
						namedSaveMode === "rename" &&
						activeProjectPath &&
						isSavingToDifferentPath &&
						(await finishNamedRename(
							activeProjectPath,
							targetProjectPath,
							() => currentProjectContextVersion === saveContextVersion,
						))
					) {
						forgetPendingProjectCopy(activeProjectPath);
						// Retire recovery files before a contended preview lock can delay cleanup.
						const backups = await getProjectBackupPaths(activeProjectPath);
						const vacant = await fs.stat(activeProjectPath).then(
							() => false,
							(error: NodeJS.ErrnoException) => error.code === "ENOENT",
						);
						if (vacant)
							await Promise.all(
								backups.map((backupPath) =>
									fs.rm(backupPath, { force: true }).catch(() => undefined),
								),
							);
						await Promise.all(
							(await getProjectThumbnailPaths(activeProjectPath)).map(
								(thumbnailPath) =>
									removeThumbnail(
										thumbnailPath,
										(item) => fs.rm(item, { force: true }),
										activeProjectPath,
									).catch(() => undefined),
							),
						);
						warning ??= await persistRecentMetadata(() =>
							updateRecentProjectPaths(async (recentProjectPaths) => {
								const filteredRecentProjectPaths: string[] = [];
								for (const recentProjectPath of recentProjectPaths) {
									const recentResolvedPath =
										await resolveComparablePath(recentProjectPath);
									if (recentResolvedPath !== activeResolvedPath) {
										filteredRecentProjectPaths.push(recentProjectPath);
									}
								}
								return filteredRecentProjectPaths;
							}),
						);
					}

					if (currentProjectContextVersion === saveContextVersion)
						setCurrentProjectPath(targetProjectPath);

					return {
						success: true,
						warning,
						path: targetProjectPath,
						projectId: preparedProject.projectId,
						message: "Project saved successfully",
					};
				};
				// Reserve the destination from publication through sidecar transfer and adoption.
				// This also excludes Trash without nesting two project write queues.
				return await (renaming
					? withProjectAccess("rename", targetProjectPath, publish)
					: publish());
			} catch (error) {
				console.error("Failed to save named project file:", error);
				return {
					success: false,
					message: "Failed to save project file",
					error: String(error),
				};
			}
		},
	);

	handle("load-project-file", async (event) => {
		onEditorOpen?.(event.sender);
		try {
			const result = await dialog.showOpenDialog({
				title: nativeT("openRecordlyProject"),
				defaultPath: await getDirectoryForDialog(await getProjectsDirPath()),
				filters: [
					{
						name: nativeT("recordlyProject"),
						extensions: [PROJECT_FILE_EXTENSION, ...LEGACY_PROJECT_FILE_EXTENSIONS],
					},
					{ name: "JSON", extensions: ["json"] },
					{ name: nativeT("allFiles"), extensions: ["*"] },
				],
				properties: ["openFile"],
			});

			if (result.canceled || result.filePaths.length === 0) {
				return { success: false, canceled: true, message: "Open project canceled" };
			}

			return await loadProjectFromPath(result.filePaths[0]);
		} catch (error) {
			console.error("Failed to load project file:", error);
			return {
				success: false,
				message: "Failed to load project file",
				error: String(error),
			};
		}
	});

	handle("load-current-project-file", async () => {
		try {
			if (!currentProjectPath) {
				return { success: false, message: "No active project" };
			}

			return await loadProjectFromPath(currentProjectPath);
		} catch (error) {
			console.error("Failed to load current project file:", error);
			return {
				success: false,
				message: "Failed to load current project file",
				error: String(error),
			};
		}
	});

	handle("get-projects-directory", async () => {
		try {
			return {
				success: true,
				path: await getProjectsDirPath(),
			};
		} catch (error) {
			return {
				success: false,
				error: String(error),
			};
		}
	});

	handle(
		"create-project-file",
		async (_, projectData: unknown, thumbnailDataUrl?: string | null) => {
			const saveContextVersion = currentProjectContextVersion;
			try {
				const prepared = ensureProjectDataHasProjectId(projectData);
				const target = await createUntitledProject(
					await getProjectsDir(),
					JSON.stringify(prepared.projectData, null, 2),
				);
				if (currentProjectContextVersion === saveContextVersion)
					setCurrentProjectPath(target);
				const warning = await updateSavedProjectLibrary(target, thumbnailDataUrl);
				return { success: true, path: target, projectId: prepared.projectId, warning };
			} catch (error) {
				return { success: false, message: String(error) };
			}
		},
	);
	handle("review-project-deletion", async (_, paths: unknown, protectedSources?: string[]) => {
		try {
			const plan = await prepareLibraryDeletion(
				paths,
				libraryDeletionDependencies(protectedSources),
			);
			return {
				success: true,
				sourceCount: Object.keys(plan.sourceOwners).length,
				preservedSourceCount: plan.preservedSources.length,
			};
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
	handle(
		"trash-project-files",
		async (
			_,
			paths: unknown,
			options?: {
				includeSources?: boolean;
				protectedSources?: string[];
				requiredSource?: string;
			},
		) => {
			try {
				if (
					options?.includeSources &&
					(nativeScreenRecordingActive ||
						windowsNativeCaptureActive ||
						ffmpegScreenRecordingActive)
				)
					throw new Error("Stop recording before deleting source files");
				// Exempt only this discard from active-source protection. Keep the session
				// intact on failure so no manifest reload overwrites live webcam edits.
				const version = currentProjectContextVersion;
				const session = currentRecordingSession;
				const video = currentVideoPath;
				const take = options?.requiredSource;
				if (
					take !== undefined &&
					(typeof take !== "string" ||
						!take ||
						pendingTakes.has(path.basename(take)) ||
						!currentProjectPath ||
						!Array.isArray(paths) ||
						paths.length !== 1 ||
						paths[0] !== currentProjectPath ||
						!currentVideoPath ||
						(await resolveRecordingTake(currentVideoPath)) !== take ||
						(session &&
							session.videoPath !== currentVideoPath &&
							(await resolveRecordingTake(session.videoPath)) !== take))
				)
					throw new Error("The active recording changed.");
				const discarding = () =>
					take !== undefined &&
					version === currentProjectContextVersion &&
					currentVideoPath === video &&
					!pendingTakes.has(path.basename(take)) &&
					currentRecordingSession === session;
				const deps = libraryDeletionDependencies(options?.protectedSources, discarding);
				if (take) {
					const media = takeMediaPaths(take);
					deps.recordings = async () =>
						(await listRecordings(true)).filter((entry) => media.has(entry.path));
				}
				const plan = options?.includeSources
					? await prepareLibraryDeletion(paths, deps)
					: null;
				// Discard must keep the project if the take is shared, external or no longer listed.
				if (
					options?.requiredSource !== undefined &&
					(!discarding() ||
						!plan ||
						!Object.keys(plan.sourceOwners).includes(
							path.resolve(options.requiredSource),
						))
				)
					throw new Error("The recording cannot be moved to Trash.");
				const result = await trashLibraryProjects(paths, {
					list: listProjectLibraryEntries,
					trash: (filePath) => shell.trashItem(filePath),
					thumbnailPath: getProjectThumbnailPath,
					thumbnailPaths: getProjectThumbnailPaths,
				});
				const sourcesDeleted: string[] = [];
				const sourcesKept = [...(plan?.preservedSources ?? [])];
				if (plan && result.deleted.length && !result.errors.length) {
					try {
						// Re-read remaining projects/recovery copies after Trash, before touching media.
						await withSourceDeletion(async () => {
							const protectedSources = await protectedLibrarySources(deps);
							const { removable, kept } = removableLibrarySources(
								plan.sourceOwners,
								result.deleted,
								protectedSources,
							);
							sourcesKept.push(...kept);
							// A retained take must keep its webcam and audio. Only proceed
							// to companions once Trash confirms the primary moved.
							if (take) {
								if (!removable.includes(take) || !discarding()) {
									sourcesKept.push(...removable);
									return;
								}
								const primary = await trashRecordingSources(
									[take],
									take,
									discarding,
								);
								sourcesDeleted.push(...primary.deleted);
								result.errors.push(...primary.errors);
								if (!primary.deleted.includes(take)) {
									sourcesKept.push(...removable);
									return;
								}
							}
							const remaining = take
								? removable.filter((file) => file !== take)
								: removable;
							for (let index = 0; index < remaining.length; index += 500) {
								const batch = remaining.slice(index, index + 500);
								const media = take
									? await trashRecordingSources(batch, take, discarding)
									: await trashRecordingSources(batch);
								sourcesDeleted.push(...media.deleted);
								result.errors.push(...media.errors);
							}
						});
					} catch {
						result.errors.push(
							"Some source files could not be safely removed and were kept.",
						);
					}
				}
				if (plan && result.errors.length)
					sourcesKept.push(
						...Object.keys(plan.sourceOwners).filter(
							(file) => !sourcesDeleted.includes(file),
						),
					);
				if (take && sourcesDeleted.includes(take)) {
					// A supplemental session can replace the object during the OS Trash call.
					if (currentVideoPath === video || currentVideoPath === take)
						setCurrentVideoPath(null);
					if (
						currentRecordingSession === session ||
						currentRecordingSession?.videoPath === video ||
						currentRecordingSession?.videoPath === take
					)
						setCurrentRecordingSession(null);
				}
				for (const deleted of result.deleted) forgetPendingProjectCopy(deleted);
				if (currentProjectPath && result.deleted.includes(path.resolve(currentProjectPath)))
					setCurrentProjectPath(null);
				const warning = await persistRecentMetadata(async () =>
					updateRecentProjectPaths((paths) =>
						paths.filter((p) => !result.deleted.includes(path.resolve(p))),
					),
				);
				return {
					success: result.errors.length === 0,
					...result,
					warning,
					sourcesDeleted,
					sourcesKept: [...new Set(sourcesKept)],
				};
			} catch (error) {
				return { success: false, deleted: [], errors: [String(error)] };
			}
		},
	);

	handle("list-project-files", async (event) => {
		try {
			const library = await listProjectLibraryEntries((ready) => {
				if (!event.sender.isDestroyed())
					event.sender.send("project-library-thumbnail-ready", ready);
			});
			return {
				success: true,
				projectsDir: library.projectsDir,
				entries: library.entries,
				warning: library.warning,
			};
		} catch (error) {
			return {
				success: false,
				projectsDir: null,
				entries: [],
				error: String(error),
			};
		}
	});

	handle("relink-project-recording", async (event, filePath: string) => {
		let key: string | undefined;
		let acquired = false;
		try {
			if (typeof filePath !== "string" || !filePath) throw new Error("Invalid project path");
			key = normalizePath(filePath);
			if (relinkingProjects.has(key)) return { success: false, canceled: true };
			relinkingProjects.add(key);
			acquired = true;
			const contextVersion = currentProjectContextVersion;
			const isCurrent = () =>
				currentProjectContextVersion === contextVersion &&
				!nativeScreenRecordingActive &&
				!windowsNativeCaptureActive &&
				!ffmpegScreenRecordingActive;
			if (!isCurrent()) return { success: false, canceled: true };
			onEditorOpen?.(event.sender);
			const result = await relinkProjectRecording(
				key,
				async (missingPath) => {
					const selected = await dialog.showOpenDialog({
						title: nativeT("locateProjectRecording"),
						defaultPath: missingPath,
						filters: [
							{
								name: nativeT("replacementRecording"),
								extensions: ["mp4", "mov", "webm", "mkv", "avi"],
							},
						],
						properties: ["openFile"],
					});
					return selected.canceled ? null : (selected.filePaths[0] ?? null);
				},
				undefined,
				isCurrent,
			);
			if (!result.success || !("path" in result) || !result.path) return result;
			const loaded = await loadProjectFromPath(result.path, isCurrent);
			return {
				...loaded,
				recovered: Boolean(
					loaded.success &&
						(("recovered" in result && result.recovered) ||
							("recovered" in loaded && loaded.recovered)),
				),
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const localized =
				message === "relinkRecordingInvalid" ||
				message === "relinkRecordingTooShort" ||
				message === "relinkProjectChanged"
					? nativeT(message)
					: message;
			return { success: false, error: localized };
		} finally {
			if (key && acquired) relinkingProjects.delete(key);
		}
	});

	handle("open-project-file-at-path", async (event, filePath: string, source?: "agent") => {
		try {
			// A late HUD-ready event must not hide a project opened from Home.
			onEditorOpen?.(event.sender);
			return await loadProjectFromPath(filePath, undefined, source);
		} catch (error) {
			console.error("Failed to open project file at path:", error);
			return {
				success: false,
				message: "Failed to open project file",
				error: String(error),
			};
		}
	});

	handle("open-projects-directory", async () => {
		try {
			const projectsDir = await getProjectsDir();
			const openPathResult = await shell.openPath(projectsDir);
			if (openPathResult) {
				return {
					success: false,
					error: openPathResult,
					message: "Failed to open projects folder.",
				};
			}

			return { success: true, path: projectsDir };
		} catch (error) {
			console.error("Failed to open projects folder:", error);
			return {
				success: false,
				error: String(error),
				message: "Failed to open projects folder.",
			};
		}
	});
	// A renderer may reload or exit during restore. Stage the approved session
	// without touching the active source until that editor accepts the snapshot.
	const prepared = new WeakMap<
		Electron.WebContents,
		{ token: string; version: number; session: RecordingSessionData }
	>();
	handle("prepare-checkpoint-media", async (event, media: RecordingSessionData) => {
		const version = currentProjectContextVersion;
		const videoPath = await resolveApprovedLocalMediaPath(media.videoPath);
		const webcamPath = media.webcamPath
			? await resolveApprovedLocalMediaPath(media.webcamPath)
			: null;
		if (!videoPath || (media.webcamPath && !webcamPath)) return { success: false };
		const source = await resolveRecordingSession(videoPath);
		if (currentProjectContextVersion !== version) return { success: false };
		const session = {
			...source,
			videoPath,
			webcamPath,
			timeOffsetMs: normalizeRecordingTimeOffsetMs(media.timeOffsetMs),
		};
		const token = randomUUID();
		prepared.set(event.sender, { token, version, session });
		return { success: true, token, session };
	});
	// Keep only the in-memory compare-and-set synchronous. A renderer edit must
	// not interleave between its revision guard and committing the prepared source.
	ipcMain.on("commit-checkpoint-media", (event, token: string) => {
		const item = prepared.get(event.sender);
		if (!isTrustedRenderer(event) || !item || item.token !== token) {
			event.returnValue = false;
			return;
		}
		prepared.delete(event.sender);
		const accepted = item.version === currentProjectContextVersion;
		if (accepted) {
			setCurrentVideoPath(item.session.videoPath);
			setCurrentRecordingSession(item.session);
		}
		event.returnValue = accepted;
	});
	handle(
		"set-current-video-path",
		async (
			event,
			path: string,
			options?: {
				preserveProjectPath?: boolean;
				hideOverlayCursorByDefault?: boolean;
				captureSourceKind?: RecordingSessionData["captureSourceKind"];
			},
		) => {
			const videoPath = normalizeVideoSourcePath(path) ?? path;
			// A busy editor keeps its media permissions and session. Persist the new
			// recording separately for the HUD's folder reveal.
			const blocked = recordingEditorLoading.stageBlockedRecording(
				event.sender.id,
				videoPath,
			);
			if (!blocked) {
				setCurrentVideoPath(videoPath);
				approveUserPath(videoPath);
			}
			const resolvedSession = (await resolveRecordingSession(videoPath)) ?? {
				videoPath,
				webcamPath: null,
				timeOffsetMs: 0,
			};

			const nextSession = {
				...resolvedSession,
				hideOverlayCursorByDefault:
					normalizeBoolean(options?.hideOverlayCursorByDefault) ||
					normalizeBoolean(resolvedSession.hideOverlayCursorByDefault),
				captureSourceKind:
					normalizeCaptureSourceKind(options?.captureSourceKind) ??
					resolvedSession.captureSourceKind,
			};

			if (!blocked) {
				setCurrentRecordingSession(nextSession);
				if (options?.preserveProjectPath) {
					// Project loading already approved its audio, including undo/redo media.
					await rememberApprovedLocalReadPath(resolvedSession.videoPath);
					await rememberApprovedLocalReadPath(resolvedSession.webcamPath);
				} else {
					await replaceApprovedSessionLocalReadPaths([
						resolvedSession.videoPath,
						resolvedSession.webcamPath,
					]);
				}
			}
			if (
				nextSession.webcamPath ||
				nextSession.captureSourceKind !== resolvedSession.captureSourceKind
			) {
				await persistRecordingSessionManifest(nextSession);
			}

			if (blocked) return { success: true, webcamPath: nextSession.webcamPath ?? null };
			if (!options?.preserveProjectPath) {
				setCurrentProjectPath(null);
			}

			for (const window of BrowserWindow.getAllWindows()) {
				if (!window.isDestroyed()) {
					window.webContents.send("recording-session-changed", nextSession);
				}
			}

			return { success: true, webcamPath: nextSession.webcamPath ?? null };
		},
	);

	handle(
		"set-current-recording-session",
		async (
			event,
			session: {
				videoPath: string;
				webcamPath?: string | null;
				timeOffsetMs?: number;
				hideOverlayCursorByDefault?: boolean;
				captureSourceKind?: RecordingSessionData["captureSourceKind"];
			},
			options?: { preserveProjectPath?: boolean; supplemental?: boolean },
		) => {
			const normalizedVideoPath =
				normalizeVideoSourcePath(session.videoPath) ?? session.videoPath;
			const previousCaptureSourceKind =
				currentRecordingSession?.videoPath === normalizedVideoPath
					? currentRecordingSession.captureSourceKind
					: undefined;
			const nextSession: RecordingSessionData = {
				videoPath: normalizedVideoPath,
				webcamPath: normalizeVideoSourcePath(session.webcamPath ?? null),
				timeOffsetMs: normalizeRecordingTimeOffsetMs(session.timeOffsetMs),
				hideOverlayCursorByDefault: normalizeBoolean(session.hideOverlayCursorByDefault),
				captureSourceKind:
					normalizeCaptureSourceKind(session.captureSourceKind) ??
					previousCaptureSourceKind,
			};
			if (
				options?.supplemental
					? currentVideoPath !== normalizedVideoPath
					: recordingEditorLoading.stageBlockedRecording(
							event.sender.id,
							normalizedVideoPath,
						)
			) {
				await persistRecordingSessionManifest(nextSession);
				return { success: true };
			}
			// A late webcam or audio update belongs to the saved recording. It
			// must never switch the active editor back or clear a newly saved project.
			if (!options?.supplemental) {
				setCurrentVideoPath(normalizedVideoPath);
				if (!options?.preserveProjectPath) setCurrentProjectPath(null);
			}
			setCurrentRecordingSession(nextSession, options?.supplemental);
			// Enqueue the manifest before any asynchronous approval can let a
			// later removal overtake this update.
			await persistRecordingSessionManifest(nextSession);
			if (currentRecordingSession !== nextSession) return { success: true };
			await rememberApprovedLocalReadPath(nextSession.videoPath);
			if (currentRecordingSession !== nextSession) return { success: true };
			await rememberApprovedLocalReadPath(nextSession.webcamPath);
			if (currentRecordingSession !== nextSession) return { success: true };

			for (const window of BrowserWindow.getAllWindows()) {
				if (!window.isDestroyed()) {
					window.webContents.send("recording-session-changed", nextSession);
				}
			}

			return { success: true };
		},
	);

	handle("get-current-recording-session", () => {
		if (!currentRecordingSession) {
			return { success: false };
		}

		return {
			success: true,
			session: currentRecordingSession,
		};
	});

	handle("get-current-video-path", () => {
		return currentVideoPath ? { success: true, path: currentVideoPath } : { success: false };
	});

	handle("clear-current-video-path", () => {
		setCurrentVideoPath(null);
		setCurrentRecordingSession(null);
		return { success: true };
	});

	handle("delete-recording-file", async (_, filePath: string) => {
		try {
			if (!filePath) {
				return { success: false, error: "Only auto-generated recordings can be deleted" };
			}
			const resolvedPath = await fs.realpath(filePath).catch(() => path.resolve(filePath));
			const recordingsDirRaw = await getRecordingsDir();
			const recordingsDir = await fs
				.realpath(recordingsDirRaw)
				.catch(() => path.resolve(recordingsDirRaw));
			if (
				!isPathInsideDirectory(resolvedPath, recordingsDir) ||
				!isAutoRecordingPath(resolvedPath)
			) {
				return { success: false, error: "Only auto-generated recordings can be deleted" };
			}
			await discardRecordingFiles(resolvedPath);
			if (windowsPendingVideoPath && path.resolve(windowsPendingVideoPath) === resolvedPath) {
				setWindowsPendingVideoPath(null);
			}
			const currentResolved = currentVideoPath
				? await fs.realpath(currentVideoPath).catch(() => currentVideoPath)
				: null;
			if (currentResolved === resolvedPath) {
				setCurrentVideoPath(null);
				setCurrentRecordingSession(null);
			}
			return { success: true };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});

	handle("get-local-media-url", async (_, filePath: unknown) => {
		const baseUrl = getMediaServerBaseUrl();
		if (!baseUrl || typeof filePath !== "string" || !filePath) {
			return { success: false as const };
		}
		const resolved = await resolveApprovedLocalMediaPath(filePath);
		if (!resolved) {
			const normalized = path.resolve(filePath);
			console.warn(`[get-local-media-url] Blocked disallowed path: ${normalized}`);
			return { success: false as const };
		}
		return { success: true as const, url: buildMediaUrl(baseUrl, resolved) };
	});

	handle("inspect-media-preview", async (_, previewUrl: unknown) => {
		const evidence = await inspectMediaPreview(getMediaServerBaseUrl(), previewUrl);
		return evidence ? { success: true as const, evidence } : { success: false as const };
	});
}
