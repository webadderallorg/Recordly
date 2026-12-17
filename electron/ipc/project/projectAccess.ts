import { realpath } from "node:fs/promises";
import { boundedProjectIdentity, getProjectStorageKey } from "./atomicSave";

// Include the full open handoff, even recovery from a missing primary.
// Resolve leaf aliases while present and keep the same key after Trash.
const access = new Map<string, { opening: number; exclusive: boolean }>();
export async function withProjectAccess<T>(
	operation: "open" | "trash" | "rename",
	file: string,
	run: () => Promise<T>,
) {
	const key = await boundedProjectIdentity(
		realpath(file)
			.catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
				return file;
			})
			.then(getProjectStorageKey),
	);
	const state = access.get(key) ?? { opening: 0, exclusive: false };
	if (state.exclusive || (operation !== "open" && state.opening))
		throw Error("Project library busy. Try again.");
	if (operation !== "open") state.exclusive = true;
	else state.opening++;
	access.set(key, state);
	try {
		return await run();
	} finally {
		if (operation !== "open") state.exclusive = false;
		else state.opening--;
		if (!state.exclusive && !state.opening) access.delete(key);
	}
}
