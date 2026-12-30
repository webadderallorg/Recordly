import { createHash, randomUUID } from "node:crypto";
import { realpathSync, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { PROJECT_THUMBNAIL_RENDER_VERSION } from "../../../src/lib/projectThumbnail";
import { isLoadableProjectData } from "../../../src/shared/projectVersion";
import type { ProjectPreviewData } from "../../../src/types/projectPreview";
import { isAgentProjectName, readAgentProjectFile } from "../../agentProjectAccess";
import { RECORDINGS_DIR, USER_DATA_PATH } from "../../appPaths";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import { isSupportedLocalMediaPath } from "../../mediaTypes";
import {
	LEGACY_PROJECT_FILE_EXTENSIONS,
	MAX_RECENT_PROJECTS,
	PROJECT_FILE_EXTENSION,
	PROJECT_THUMBNAIL_SUFFIX,
	PROJECTS_DIRECTORY_NAME,
	RECENT_PROJECTS_FILE,
} from "../constants";
import { isPreviewCacheFile, replaceSessionApprovals } from "../preview-proxy/approval";
import { recordingPreferencesStore } from "../settings/recordingPreferencesStore";
import {
	approvedLocalReadPaths,
	currentProjectPath,
	setCurrentProjectPath,
	setCurrentRecordingSession,
	setCurrentVideoPath,
	setCustomRecordingsDir,
	setRecordingsDirLoaded,
} from "../state";
import type { ProjectLibraryEntry, RecordingSessionData } from "../types";
import {
	getRecordingsDirPath,
	normalizePath,
	normalizeVideoSourcePath,
	parseJsonWithByteOrderMark,
} from "../utils";
import {
	getProjectStorageKey,
	readProjectFileWithRecovery,
	setProjectRecoveryDirectory,
} from "./atomicSave";
import { canonicalMediaSources } from "./canonicalMediaSources";
import { encodeComposedThumbnail } from "./composedThumbnail";
import { createProjectFirstFrameThumbnail } from "./firstFrameThumbnail";
import { withProjectAccess } from "./projectAccess";
import { projectAudioPaths } from "./projectAudioPaths";
import { applyRelinkedProjectMedia, resolveProjectMediaSources } from "./projectMedia";
import {
	forgetPendingProjectCopy,
	pendingProjectCopies,
	persistRecentMetadata,
} from "./recentMetadata";
import { hasFreshProjectThumbnail } from "./thumbnailFreshness";
import {
	projectPreviewRevision,
	pruneThumbnailCache,
	removeThumbnail,
	withThumbnailLocks,
	writeThumbnailOwner,
} from "./thumbnailOwnership";

setProjectRecoveryDirectory(path.join(USER_DATA_PATH, "project-recovery"), (contents) =>
	isLoadableProjectData(parseJsonWithByteOrderMark(contents)),
);

export { normalizePath, normalizeVideoSourcePath };
export { resolveProjectMediaSources } from "./projectMedia";

export function getAssetRootPath() {
	if (app.isPackaged) {
		return path.join(process.resourcesPath, "assets");
	}

	return path.join(app.getAppPath(), "public");
}

export function isPathInsideDirectory(candidatePath: string, directoryPath: string) {
	const normalizedCandidatePath = normalizePath(candidatePath);
	const normalizedDirectoryPath = normalizePath(directoryPath);
	return (
		normalizedCandidatePath === normalizedDirectoryPath ||
		normalizedCandidatePath.startsWith(`${normalizedDirectoryPath}${path.sep}`)
	);
}

export function isAllowedLocalReadPath(candidatePath: string) {
	const allowedPrefixes = [
		RECORDINGS_DIR,
		USER_DATA_PATH,
		getAssetRootPath(),
		app.getPath("temp"),
	];
	const normalizedCandidatePath = normalizePath(candidatePath);

	// Canonicalize so a symlink placed under an allowed prefix can't smuggle in a
	// target that lives outside it. realpathSync throws when the path doesn't
	// exist yet (e.g. a pending export approved before the file is written) — in
	// that case fall back to the lexical path, which can only succeed via the
	// approvedLocalReadPaths check below since no symlink target exists yet.
	let canonicalCandidatePath = normalizedCandidatePath;
	try {
		canonicalCandidatePath = normalizePath(realpathSync(normalizedCandidatePath));
	} catch {
		// File may not exist yet; keep the lexical path.
	}

	// Security: only allow paths under app-managed directories or paths the user
	// has explicitly opted into (recording session sources, files chosen via
	// dialog, app-produced exports). The lexical path must satisfy the policy
	// AND the canonical (real) path must satisfy it too, so a symlink under an
	// allowed prefix that points outside the allowlist is rejected. Previously
	// this returned true for any existing file, which made the allowlist a no-op
	// for read-local-file and the local media URL handler.
	// Only the proxy lease can issue a media URL. Never grant a generic file
	// read or sign another URL, even while the media server has an active reader.
	if (isPreviewCacheFile(canonicalCandidatePath) || isPreviewCacheFile(normalizedCandidatePath)) {
		return false;
	}
	const lexicalAllowed =
		allowedPrefixes.some((prefix) => isPathInsideDirectory(normalizedCandidatePath, prefix)) ||
		approvedLocalReadPaths.has(normalizedCandidatePath);
	if (!lexicalAllowed) {
		return false;
	}

	if (canonicalCandidatePath === normalizedCandidatePath) {
		return true;
	}

	return (
		allowedPrefixes.some((prefix) => isPathInsideDirectory(canonicalCandidatePath, prefix)) ||
		approvedLocalReadPaths.has(canonicalCandidatePath)
	);
}

// Keep loopback media-server access restricted to allowlisted or explicitly
// approved files. Direct renderer-side read-local-file calls can be more
// permissive, but URL-based serving must stay scoped so arbitrary paths do not
// become fetchable inside the app.
export async function isAllowedLocalMediaPath(candidatePath: string) {
	const normalizedCandidatePath = normalizePath(candidatePath);
	return isAllowedLocalReadPath(normalizedCandidatePath);
}

async function collectApprovedLocalReadPaths(
	filePath?: string | null,
	resolveAliases = true,
): Promise<string[]> {
	const normalizedPath = normalizeVideoSourcePath(filePath);
	if (!normalizedPath) {
		return [];
	}

	const approvedPaths = [normalizePath(normalizedPath)];
	if (!resolveAliases) return approvedPaths;

	try {
		const realPath = await fs.realpath(approvedPaths[0]);
		const normalizedRealPath = normalizePath(realPath);
		if (!approvedPaths.includes(normalizedRealPath)) {
			approvedPaths.push(normalizedRealPath);
		}
	} catch {
		// Ignore missing files; the eventual read will surface the real error.
	}

	return approvedPaths;
}

export async function rememberApprovedLocalReadPath(
	filePath?: string | null,
	resolveAliases = true,
) {
	const normalizedPath = normalizeVideoSourcePath(filePath);
	if (!normalizedPath) {
		return;
	}

	const approvedPaths = await collectApprovedLocalReadPaths(normalizedPath, resolveAliases);
	for (const approvedPath of approvedPaths) {
		approvedLocalReadPaths.add(approvedPath);
	}
}

export async function resolveApprovedLocalMediaPath(candidatePath: string): Promise<string | null> {
	const normalizedCandidatePath = normalizePath(candidatePath);
	const realPath = await fs.realpath(normalizedCandidatePath).catch(() => null);

	if (!realPath) {
		return null;
	}

	const stat = await fs.stat(realPath).catch(() => null);
	if (!stat?.isFile() || !isSupportedLocalMediaPath(realPath)) {
		return null;
	}

	if (!(await isAllowedLocalMediaPath(realPath))) {
		return null;
	}

	// Register only the literal and the target checked above. Resolving the alias
	// again could approve a replacement symlink target that was never validated.
	approvedLocalReadPaths.add(normalizePath(candidatePath));
	approvedLocalReadPaths.add(normalizePath(realPath));
	return realPath;
}

export async function replaceApprovedSessionLocalReadPaths(
	filePaths: Array<string | null | undefined>,
	isCurrent = () => true,
	exactPaths: ReadonlySet<string> = new Set(),
) {
	const nextApprovedPaths = new Set<string>();
	const approvedPathLists = await Promise.all(
		filePaths.map((filePath) =>
			collectApprovedLocalReadPaths(filePath, !filePath || !exactPaths.has(filePath)),
		),
	);

	for (const approvedPathList of approvedPathLists) {
		for (const approvedPath of approvedPathList) {
			nextApprovedPaths.add(approvedPath);
		}
	}

	return replaceSessionApprovals(nextApprovedPaths, isCurrent);
}

export async function getProjectsDirPath() {
	return path.join(await getRecordingsDirPath(), PROJECTS_DIRECTORY_NAME);
}

export async function getProjectsDir() {
	const projectsDir = await getProjectsDirPath();
	await fs.mkdir(projectsDir, { recursive: true });
	return projectsDir;
}

export async function persistRecordingsDirectorySetting(nextDir: string) {
	const recordingsDir = path.resolve(nextDir);
	await recordingPreferencesStore.update({ recordingsDir });
	setCustomRecordingsDir(recordingsDir);
	setRecordingsDirLoaded(true);
}

export function hasProjectFileExtension(filePath: string) {
	const extension = path.extname(filePath).replace(/^\./, "").toLowerCase();
	return [PROJECT_FILE_EXTENSION, ...LEGACY_PROJECT_FILE_EXTENSIONS].includes(extension);
}

export async function getProjectThumbnailPath(projectPath: string) {
	return projectThumbnailStoragePath(await getProjectStorageKey(projectPath));
}

const thumbnailDirectory = path.join(USER_DATA_PATH, "project-thumbnails");

export function pruneOrphanProjectThumbnails() {
	return pruneThumbnailCache(thumbnailDirectory);
}

function projectThumbnailStoragePath(key: string, webp = false) {
	const digest = createHash("sha256").update(key).digest("hex");
	return path.join(
		thumbnailDirectory,
		webp ? `${digest}.${PROJECT_THUMBNAIL_RENDER_VERSION}.webp` : `${digest}.png`,
	);
}

async function getWebpThumbnailPath(projectPath: string) {
	return projectThumbnailStoragePath(await getProjectStorageKey(projectPath), true);
}

async function publishComposedThumbnail(projectPath: string, contents: Buffer, stats?: Stats) {
	const webp = contents.toString("ascii", 0, 4) === "RIFF";
	const revision =
		stats ??
		(webp
			? await fs.stat(projectPath).catch((error: NodeJS.ErrnoException) => {
					if (error.code !== "ENOENT") throw error;
				})
			: undefined);
	const target = projectThumbnailStoragePath(await getProjectStorageKey(projectPath), webp);
	await fs.mkdir(thumbnailDirectory, { recursive: true, mode: 0o700 });
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, contents, { flag: "wx" });
		if (stats) await fs.utimes(temporary, new Date(), Math.ceil(stats.mtimeMs) / 1000);
		return await withThumbnailLocks([target], async (lease) => {
			if (revision && !sameProjectRevision(revision, await fs.stat(projectPath))) return null;
			if (webp)
				await writeThumbnailOwner(
					target,
					projectPath,
					revision ? projectPreviewRevision(revision) : null,
					temporary,
					lease,
				);
			lease.throwIfAborted();
			await fs.rename(temporary, target);
			return target;
		});
	} finally {
		await fs.rm(temporary, { force: true }).catch(() => undefined);
	}
}

export function getLegacyProjectThumbnailPath(projectPath: string) {
	return `${projectPath}${PROJECT_THUMBNAIL_SUFFIX}`;
}

export async function getProjectThumbnailPaths(projectPath: string) {
	const resolved = path.resolve(projectPath);
	const oldKey = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	const key = await getProjectStorageKey(projectPath);
	return [
		...new Set([
			projectThumbnailStoragePath(key, true),
			projectThumbnailStoragePath(key),
			projectThumbnailStoragePath(oldKey),
			getLegacyProjectThumbnailPath(projectPath),
		]),
	];
}

async function findFreshProjectThumbnail(projectPath: string, revision: Stats | null) {
	for (const thumbnailPath of await getProjectThumbnailPaths(projectPath)) {
		const stats = await fs.lstat(thumbnailPath).catch(() => null);
		if (!stats?.isFile()) continue;
		if (
			await hasFreshProjectThumbnail(
				thumbnailPath,
				revision?.mtimeMs ?? 0,
				revision ? projectPreviewRevision(revision) : null,
			)
		)
			return thumbnailPath;
	}
	return null;
}

export async function saveProjectThumbnail(projectPath: string, thumbnailDataUrl?: string | null) {
	if (thumbnailDataUrl === undefined) {
		const revision = await fs.stat(projectPath).catch(() => null);
		return findFreshProjectThumbnail(projectPath, revision);
	}

	if (!thumbnailDataUrl) {
		const managed = await Promise.all([
			getWebpThumbnailPath(projectPath),
			getProjectThumbnailPath(projectPath),
		]);
		await Promise.all(
			managed.map((file) =>
				removeThumbnail(file, (item) => fs.rm(item, { force: true })).catch(
					() => undefined,
				),
			),
		);
		return null;
	}

	return publishComposedThumbnail(projectPath, encodeComposedThumbnail(thumbnailDataUrl));
}

export { forgetPendingProjectCopy };

// Keep the queue free while scans inspect external volumes. A scan may refresh
// history only if no other writer has changed it since the snapshot.
let historyVersion = 0;
let historyQueue = Promise.resolve();
function withRecentHistory<T>(operation: () => Promise<T>) {
	const result = historyQueue.then(operation);
	historyQueue = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

export function rememberProjectCopy(target: string) {
	return persistRecentMetadata(() => rememberRecentProject(target));
}

export function loadRecentProjectPaths() {
	return withRecentHistory(readLibraryCandidates);
}

function boundedLibraryRead<T>(read: Promise<T>) {
	let timer: ReturnType<typeof setTimeout>;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("Project library read timed out.")), 5000);
		timer.unref?.();
	});
	return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
}

async function readLibraryCandidates() {
	const stored = await boundedLibraryRead(readRecentProjectPaths());
	return Array.from(new Set([...pendingProjectCopies(), ...stored]));
}

async function readRecentProjectPaths() {
	try {
		const content = await fs.readFile(RECENT_PROJECTS_FILE, "utf-8");
		const parsed = parseJsonWithByteOrderMark<{ paths?: unknown }>(content);
		return Array.isArray(parsed.paths)
			? parsed.paths.filter(
					(value): value is string =>
						typeof value === "string" && value.trim().length > 0,
				)
			: [];
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw error;
		return [];
	}
}

export function saveRecentProjectPaths(paths: string[]) {
	return withRecentHistory(() => writeRecentProjectPaths(paths));
}

export function updateRecentProjectPaths(
	update: (paths: string[]) => string[] | Promise<string[]>,
) {
	return withRecentHistory(async () => {
		const paths = await readLibraryCandidates();
		// A rename may resolve aliases on an offline volume. Bound only the lookup:
		// a late result must never start a write after the queue has moved on.
		const updated = await boundedLibraryRead(Promise.resolve(update(paths)));
		await writeRecentProjectPaths(updated);
	});
}

async function writeRecentProjectPaths(paths: string[]) {
	const normalizedPaths = Array.from(new Set(paths.map((value) => normalizePath(value)))).slice(
		0,
		MAX_RECENT_PROJECTS,
	);
	await fs.writeFile(
		RECENT_PROJECTS_FILE,
		JSON.stringify({ paths: normalizedPaths }, null, 2),
		"utf-8",
	);
	historyVersion++;
	// An older scan or a capped history may not include every new copy.
	for (const saved of normalizedPaths) forgetPendingProjectCopy(saved);
}

export async function rememberRecentProject(projectPath: string) {
	if (!hasProjectFileExtension(projectPath)) {
		return;
	}

	const target = normalizePath(projectPath);
	const replaced: string[] = [];
	await updateRecentProjectPaths(async (paths) => {
		// A new capitalization can still open under its old name, so the old entry
		// would never be pruned as missing.
		for (const saved of paths) {
			const previous = normalizePath(saved);
			if (previous === target || previous.toLowerCase() !== target.toLowerCase()) continue;
			const [before, after] = await Promise.all(
				[previous, target].map((file) => fs.realpath(file).catch(() => file)),
			);
			if (before === after) replaced.push(previous);
		}
		return [target, ...paths.filter((saved) => !replaced.includes(normalizePath(saved)))];
	});
	for (const previous of replaced) forgetPendingProjectCopy(previous);
}

export type ProjectThumbnailReady = { path: string; thumbnailPath: string; updatedAt: number };
const thumbnailJobs = new Map<string, Promise<ProjectThumbnailReady | null>>();

export async function requireLibraryProject(projectPath: string) {
	if (typeof projectPath !== "string") throw new Error("Invalid project path");
	const normalized = normalizePath(projectPath);
	if (!hasProjectFileExtension(normalized)) throw new Error("Project is not in the library");
	const projectsDir = normalizePath(await getProjectsDirPath());
	if (path.dirname(normalized) === projectsDir && (await fs.lstat(normalized)).isFile())
		return normalized;
	const recent = await loadRecentProjectPaths();
	if (
		!recent.some((entry) => normalizePath(entry) === normalized) ||
		!(await fs.stat(normalized)).isFile()
	)
		throw new Error("Project is not in the library");
	return normalized;
}

/** Persist generated previews without changing the project or overwriting a newer edit. */
export async function cacheProjectThumbnail(
	projectPath: string,
	revision: string,
	dataUrl: string,
) {
	if (typeof projectPath !== "string" || typeof revision !== "string")
		throw new Error("Invalid project revision");
	const normalizedPath = await requireLibraryProject(projectPath);
	const stats = await fs.stat(normalizedPath);
	if (projectPreviewRevision(stats) !== revision) return null;
	return publishComposedThumbnail(normalizedPath, encodeComposedThumbnail(dataUrl), stats);
}

function sameProjectRevision(left: Stats, right: Stats) {
	return (
		left.mtimeMs === right.mtimeMs &&
		left.ctimeMs === right.ctimeMs &&
		left.size === right.size &&
		left.ino === right.ino &&
		left.dev === right.dev
	);
}

export function refreshProjectThumbnail(projectPath: string, revision: Stats) {
	const pending = thumbnailJobs.get(projectPath);
	if (pending) return pending;
	const task = (async (): Promise<ProjectThumbnailReady | null> => {
		const thumbnailPath = await getProjectThumbnailPath(projectPath);
		let temporary: string | undefined;
		try {
			if (!sameProjectRevision(revision, await fs.stat(projectPath))) return null;
			const project = parseJsonWithByteOrderMark(await fs.readFile(projectPath, "utf-8"));
			if (!isLoadableProjectData(project)) return null;
			const media = await resolveProjectMediaSources(project, projectPath);
			if (!media.success) return null;
			const thumbnail = await createProjectFirstFrameThumbnail(media.videoPath);
			if (!sameProjectRevision(revision, await fs.stat(projectPath))) return null;
			if (!(await hasFreshProjectThumbnail(thumbnailPath, revision.mtimeMs))) {
				temporary = `${thumbnailPath}.${randomUUID()}.tmp`;
				await fs.mkdir(path.dirname(thumbnailPath), { recursive: true, mode: 0o700 });
				await fs.writeFile(temporary, thumbnail, { flag: "wx" });
				// Stamp the source revision, rather than generation time, so a later edit invalidates it.
				await fs.utimes(temporary, new Date(), Math.ceil(revision.mtimeMs) / 1000);
				if (!sameProjectRevision(revision, await fs.stat(projectPath))) return null;
				// Rename replaces a sidecar symlink itself; it never writes through its target.
				await fs.rename(temporary, thumbnailPath);
			}
			return { path: projectPath, thumbnailPath, updatedAt: revision.mtimeMs };
		} catch {
			// Offline, corrupt or deleted media must not hold up the library.
			return null;
		} finally {
			if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined);
		}
	})().finally(() => thumbnailJobs.delete(projectPath));
	thumbnailJobs.set(projectPath, task);
	return task;
}

export async function buildProjectLibraryEntry(
	projectPath: string,
	projectsDir: string,
	_onThumbnailReady?: (ready: ProjectThumbnailReady) => void,
): Promise<ProjectLibraryEntry | null> {
	try {
		const normalizedPath = normalizePath(projectPath);
		if (!hasProjectFileExtension(normalizedPath)) {
			return null;
		}

		const stats = await fs.stat(normalizedPath);
		if (!stats.isFile()) {
			return null;
		}

		const thumbnailPath = await findFreshProjectThumbnail(normalizedPath, stats);
		const thumbnailExists = thumbnailPath !== null;
		// Listed projects may live outside the default recordings directory.
		// Approve only their validated regular sidecar, never its siblings or a symlink target.
		if (thumbnailPath) await rememberApprovedLocalReadPath(thumbnailPath);
		// Missing previews are composed by the renderer from the saved editor state.
		// A source-only ffmpeg frame would discard padding, wallpaper and overlays.

		return {
			path: normalizedPath,
			name: path
				.basename(normalizedPath)
				.replace(
					new RegExp(
						`\\.(${[PROJECT_FILE_EXTENSION, ...LEGACY_PROJECT_FILE_EXTENSIONS].join("|")})$`,
						"i",
					),
					"",
				),
			updatedAt: stats.mtimeMs,
			createdAt: stats.birthtimeMs || stats.ctimeMs,
			thumbnailPath: thumbnailExists ? thumbnailPath : null,
			isCurrent: Boolean(
				currentProjectPath && normalizePath(currentProjectPath) === normalizedPath,
			),
			isInProjectsDirectory: path.dirname(normalizedPath) === normalizePath(projectsDir),
		};
	} catch (error) {
		// Network volumes may report their own timeout before our deadline.
		if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw error;
		return null;
	}
}

export async function listProjectLibraryEntries(
	onThumbnailReady?: (ready: ProjectThumbnailReady) => void,
) {
	const projectsDir = await boundedLibraryRead(getProjectsDirPath());
	const projectPaths = new Set<string>();
	let directoryReadable = false;
	let warning: string | undefined;

	try {
		const entries = await boundedLibraryRead(fs.readdir(projectsDir, { withFileTypes: true }));
		directoryReadable = true;
		for (const entry of entries) {
			if (!entry.isFile()) {
				continue;
			}

			const entryPath = path.join(projectsDir, entry.name);
			if (hasProjectFileExtension(entryPath)) {
				projectPaths.add(entryPath);
			}
		}
	} catch (error) {
		// A new library can be empty. An inaccessible library should still show its recent files.
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			if (!(await boundedLibraryRead(isAbsentProjectsDir(projectsDir)).catch(() => false))) {
				warning = `The project folder is unavailable. Reconnect the drive or choose another recordings folder in Settings, then retry.\n${String(error)}`;
			}
		} else {
			warning = String(error);
		}
	}

	const snapshot = await withRecentHistory(async () => ({
		version: historyVersion,
		paths: await readLibraryCandidates().catch((error) => {
			warning ??= String(error);
			return pendingProjectCopies();
		}),
	}));
	const candidatePaths = Array.from(new Set([...projectPaths, ...snapshot.paths]));
	const candidates = await Promise.all(
		candidatePaths.map((candidatePath) =>
			boundedLibraryRead(
				buildProjectLibraryEntry(candidatePath, projectsDir, onThumbnailReady),
			).catch((error) => {
				// An unresponsive volume must not prune history or allow source deletion.
				warning ??= String(error);
				return null;
			}),
		),
	);
	if (
		!warning &&
		candidates.some((entry, index) => !entry && projectPaths.has(candidatePaths[index]))
	) {
		warning = "Some projects in the library could not be checked.";
	}
	const entries = candidates
		.filter((entry): entry is ProjectLibraryEntry => entry != null)
		.sort((left, right) => right.updatedAt - left.updatedAt);

	// Keep remembered paths when the project directory or one of its entries is unavailable.
	if (directoryReadable && !warning)
		warning = await persistRecentMetadata(() =>
			withRecentHistory(async () => {
				if (snapshot.version === historyVersion)
					await writeRecentProjectPaths(entries.map((entry) => entry.path));
			}),
		);

	return {
		projectsDir,
		entries,
		warning,
	};
}

async function isMissingPath(filePath: string): Promise<boolean> {
	try {
		// lstat detects a dangling link, which readdir also reports as ENOENT.
		await fs.lstat(filePath);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
}

async function isAbsentProjectsDir(projectsDir: string): Promise<boolean> {
	if (!(await isMissingPath(projectsDir))) return false;

	const recordingsDir = path.dirname(projectsDir);
	try {
		return (await fs.stat(recordingsDir)).isDirectory();
	} catch (error) {
		// The app creates its default recordings folder on demand. Leave a missing
		// custom location alone so reconnecting a drive restores the same library.
		return (
			(error as NodeJS.ErrnoException).code === "ENOENT" &&
			recordingsDir === RECORDINGS_DIR &&
			(await isMissingPath(recordingsDir))
		);
	}
}

export { isLoadableProjectData };

/** Read a listed project's preview without changing the active project or recording session. */
export async function readProjectPreview(projectPath: string): Promise<ProjectPreviewData> {
	const normalizedPath = await requireLibraryProject(projectPath);
	const revision = await fs.stat(normalizedPath);
	const project = parseJsonWithByteOrderMark(await fs.readFile(normalizedPath, "utf-8"));
	if (!sameProjectRevision(revision, await fs.stat(normalizedPath)))
		throw new Error("Project changed while loading its preview");
	if (!isLoadableProjectData(project)) throw new Error("Invalid project file format");
	const media = await resolveProjectMediaSources(project, normalizedPath);
	if (!media.success) throw new Error(media.message);
	const baseUrl = getMediaServerBaseUrl();
	if (!baseUrl) throw new Error("Media server is not ready");
	const relinked = applyRelinkedProjectMedia(project, media);
	await rememberApprovedLocalReadPath(media.videoPath, !relinked.has(media.videoPath));
	if (media.webcamPath)
		await rememberApprovedLocalReadPath(media.webcamPath, !relinked.has(media.webcamPath));
	for (const item of relinked) {
		await rememberApprovedLocalReadPath(item, false);
	}
	return {
		revision: projectPreviewRevision(revision),
		project: project as ProjectPreviewData["project"],
		videoUrl: buildMediaUrl(baseUrl, media.videoPath),
		webcamUrl: media.webcamPath ? buildMediaUrl(baseUrl, media.webcamPath) : null,
		...(await canonicalMediaSources(project)),
	};
}

export async function loadProjectFromPath(
	projectPath: string,
	isCurrent = () => true,
	source?: "agent",
) {
	return withProjectAccess("open", projectPath, () =>
		openProject(projectPath, isCurrent, source),
	);
}

async function openProject(projectPath: string, isCurrent: () => boolean, source?: "agent") {
	const normalizedPath = normalizePath(projectPath);
	let project: unknown;
	let recovered = false;
	try {
		if (
			source === "agent" &&
			(path.dirname(normalizedPath) !== normalizePath(await getProjectsDirPath()) ||
				!isAgentProjectName(path.basename(normalizedPath)))
		)
			throw Error("Expected a project in the connected library.");
		const result = await readProjectFileWithRecovery(
			normalizedPath,
			(contents) => {
				const parsed = parseJsonWithByteOrderMark(contents);
				if (!isLoadableProjectData(parsed)) throw new Error("Invalid project file format");
				return parsed;
			},
			source === "agent" ? readAgentProjectFile : undefined,
		);
		project = result.project;
		recovered = result.recovered;
		if (recovered && process.env.RECORDLY_SMOKE_EXPORT_PROJECT) {
			// A background render has no visible recovery toast.
			console.warn("[render] Using the previous saved version of", normalizedPath);
		}
	} catch (error) {
		return {
			success: false,
			canceled: false,
			message:
				error instanceof Error && error.message === "Invalid project file format"
					? error.message
					: `Failed to read project file: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	if (!isLoadableProjectData(project)) {
		return {
			success: false,
			canceled: false,
			message: "Invalid project file format",
		};
	}
	const mediaSources = await resolveProjectMediaSources(project, normalizedPath);

	if (!mediaSources.success) {
		const missingRecordingPath = /Project video file not found/i.test(mediaSources.message)
			? normalizeVideoSourcePath((project as { videoPath: string }).videoPath)
			: undefined;
		if (missingRecordingPath) await rememberRecentProject(normalizedPath);
		return {
			success: false,
			canceled: false,
			path: normalizedPath,
			missingRecordingPath,
			message: mediaSources.message,
		};
	}
	const relinked = applyRelinkedProjectMedia(project, mediaSources);
	let approvedProjectPaths = [
		mediaSources.videoPath,
		mediaSources.webcamPath,
		...projectAudioPaths(project),
	];
	if (source === "agent") {
		// A saved reference alone cannot authorize a new external file for an agent.
		const roots = await Promise.all(
			[await getRecordingsDirPath(), path.join(app.getPath("videos"), "Recordly-Media")].map(
				(dir) => fs.realpath(dir).catch(() => null),
			),
		);
		const wallpaper = (project.editor as { wallpaper?: unknown } | undefined)?.wallpaper;
		const localWallpaper =
			typeof wallpaper === "string" &&
			!/^\/wallpapers\/[^/\\]+$/.test(wallpaper) &&
			(path.isAbsolute(wallpaper) || /^file:/i.test(wallpaper));
		if (localWallpaper) approvedProjectPaths.push(wallpaper);
		const exact = new Set<string>();
		for (const value of new Set(approvedProjectPaths)) {
			if (!value) continue;
			const file = normalizeVideoSourcePath(value);
			const target = file && (await fs.realpath(file).catch(() => null));
			// A missing optional track grants no access. It should not prevent inspecting
			// the remaining footage or silently authorize a file added at that path later.
			if (!target && value !== mediaSources.videoPath && value !== wallpaper) continue;
			if (
				!target ||
				!roots.some((root) => root && isPathInsideDirectory(target, root)) ||
				!isSupportedLocalMediaPath(target)
			) {
				return {
					success: false,
					canceled: false,
					message: "Open this project in Recordly to approve external media.",
				};
			}
			exact.add(value);
			exact.add(target);
		}
		approvedProjectPaths = [...exact];
		for (const value of exact) relinked.add(value);
	}
	if (!isCurrent()) return { success: false, canceled: true };
	await rememberRecentProject(normalizedPath);
	if (
		(await replaceApprovedSessionLocalReadPaths(approvedProjectPaths, isCurrent, relinked)) ===
			false ||
		!isCurrent()
	)
		return { success: false, canceled: true };

	setCurrentProjectPath(normalizedPath);
	setCurrentVideoPath(mediaSources.videoPath);
	setCurrentRecordingSession({
		videoPath: mediaSources.videoPath,
		webcamPath: mediaSources.webcamPath,
		timeOffsetMs: 0,
	} as RecordingSessionData);

	return {
		success: true,
		path: normalizedPath,
		project,
		recovered,
	};
}

export function isTrustedProjectPath(filePath?: string | null): boolean {
	if (!filePath || !currentProjectPath) return false;
	return normalizePath(filePath) === normalizePath(currentProjectPath);
}
