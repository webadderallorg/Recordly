import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isLoadableProjectData } from "../../../src/shared/projectVersion";
import { checkpointScopePath } from "../../agentCheckpointScope";
import {
	createProjectFileExclusively,
	getProjectBackupPaths,
	queueProjectWrite,
} from "./atomicSave";
import { withProjectAccess } from "./projectAccess";
import { publishProjectCopy } from "./recentMetadata";

async function exists(file: string) {
	try {
		await fs.lstat(file);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

// Caller verifies library membership. Keep relative media paths valid by copying
// the saved document beside its source. Never switch the active editor session.
export async function duplicateLibraryProject(source: string) {
	return withProjectAccess("open", source, async () => {
		const contents = await queueProjectWrite(source, async () => {
			if (!(await fs.lstat(source)).isFile()) throw Error("Expected a project file");
			const data = JSON.parse((await fs.readFile(source, "utf8")).replace(/^\uFEFF/, ""));
			if (!isLoadableProjectData(data)) throw Error("Invalid project file format");
			return JSON.stringify({ ...data, projectId: randomUUID() }, null, 2);
		});
		const { dir, name, ext } = path.parse(source);
		for (let index = 1; index <= 1000; index++) {
			const target = path.join(dir, `${name} copy${index === 1 ? "" : ` ${index}`}${ext}`);
			if (await exists(target)) continue;
			const created = await withProjectAccess("rename", target, async () => {
				// A deleted document can still own recovery generations and checkpoints.
				for (const file of [
					...(await getProjectBackupPaths(target)),
					await checkpointScopePath(target),
				]) {
					if (await exists(file)) return false;
				}
				try {
					await createProjectFileExclusively(target, contents);
					publishProjectCopy(target);
					return true;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
					throw error;
				}
			});
			if (created) return target;
		}
		throw Error("Choose a shorter project name or rename existing copies");
	});
}
