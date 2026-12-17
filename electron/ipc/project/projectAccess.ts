// Recovery can load a backup even after the primary has moved. Keep interactive
// loads and native Trash mutually exclusive until the entire handoff finishes,
// including media approval. Saves still use the per-project write queue.
let opening = 0;
let trashing = false;
export async function withProjectAccess<T>(operation: "open" | "trash", run: () => Promise<T>) {
	if (trashing || (operation === "trash" && opening))
		throw Error("Project library busy. Try again.");
	if (operation === "trash") trashing = true;
	else opening++;
	try {
		return await run();
	} finally {
		if (operation === "trash") trashing = false;
		else opening--;
	}
}
