import { fromFileUrl } from "../projectMediaPaths";

/** True for an auto-named take (`recording-*`) in any path or file-URL form; the main process re-checks. */
export function isDiscardableTake(sourcePath: string | null | undefined) {
	return /(^|[\\/])recording-[^\\/]*$/.test(sourcePath ?? "");
}

function normalizedPath(file: string) {
	return fromFileUrl(file).replace(/\\/g, "/");
}

/** Match the full source path. Imports can have the same name as a library recording. */
export function isTakeTrashed(sourcesDeleted: string[] | undefined, recordingPath: string) {
	const take = normalizedPath(recordingPath);
	return Boolean(take && sourcesDeleted?.some((file) => normalizedPath(file) === take));
}

export function isLibraryTake(source: string, entries: readonly { path: string }[]) {
	const take = normalizedPath(source);
	return isDiscardableTake(take) && entries.some((entry) => normalizedPath(entry.path) === take);
}

/**
 * "complete" requires confirmed deletion of both the project and the take. "partial" means the
 * project left but a take or companion file is still on disk. "failed" means the project stayed.
 */
export function discardOutcome(
	result: { deleted: string[]; errors: string[]; sourcesKept?: string[] },
	projectFile: string,
	takeGone: boolean,
): "complete" | "partial" | "failed" {
	if (!result.deleted.includes(projectFile)) return "failed";
	return !takeGone || result.errors.length || result.sourcesKept?.length ? "partial" : "complete";
}
