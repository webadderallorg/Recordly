import fs from "node:fs/promises";
import path from "node:path";
import { shell } from "electron";
import type { RecordingLibraryEntry } from "../../../src/types/recordingLibrary";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";
import { rememberApprovedLocalReadPath } from "../project/manager";
import { getRecordingsDir } from "../utils";
import { stripFileExtension } from "./discardFiles";

let mutation = Promise.resolve();
const undoBatches = new Map<string, { bundle: string; files: string[] }>();
const isRecording = (name: string) =>
	/\.(mp4|mov|webm|mkv|m4v)$/i.test(name) && !/[.-]webcam[.-]/i.test(name);
const batchKey = (paths: string[]) => JSON.stringify([...new Set(paths)].sort());

/** Trash only the selected source files, without also removing companion tracks. */
export function trashRecordingSources(
	paths: unknown,
	discardTake?: string,
	canDiscard?: () => boolean,
) {
	const task = mutation.then(async () => {
		if (
			!Array.isArray(paths) ||
			!paths.length ||
			paths.length > 500 ||
			paths.some((value) => typeof value !== "string")
		)
			throw new Error("Invalid source file selection");
		const root = await fs.realpath(await getRecordingsDir());
		const selected = [...new Set(paths as string[])];
		// Validate the entire selection before moving anything. Never follow symlinks.
		for (const file of selected) {
			if (
				path.dirname(file) !== root ||
				!/\.(mp4|mov|webm|mkv|m4v|wav|m4a|mp3|ogg|flac)$/i.test(file) ||
				!(await fs.lstat(file)).isFile()
			)
				throw new Error(
					"Source file is outside the recordings library or is not a regular media file",
				);
		}
		const deleted: string[] = [];
		const errors: string[] = [];
		for (const file of selected) {
			try {
				// Recheck after queueing and validation, immediately before each OS move.
				if (canDiscard && !canDiscard()) {
					errors.push("The active recording changed.");
					break;
				}
				await shell.trashItem(file);
				deleted.push(file);
			} catch {
				errors.push(`Could not move ${path.basename(file)} to Trash`);
			}
		}
		// Timing metadata belongs only to the corresponding audio track.
		// Never remove it when the track was protected or its move failed.
		if (discardTake) {
			const base = stripFileExtension(discardTake);
			for (const file of deleted) {
				if (file !== base + ".mic.wav" && file !== base + ".system.wav") continue;
				const metadata = file + ".json";
				try {
					const stat = await fs.lstat(metadata).catch((error) => {
						if (error.code === "ENOENT") return null;
						throw error;
					});
					if (!stat) continue;
					if (!stat.isFile()) throw new Error("Invalid recording metadata");
					await shell.trashItem(metadata);
				} catch {
					errors.push(`Could not move ${path.basename(metadata)} to Trash`);
				}
			}
		}
		return { deleted, errors };
	});
	mutation = task.then(
		() => undefined,
		() => undefined,
	);
	return task;
}

// Resolve aliases of the library directory, never a symlink in place of the take.
export async function resolveRecordingTake(file: string): Promise<string | null> {
	try {
		if (typeof file !== "string" || !path.isAbsolute(file)) return null;
		const name = path.basename(file);
		if (!name.startsWith("recording-") || !isRecording(name)) return null;
		const root = await fs.realpath(await getRecordingsDir());
		if ((await fs.realpath(path.dirname(file))) !== root) return null;
		const candidate = path.join(root, name);
		const stat = await fs.lstat(candidate);
		if (!stat.isFile() || !stat.size) return null;
		const resolved = await fs.realpath(candidate);
		return path.dirname(resolved) === root ? resolved : null;
	} catch {
		return null;
	}
}

export function listRecordings(includeSources = false): Promise<RecordingLibraryEntry[]> {
	const task = mutation.then(async () => {
		const root = await fs.realpath(await getRecordingsDir());
		const server = getMediaServerBaseUrl();
		if (!server) throw new Error("Media server is not ready. Try again.");
		const entries = await fs.readdir(root, { withFileTypes: true });
		for (const entry of entries) {
			const staged = path.join(root, entry.name);
			if (
				entry.isDirectory() &&
				/^\.recordly-trash-[A-Za-z0-9]{6}$/.test(entry.name) &&
				![...undoBatches.values()].some((batch) => batch.bundle === staged)
			) {
				await shell.trashItem(staged);
			}
		}
		const result: RecordingLibraryEntry[] = [];
		for (const entry of entries) {
			if (
				!entry.isFile() ||
				!(includeSources
					? /\.(mp4|mov|webm|mkv|m4v|wav|m4a|mp3|ogg|flac)$/i.test(entry.name)
					: isRecording(entry.name))
			)
				continue;
			const filePath = path.join(root, entry.name);
			const stat = await fs.stat(filePath);
			if (!stat.size) continue;
			await rememberApprovedLocalReadPath(filePath);
			result.push({
				path: filePath,
				name: entry.name,
				bytes: stat.size,
				createdAt: stat.mtimeMs,
				fileCreatedAt: stat.birthtimeMs > 0 ? stat.birthtimeMs : undefined,
				url: buildMediaUrl(server, filePath),
			});
		}
		return result.sort((a, b) => b.createdAt - a.createdAt);
	});
	mutation = task.then(
		() => undefined,
		() => undefined,
	);
	return task;
}

// Only capture sidecars belonging to this exact recording, never adjacent recordings or projects.
function belongsToRecording(name: string, video: string) {
	const stem = stripFileExtension(video);
	return (
		name === video ||
		name === `${video}.cursor.json` ||
		(name.startsWith(`${stem}.`) &&
			/\.(?:system|mic|microphone|audio|webcam)\.(?:wav|webm|mp4|m4a)(?:\.json)?$/i.test(
				name,
			)) ||
		name === `${stem}.recordly-session.json` ||
		name === `${stem}.recording-session.json` ||
		(name.startsWith(`${stem}-webcam.`) && /\.(?:mp4|webm|mov|mkv|avi)$/i.test(name))
	);
}

/** Stage a bundle by rename for Undo; the next removal or app exit sends it to Trash. */
export function setRecordingsRemoved(
	paths: string[],
	removed: boolean,
	isProtected?: (file: string) => boolean,
): Promise<void> {
	const task = mutation.then(async () => {
		if (
			typeof removed !== "boolean" ||
			!Array.isArray(paths) ||
			!paths.length ||
			paths.some((value) => typeof value !== "string")
		)
			throw new Error("Invalid recording selection");
		const root = await fs.realpath(await getRecordingsDir());
		const selected = [...new Set(paths)];
		for (const candidate of selected) {
			if (path.dirname(candidate) !== root || !isRecording(path.basename(candidate)))
				throw new Error("Recording is outside the Videos library");
		}
		const key = batchKey(selected);
		if (!removed) {
			const batch = undoBatches.get(key);
			if (!batch)
				throw new Error(
					"This removal can no longer be undone. Restore the files from Trash.",
				);
			// Check every destination before restoring any file; never overwrite newer media.
			for (const file of batch.files) {
				if (
					await fs.lstat(file).then(
						() => true,
						(error) => {
							if (error.code === "ENOENT") return false;
							throw error;
						},
					)
				)
					throw new Error(
						"A file with this name already exists. Restore it from Trash instead.",
					);
			}
			const restored: string[] = [];
			try {
				for (const file of batch.files) {
					const staged = path.join(batch.bundle, path.basename(file));
					await linkOrCopyExclusive(staged, file);
					restored.push(file);
				}
			} catch (error) {
				await Promise.all(restored.map((file) => fs.unlink(file)));
				throw error;
			}
			undoBatches.delete(key);
			await fs.rm(batch.bundle, { recursive: true, force: true });
			return;
		}
		const available = await fs.readdir(root, { withFileTypes: true });
		for (const file of selected) {
			if (!available.some((entry) => entry.name === path.basename(file) && entry.isFile()))
				throw new Error("Recording is missing or is not a regular file");
		}
		const files = available
			.filter(
				(entry) =>
					entry.isFile() &&
					selected.some((file) => belongsToRecording(entry.name, path.basename(file))),
			)
			.map((entry) => path.join(root, entry.name));
		// Validate the exact bundle before staging any files, including separately referenced audio.
		if (isProtected && files.some(isProtected))
			throw Error(
				"A recording track is still used by a project, checkpoint or the current editor.",
			);
		await finishPendingTrash();
		const bundle = await fs.mkdtemp(path.join(root, ".recordly-trash-"));
		const moved: string[] = [];
		try {
			for (const file of files) {
				await fs.rename(file, path.join(bundle, path.basename(file)));
				moved.push(file);
			}
			undoBatches.set(key, { bundle, files });
		} catch (error) {
			for (const file of moved) await fs.rename(path.join(bundle, path.basename(file)), file);
			await fs.rmdir(bundle);
			throw error;
		}
	});
	mutation = task.catch(() => undefined);
	return task;
}

async function finishPendingTrash() {
	for (const [key, batch] of undoBatches) {
		await shell.trashItem(batch.bundle);
		undoBatches.delete(key);
	}
}
export function clearRecordingTrashUndo() {
	const task = mutation.then(finishPendingTrash);
	mutation = task.catch(() => undefined);
	return task;
}
