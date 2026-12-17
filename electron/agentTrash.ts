import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { shell } from "electron";
import { queueProjectWrite } from "./ipc/project/atomicSave";
import { withProjectAccess } from "./ipc/project/projectAccess";
import { currentProjectPath } from "./ipc/state";

export async function trashAgentProject(
	library: string,
	request: { name: string; revision: string; confirm: boolean },
	isAuthorized = () => true,
) {
	if (
		request.confirm !== true ||
		typeof request.name !== "string" ||
		!/^(?!\.)[^/\\:\p{Cc}]+\.recordly$/iu.test(request.name)
	)
		throw Error("Confirm a single project filename.");
	const project = path.join(library, request.name);
	return withProjectAccess("trash", () =>
		queueProjectWrite(project, async () => {
			const file = await lstat(project);
			if (!file.isFile() || file.size > 32 * 1024 * 1024)
				throw Error("Invalid project file.");
			const digest = createHash("sha256")
				.update(await readFile(project))
				.digest("hex");
			if (digest !== request.revision)
				throw Error("The saved revision changed. Inspect the project again.");
			const active = currentProjectPath;
			if (active) {
				if (path.resolve(active) === path.resolve(project))
					throw Error("Close the active project before moving it to Trash.");
				const resolved = await realpath(active).catch((error: NodeJS.ErrnoException) => {
					if (error.code !== "ENOENT") throw error;
					return null;
				});
				if (resolved === (await realpath(project)))
					throw Error("Close the active project before moving it to Trash.");
			}
			if (active !== currentProjectPath)
				throw Error("Project changed while checking the library.");
			if (!isAuthorized()) throw Error("Access revoked");
			await shell.trashItem(project);
			return { trashed: request.name, sourceMediaPreserved: true };
		}),
	);
}
