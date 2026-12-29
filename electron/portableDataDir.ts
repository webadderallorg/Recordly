import { randomBytes } from "node:crypto";
import {
	accessSync,
	constants,
	mkdirSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

/** Folder name beside a portable copy. Relative, so the USB stick can move. */
export const PORTABLE_DATA_DIR_NAME = "data";

export type PortableDataPaths = {
	userData: string;
	sessionData: string;
	cache: string;
	logs: string;
	crashDumps: string;
};

export type PortableDataInput = {
	/** electron-builder portable target sets this to the folder the user launched. */
	portableExecutableDir?: string;
	/** Unpacked ZIP and dir builds have no env var. Their exe folder is the launch folder. */
	executablePath?: string;
	platform?: NodeJS.Platform;
	packaged?: boolean;
	windowsStore?: boolean;
	devServer?: boolean;
	/** True when a probe file can be created in the candidate folder. */
	canWrite?: (directory: string) => boolean;
	/** Present only in an unpacked Windows ZIP. Installed copies do not ship it. */
	markerExists?: (markerPath: string) => boolean;
};

function hasValue(value: string | undefined): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

/** Name of the empty file the Windows ZIP ships next to Recordly.exe. */
export const PORTABLE_MARKER_NAME = "recordly-portable.txt";

/**
 * The unpacked ZIP from #886 ships a marker beside Recordly.exe.
 * An installed copy, including one the user put in a custom folder, does not.
 * Marked copies under Program Files still go through the writability probe.
 */
export function isExtractedWindowsApp(
	executablePath: string,
	markerExists: (markerPath: string) => boolean = existsFile,
) {
	const folder = path.resolve(path.dirname(executablePath));
	const base = path.basename(executablePath);
	if (!/^recordly\.exe$/i.test(base)) return false;
	return markerExists(path.join(folder, PORTABLE_MARKER_NAME));
}

/** The folder a portable copy should own, or null when this launch is not portable. */
export function resolvePortableDataDir(input: PortableDataInput): string | null {
	if (input.devServer || input.windowsStore) return null;
	if (input.platform !== "win32" || input.packaged === false) return null;

	const explicit = input.portableExecutableDir?.trim();
	const extracted =
		!explicit &&
		input.executablePath &&
		isExtractedWindowsApp(input.executablePath, input.markerExists)
			? path.dirname(input.executablePath)
			: undefined;
	const root = explicit || extracted;
	if (!hasValue(root)) return null;

	const directory = path.resolve(root, PORTABLE_DATA_DIR_NAME);
	const canWrite = input.canWrite ?? canWriteDirectory;
	if (!canWrite(directory)) return null;
	return directory;
}

export function portableDataPaths(directory: string): PortableDataPaths {
	const root = path.resolve(directory);
	return {
		userData: root,
		sessionData: path.join(root, "session"),
		cache: path.join(root, "Cache"),
		logs: path.join(root, "logs"),
		crashDumps: path.join(root, "Crashpad"),
	};
}

function existsFile(filePath: string) {
	try {
		accessSync(filePath, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

function tryRemoveFile(filePath: string) {
	try {
		rmSync(filePath, { force: true });
	} catch {
		// Best-effort cleanup; never abort startup from a fallback probe.
	}
}

function tryRemoveEmptyDir(directory: string) {
	try {
		rmdirSync(directory);
	} catch {
		// Another launch wrote into the folder, or deletion is denied.
	}
}

function ensureDirectory(directory: string, created: string[]) {
	const target = path.resolve(directory);
	try {
		mkdirSync(target);
		created.push(target);
		return;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EEXIST") {
			if (!statSync(target).isDirectory()) throw error;
			return;
		}
		if (code !== "ENOENT") throw error;
		const parent = path.dirname(target);
		if (parent === target) throw error;
		ensureDirectory(parent, created);
		try {
			mkdirSync(target);
			created.push(target);
		} catch (retryError) {
			if ((retryError as NodeJS.ErrnoException).code === "EEXIST") {
				if (!statSync(target).isDirectory()) throw retryError;
				return;
			}
			throw retryError;
		}
	}
}

function probeWritableDirectory(directory: string) {
	const probeFile = path.join(directory, `.write-probe-${randomBytes(8).toString("hex")}`);
	try {
		writeFileSync(probeFile, "", { flag: "wx" });
	} catch (error) {
		tryRemoveFile(probeFile);
		throw error;
	}
	tryRemoveFile(probeFile);
}

function canWriteDirectory(directory: string) {
	const created: string[] = [];
	const sessionDir = portableDataPaths(directory).sessionData;
	try {
		ensureDirectory(directory, created);
		probeWritableDirectory(directory);
		ensureDirectory(sessionDir, created);
		probeWritableDirectory(sessionDir);
		return true;
	} catch {
		// Only remove empty folders that this probe created, deepest first;
		// another launch may have populated them.
		for (let i = created.length - 1; i >= 0; i--) {
			tryRemoveEmptyDir(created[i]);
		}
		return false;
	}
}
