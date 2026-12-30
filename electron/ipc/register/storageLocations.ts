import fs from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { StorageFolder, StorageFolderId } from "../../../src/types/storageFolders";
import { RECORDINGS_DIR } from "../../appPaths";
import { nativeT } from "../../nativeI18n";
import {
	assertWritableDirectory,
	describeStorageLocations,
	getStorageLocation,
	isStorageLocationKey,
	resetStorageLocations,
	STORAGE_LOCATION_KEYS,
	type StorageLocationKey,
	updateStorageLocations,
} from "../../storageLocations";
import { isTrustedRenderer } from "../../trustedRenderer";
import { PROJECTS_DIRECTORY_NAME } from "../constants";
import { persistRecordingsDirectorySetting } from "../project/manager";
import { getDirectoryForDialog, getRecordingsDirPath } from "../utils";

/**
 * A single settings surface for every folder Recordly writes into.
 *
 * `recordings` and `projects` keep their existing persistence path: the
 * recordings settings file plus the runtime cache that the library and project
 * manager already validate against. `projects` is not a separate location - it
 * is the `Projects` folder inside the recordings folder, so picking a projects
 * folder moves its parent.
 *
 * The remaining keys (exports, temp, caption models, cache) are owned by
 * `storageLocations.ts`. Both halves are merged here so the renderer handles one
 * list and one "change folder" action.
 */

export const STORAGE_FOLDER_IDS = ["recordings", "projects", ...STORAGE_LOCATION_KEYS] as const;

export type { StorageFolder, StorageFolderId } from "../../../src/types/storageFolders";

export function isStorageFolderId(value: unknown): value is StorageFolderId {
	return typeof value === "string" && (STORAGE_FOLDER_IDS as readonly string[]).includes(value);
}

export async function listStorageFolders(): Promise<Record<StorageFolderId, StorageFolder>> {
	// A disconnected volume must not prevent listing or replacing its location.
	const recordingsDir = await getRecordingsDirPath();
	const projectsDir = path.join(recordingsDir, PROJECTS_DIRECTORY_NAME);
	// `describeStorageLocations` reports the same shape under `value`; map it to
	// the `path` field so the renderer sees one folder representation.
	const described = describeStorageLocations();
	const asFolder = (id: Exclude<StorageFolderId, "recordings" | "projects">): StorageFolder => ({
		id,
		path: described[id].value,
		fallback: described[id].fallback,
		configured: described[id].configured,
	});
	return {
		recordings: {
			id: "recordings",
			path: recordingsDir,
			fallback: RECORDINGS_DIR,
			configured: path.resolve(recordingsDir) !== path.resolve(RECORDINGS_DIR),
		},
		projects: {
			id: "projects",
			path: projectsDir,
			fallback: path.join(RECORDINGS_DIR, PROJECTS_DIRECTORY_NAME),
			configured: path.resolve(path.dirname(projectsDir)) !== path.resolve(RECORDINGS_DIR),
		},
		exports: asFolder("exports"),
		temp: asFolder("temp"),
		captionModels: asFolder("captionModels"),
		cache: asFolder("cache"),
	};
}

async function applyRecordingRoot(root: string) {
	await assertWritableDirectory(root);
	await assertWritableDirectory(path.join(root, PROJECTS_DIRECTORY_NAME));
	await persistRecordingsDirectorySetting(root);
}

async function resetResponse(warnings: string[]) {
	return {
		success: warnings.length === 0,
		error: warnings.length ? warnings.join("\n") : undefined,
		folders: await listStorageFolders(),
	};
}

async function applyFolderSelection(id: StorageFolderId, directory: string) {
	const resolved = path.resolve(directory);
	if (id === "projects") {
		// Never silently redirect the selection to a sibling folder.
		if (path.basename(resolved) !== PROJECTS_DIRECTORY_NAME)
			throw new Error(nativeT("chooseProjectsFolder", { name: PROJECTS_DIRECTORY_NAME }));
		await applyRecordingRoot(path.dirname(resolved));
		return;
	}
	if (id === "recordings") {
		await applyRecordingRoot(resolved);
		return;
	}
	// Windows promptToCreate can return a directory that does not exist yet.
	await fs.mkdir(resolved, { recursive: true, mode: 0o700 });
	// Pin the selected target for local media reads. A later alias change must
	// not silently grant access to a different directory.
	const result = await updateStorageLocations({ [id]: await fs.realpath(resolved) });
	if (result.warnings.length) throw new Error(result.warnings.join("; "));
}

export function registerStorageLocationHandlers() {
	const handle = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => {
		ipcMain.handle(channel, (event, ...args) => {
			if (!isTrustedRenderer(event)) return { success: false };
			return listener(event, ...args);
		});
	};

	handle("storage-locations:get", async () => {
		try {
			return { success: true, folders: await listStorageFolders() };
		} catch (error) {
			console.error("Could not read storage locations:", error);
			return { success: false, error: String(error) };
		}
	});

	handle("storage-locations:choose", async (event, id: unknown) => {
		if (!isStorageFolderId(id)) return { success: false, error: "Unknown storage location" };
		try {
			const folders = await listStorageFolders();
			const options: Electron.OpenDialogOptions = {
				title:
					id === "projects"
						? nativeT("chooseProjectsFolder", { name: PROJECTS_DIRECTORY_NAME })
						: nativeT("chooseFolder"),
				defaultPath: await getDirectoryForDialog(folders[id].path),
				properties: ["openDirectory", "createDirectory", "promptToCreate"],
			};
			const window = BrowserWindow.fromWebContents(event.sender);
			const result = window
				? await dialog.showOpenDialog(window, options)
				: await dialog.showOpenDialog(options);
			if (result.canceled || !result.filePaths.length)
				return { success: true, canceled: true, folders };

			const selected = path.resolve(result.filePaths[0]);
			await applyFolderSelection(id, selected);
			const updated = await listStorageFolders();
			return { success: true, path: updated[id].path, folders: updated };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});

	handle("storage-locations:open", async (_, id: unknown) => {
		if (!isStorageFolderId(id)) return { success: false, error: "Unknown storage location" };
		try {
			const folders = await listStorageFolders();
			await fs.mkdir(folders[id].path, { recursive: true });
			const message = await shell.openPath(folders[id].path);
			return message ? { success: false, error: message } : { success: true, folders };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});

	handle("storage-locations:reset", async (_, id: unknown) => {
		if (!isStorageFolderId(id)) return { success: false, error: "Unknown storage location" };
		try {
			if (id === "recordings" || id === "projects") {
				await applyRecordingRoot(RECORDINGS_DIR);
			} else if (isStorageLocationKey(id)) {
				const { warnings } = await updateStorageLocations({ [id]: null });
				return await resetResponse(warnings);
			}
			return { success: true, folders: await listStorageFolders() };
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});

	handle("storage-locations:reset-all", async () => {
		try {
			const { warnings } = await resetStorageLocations();
			try {
				await applyRecordingRoot(RECORDINGS_DIR);
			} catch (error) {
				warnings.push(String(error));
			}
			return await resetResponse(warnings);
		} catch (error) {
			return { success: false, error: String(error) };
		}
	});
}

/** Kept exported so other modules can resolve a location without re-reading. */
export { getStorageLocation };
export type { StorageLocationKey };
