import {
	closeSync,
	constants as fsConstants,
	fsyncSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { lock, lockSync } from "proper-lockfile";

/**
 * User-configurable storage locations.
 *
 * Recordly writes several kinds of files: exports, scratch data while encoding,
 * downloaded caption models and thumbnail caches. All of them used to live in
 * fixed OS locations, which forced users with a small system drive to move data
 * by hand. Recordings and projects already had their own setting, so this module
 * owns the remaining four locations and keeps the whole set in one file.
 *
 * Only the four keys below are stored here. `recordings` and `projects` stay
 * owned by `RECORDINGS_SETTINGS_FILE` so the existing safety rules around the
 * recordings library keep working unchanged; the UI reads both sources and
 * presents one list.
 */

export const STORAGE_LOCATION_KEYS = ["exports", "temp", "captionModels", "cache"] as const;

export type StorageLocationKey = (typeof STORAGE_LOCATION_KEYS)[number];

export type StorageLocationSetting = {
	/** Location in use; may be a default until the user picks a folder. */
	value: string;
	/** Fallback used when the key has no stored value. */
	fallback: string;
	/** True when the value comes from the stored settings file. */
	configured: boolean;
};

function storageFile() {
	return path.join(app.getPath("userData"), "storage-locations.json");
}

let loaded = false;
let stored: Partial<Record<StorageLocationKey, string>> = {};

export function isStorageLocationKey(value: unknown): value is StorageLocationKey {
	return (
		typeof value === "string" && (STORAGE_LOCATION_KEYS as readonly string[]).includes(value)
	);
}

/** Defaults mirror the OS locations Recordly relied on before this setting existed. */
export function getStorageLocationFallback(key: StorageLocationKey): string {
	switch (key) {
		case "exports":
			return app.getPath("downloads");
		case "temp":
			return app.getPath("temp");
		case "captionModels":
			return path.join(app.getPath("userData"), "captions");
		case "cache":
			return app.getPath("userData");
	}
}

function normalizeDirectory(candidate: string) {
	return path.resolve(candidate);
}

function readStore(strict = false): Partial<Record<StorageLocationKey, string>> {
	try {
		const parsed = JSON.parse(readFileSync(storageFile(), "utf-8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
			throw new Error("Invalid storage settings");
		const next: Partial<Record<StorageLocationKey, string>> = {};
		for (const key of STORAGE_LOCATION_KEYS) {
			const value = Reflect.get(parsed, key);
			if (typeof value === "string" && value.trim()) next[key] = normalizeDirectory(value);
		}
		return next;
	} catch (error) {
		// A missing file means defaults. On other read failures, keep the last usable settings.
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
			if (strict) throw error;
			console.error("Could not read storage locations:", error);
			return stored;
		}
		return {};
	}
}

/**
 * Writes atomically so a crash mid-write cannot leave the app pointing at a
 * half-written path list that would silently fall back to defaults.
 */
function writeStore(next: Partial<Record<StorageLocationKey, string>>) {
	const file = storageFile();
	const temporary = `${file}.${process.pid}.tmp`;
	const fd = openSync(temporary, "wx", 0o600);
	let closed = false;
	try {
		writeFileSync(fd, JSON.stringify(next, null, 2), "utf-8");
		fsyncSync(fd);
		closeSync(fd);
		closed = true;
		renameSync(temporary, file);
	} finally {
		if (!closed) {
			try {
				closeSync(fd);
			} catch {
				/* Preserve the original write failure. */
			}
		}
		try {
			unlinkSync(temporary);
		} catch {
			/* The rename may have consumed the temporary file. */
		}
	}
}

export function loadStorageLocations() {
	if (loaded) return;
	loaded = true;
	stored = readStore();
}

export function getStorageLocation(key: StorageLocationKey): string {
	loadStorageLocations();
	return stored[key] ?? getStorageLocationFallback(key);
}

/** Configured locations only; used to extend local-path read allowlists. */
export function getConfiguredStorageLocations(): string[] {
	loadStorageLocations();
	return STORAGE_LOCATION_KEYS.flatMap((key) => {
		const value = stored[key];
		return value ? [value] : [];
	});
}

export function describeStorageLocations(): Record<StorageLocationKey, StorageLocationSetting> {
	loadStorageLocations();
	const result = {} as Record<StorageLocationKey, StorageLocationSetting>;
	for (const key of STORAGE_LOCATION_KEYS) {
		const configured = stored[key];
		result[key] = {
			value: configured ?? getStorageLocationFallback(key),
			fallback: getStorageLocationFallback(key),
			configured: configured !== undefined,
		};
	}
	return result;
}

export type StorageLocationPatch = Partial<Record<StorageLocationKey, string | null>>;

export type StorageLocationUpdateResult = {
	values: Record<StorageLocationKey, StorageLocationSetting>;
	warnings: string[];
};

/** Validate the directory itself, including POSIX search permission needed to create files. */
export async function assertWritableDirectory(directory: string) {
	await fs.mkdir(directory, { recursive: true });
	await fs.access(directory, fsConstants.W_OK | fsConstants.X_OK);
}

// A separate profile lock lets unrelated settings saves proceed during long downloads.
function tryLockModelFolder() {
	try {
		return lockSync(`${storageFile()}.caption-models`, { realpath: false });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error;
		return undefined;
	}
}

let activeModelDownloads = 0;
let releaseModelFolder: (() => void) | undefined;

/** The model installer and the subsequent status check must agree on a folder. */
export async function withCaptionModelDownload<T>(install: () => Promise<T>): Promise<T> {
	if (!activeModelDownloads) {
		releaseModelFolder = tryLockModelFolder();
		if (!releaseModelFolder) {
			throw new Error(
				"Another Recordly instance is using the caption model folder. Try again shortly.",
			);
		}
	}
	activeModelDownloads++;
	try {
		if (activeModelDownloads === 1) {
			// A different instance may have changed the root since this one started.
			stored = readStore();
			loaded = true;
		}
		return await install();
	} finally {
		activeModelDownloads--;
		if (!activeModelDownloads) {
			const release = releaseModelFolder;
			releaseModelFolder = undefined;
			release?.();
		}
	}
}

export function getConfiguredCaptionModelsDir() {
	loadStorageLocations();
	return stored.captionModels;
}

/** Validate potentially slow paths before taking the shared settings lock. */
export async function updateStorageLocations(
	patch: StorageLocationPatch,
): Promise<StorageLocationUpdateResult> {
	const validated = new Map<StorageLocationKey, string | null>();
	const warnings: string[] = [];
	for (const key of STORAGE_LOCATION_KEYS) {
		if (!Object.keys(patch).includes(key)) continue;
		const requested = patch[key];
		const chosen = requested?.trim() ? normalizeDirectory(requested) : null;
		const candidate = chosen ?? getStorageLocationFallback(key);
		try {
			await assertWritableDirectory(candidate);
			validated.set(key, chosen);
		} catch (error) {
			warnings.push(`${key}: ${candidate} is not writable (${String(error)})`);
		}
	}

	const file = storageFile();
	await fs.mkdir(path.dirname(file), { recursive: true });
	const release = await lock(file, {
		realpath: false,
		retries: { retries: 6, minTimeout: 10, maxTimeout: 100 },
	});
	let releaseFolder: (() => void) | undefined;
	try {
		// Other instances share this profile. Merge only validated keys into the latest data.
		const next = readStore(true);
		if (validated.has("captionModels")) releaseFolder = tryLockModelFolder();
		if (validated.has("captionModels") && !releaseFolder) {
			validated.delete("captionModels");
			warnings.push(
				"Wait for caption model downloads to finish before changing the model folder.",
			);
		}
		for (const [key, value] of validated) {
			if (value === null) Reflect.deleteProperty(next, key);
			else next[key] = value;
		}
		if (validated.size) writeStore(next);
		// Older instances may write without the model lock. Merge their edits on
		// disk but keep this install and its status lookup on the same root.
		if (activeModelDownloads) {
			if (stored.captionModels === undefined) Reflect.deleteProperty(next, "captionModels");
			else next.captionModels = stored.captionModels;
		}
		stored = next;
		loaded = true;
		return { values: describeStorageLocations(), warnings };
	} finally {
		try {
			releaseFolder?.();
		} finally {
			await release();
		}
	}
}

export function resetStorageLocations(): Promise<StorageLocationUpdateResult> {
	return updateStorageLocations({ exports: null, temp: null, captionModels: null, cache: null });
}

// ── Convenience accessors used across the main process ────────────────────────

/** Scratch space for export sessions and intermediate encoders. */
export async function getTempStorageDir(): Promise<string> {
	const root = getStorageLocation("temp");
	// OS cleanup may remove the configured scratch folder between jobs.
	if (stored.temp) await fs.mkdir(root, { recursive: true, mode: 0o700 });
	return root;
}

/** Default folder for the export save dialog. */
export function getExportsDir(): string {
	return getStorageLocation("exports");
}

/** Root for downloaded caption models. Each model keeps its own subfolder. */
export function getCaptionModelsDir(): string {
	return getStorageLocation("captionModels");
}

/** Root for derived caches such as wallpaper and project thumbnails. */
export function getCacheDir(subdirectory?: string): string {
	const root = getStorageLocation("cache");
	return subdirectory ? path.join(root, subdirectory) : root;
}
