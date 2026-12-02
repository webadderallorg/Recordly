/** True for an auto-named take (`recording-*`) in any path or file-URL form; the main process re-checks. */
export function isDiscardableTake(sourcePath: string | null | undefined) {
	return /(^|[\\/])recording-[^\\/]*$/.test(sourcePath ?? "");
}
