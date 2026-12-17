import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { shell } from "electron";
import { queueProjectWrite } from "./ipc/project/atomicSave";
import { withProjectAccess } from "./ipc/project/projectAccess";
import { currentProjectPath } from "./ipc/state";

export function isAgentProjectName(name: unknown): name is string {
	return typeof name === "string" && /^[^/\\:\p{Cc}]+\.recordly$/iu.test(name);
}

export async function trashAgentProject(
	library: string,
	request: { name: string; revision: string; confirm: boolean },
	isAuthorized = () => true,
) {
	if (request.confirm !== true || !isAgentProjectName(request.name))
		throw Error("Confirm a single project filename.");
	const project = path.join(library, request.name);
	return withProjectAccess("trash", () =>
		queueProjectWrite(project, async () => {
			const entry = await lstat(project, { bigint: true });
			if (!entry.isFile() || entry.size > 32 * 1024 * 1024)
				throw Error("Invalid project file.");
			const handle = await open(
				project,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				const file = await handle.stat({ bigint: true });
				if (
					!file.isFile() ||
					file.ino !== entry.ino ||
					file.dev !== entry.dev ||
					file.size !== entry.size
				)
					throw Error("Project replaced. Inspect the project again.");
				const digest = createHash("sha256")
					.update(await handle.readFile())
					.digest("hex");
				if (digest !== request.revision)
					throw Error("The saved revision changed. Inspect the project again.");
				const active = currentProjectPath;
				if (active) {
					if (path.resolve(active) === path.resolve(project))
						throw Error("Close the active project before moving it to Trash.");
					const resolved = await realpath(active).catch(
						(error: NodeJS.ErrnoException) => {
							if (error.code !== "ENOENT") throw error;
							return null;
						},
					);
					if (resolved === (await realpath(project)))
						throw Error("Close the active project before moving it to Trash.");
				}
				// Native Trash takes a path and uses it for Put Back. Recheck the
				// open file identity immediately before dispatch instead of moving
				// the project to a temporary name that would break restoration.
				const current = await lstat(project, { bigint: true });
				if (
					!current.isFile() ||
					current.dev !== file.dev ||
					current.ino !== file.ino ||
					current.size !== file.size ||
					current.ctimeNs !== file.ctimeNs ||
					current.mtimeNs !== file.mtimeNs
				)
					throw Error("Project replaced. Inspect the project again.");
				if (active !== currentProjectPath)
					throw Error("Project changed while checking the library.");
				if (!isAuthorized()) throw Error("Access revoked");
				await shell.trashItem(project);
				return { trashed: request.name, sourceMediaPreserved: true };
			} finally {
				await handle.close();
			}
		}),
	);
}
