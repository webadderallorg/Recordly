/** True for an auto-named take (`recording-*`) in any path or file-URL form; the main process re-checks. */
export function isDiscardableTake(sourcePath: string | null | undefined) {
	return /(^|[\\/])recording-[^\\/]*$/.test(sourcePath ?? "");
}

const fileName = (file: string) => file.split(/[\\/]/).pop() ?? file;

/** True when the take itself reached the Trash. Take names are timestamped, so the name is enough. */
export function isTakeTrashed(sourcesDeleted: string[] | undefined, recordingPath: string) {
	return (sourcesDeleted ?? []).some((file) => fileName(file) === fileName(recordingPath));
}

/**
 * "complete" only when the project left and no source was kept or failed. "partial" means the
 * project left but a take or companion file is still on disk. "failed" means the project stayed.
 */
export function discardOutcome(
	result: { deleted: string[]; errors: string[]; sourcesKept?: string[] },
	projectFile: string,
): "complete" | "partial" | "failed" {
	if (!result.deleted.includes(projectFile)) return "failed";
	return result.errors.length || result.sourcesKept?.length ? "partial" : "complete";
}
