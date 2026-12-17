import { realpath } from "node:fs/promises";
import { boundedProjectIdentity, getProjectStorageKey } from "./atomicSave";

// Include the full open handoff, even recovery from a missing primary.
// Resolve leaf aliases while present and keep the same key after Trash.
const access = new Map<string, { opening: number; trashing: boolean }>();
export async function withProjectAccess<T>(
	operation: "open" | "trash",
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
	const state = access.get(key) ?? { opening: 0, trashing: false };
	if (state.trashing || (operation === "trash" && state.opening))
		throw Error("Project library busy. Try again.");
	if (operation === "trash") state.trashing = true;
	else state.opening++;
	access.set(key, state);
	try {
		return await run();
	} finally {
		if (operation === "trash") state.trashing = false;
		else state.opening--;
		if (!state.trashing && !state.opening) access.delete(key);
	}
}
