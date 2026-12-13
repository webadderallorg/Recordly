import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { shell } from "electron";
import { currentProjectPath } from "./ipc/state";

export async function trashAgentProject(
	library: string,
	request: { name: string; revision: string; confirm: boolean },
) {
	if (
		request.confirm !== true ||
		typeof request.name !== "string" ||
		!/^(?!\.)[^/\\:\p{Cc}]+\.recordly$/iu.test(request.name)
	)
		throw Error("Confirm a single project filename.");
	const project = path.join(library, request.name);
	const file = await lstat(project);
	if (!file.isFile() || file.size > 32 * 1024 * 1024) throw Error("Invalid project file.");
	const digest = createHash("sha256")
		.update(await readFile(project))
		.digest("hex");
	if (digest !== request.revision)
		throw Error("The saved revision changed. Inspect the project again.");
	const active = currentProjectPath;
	if (active && (await realpath(active)) === (await realpath(project)))
		throw Error("Close the active project before moving it to Trash.");
	if (active !== currentProjectPath) throw Error("Project changed while checking the library.");
	await shell.trashItem(project);
	return { trashed: request.name, sourceMediaPreserved: true };
}
