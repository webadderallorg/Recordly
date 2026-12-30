import path from "node:path";

// External copies cannot be discovered by scanning Projects/. Publish their names
// under the same access reservation that protects shared media from deletion.
const pendingCopies = new Set<string>();

export function publishProjectCopy(target: string, previous?: string) {
	if (previous) forgetPendingProjectCopy(previous);
	pendingCopies.add(path.resolve(target));
}

export function forgetPendingProjectCopy(target: string) {
	pendingCopies.delete(path.resolve(target));
}

export function pendingProjectCopies() {
	return [...pendingCopies];
}

/** Library history is secondary to a filesystem operation that already committed. */
export async function persistRecentMetadata(
	action: () => Promise<void>,
): Promise<string | undefined> {
	try {
		await action();
		return undefined;
	} catch (error) {
		const warning = `Project operation completed, but recent-project history could not be updated: ${String(error)}`;
		console.warn(warning);
		return warning;
	}
}
