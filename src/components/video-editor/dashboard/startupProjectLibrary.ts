type Library = Awaited<ReturnType<Window["electronAPI"]["listProjectFiles"]>>;

// Start disk I/O in parallel with importing the standalone Home UI. The
// first mounted Home consumes exactly this request; retries are always fresh.
let prefetched: Promise<Library> | undefined;
export function prefetchHomeProjectLibrary() {
	prefetched ??= Promise.resolve().then(() => window.electronAPI.listProjectFiles());
	void prefetched.catch(() => undefined);
}
export function readStartupProjectLibrary(): Promise<Library> {
	const result = prefetched;
	prefetched = undefined;
	return result ?? window.electronAPI.listProjectFiles();
}
