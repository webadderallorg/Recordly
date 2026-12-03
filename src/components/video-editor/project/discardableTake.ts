/** True for an auto-named take (`recording-*`) in any path or file-URL form; the main process re-checks. */
export function isDiscardableTake(sourcePath: string | null | undefined) {
	return /(^|[\\/])recording-[^\\/]*$/.test(sourcePath ?? "");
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
