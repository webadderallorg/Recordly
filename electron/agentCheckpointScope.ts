import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckpointRequest } from "../src/shared/editorAgent";
import { type CheckpointMedia, checkpoint, checkpointSnapshots } from "./agentCheckpoints";
import { getProjectBackupPath, queueProjectWrite } from "./ipc/project/atomicSave";

// Only Recordly renames move this private sidecar. A filesystem
// copy can keep the document ID but must never inherit its restore targets.
export async function checkpointScopePath(file: string) {
	return (await getProjectBackupPath(file)) + ".checkpoint-id";
}

// The new primary is already saved. Preserve the source on a sidecar conflict,
// and roll back the identity transfer if the old primary cannot be removed.
export async function finishNamedRename(source: string, target: string, current: () => boolean) {
	return queueProjectWrite(source, async () => {
		const from = await checkpointScopePath(source);
		const to = await checkpointScopePath(target);
		if (!current()) return false;
		// Both keys live in the same managed recovery directory. A single rename
		// leaves exactly one owner even if the process exits before primary cleanup.
		let moved = false;
		if (from !== to) {
			const exists = async (file: string) =>
				lstat(file).catch((error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return null;
					throw error;
				});
			const [original, destination] = await Promise.all([exists(from), exists(to)]);
			if (destination) throw Error("The destination already owns checkpoint history.");
			if (original) {
				if (!original.isFile()) throw Error("Invalid checkpoint identity");
				if (!current()) return false;
				await rename(from, to);
				moved = true;
			}
		}
		if (!current()) {
			if (moved) await rename(to, from);
			return false;
		}
		try {
			await unlink(source);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				if (moved) await rename(to, from);
				throw error;
			}
		}
		return true;
	});
}

async function resolveScope(file: string, id: string, create: boolean) {
	return queueProjectWrite(file, async () => {
		const location = await checkpointScopePath(file);
		let scope: string;
		try {
			scope = await readFile(location, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw error;
			scope = randomUUID();
			await mkdir(path.dirname(location), { recursive: true, mode: 0o700 });
			const temporary = location + "." + scope + ".tmp";
			try {
				await writeFile(temporary, scope, { flag: "wx", mode: 0o600 });
				await link(temporary, location);
			} finally {
				await rm(temporary, { force: true });
			}
		}
		if (!/^[a-f0-9-]{36}$/.test(scope)) throw Error("Invalid checkpoint identity");
		return JSON.stringify([scope, id]);
	});
}

export async function* projectCheckpointSnapshots(dir: string, file: string, id: string) {
	let project: string;
	try {
		project = await resolveScope(file, id, false);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	yield* checkpointSnapshots(dir, project);
}

export function createProjectCheckpoints(dir: string) {
	// A rename can happen between staging an edit and its final decision.
	const attempts = new Map<string, string>();
	return async (request: CheckpointRequest, media?: CheckpointMedia) => {
		const pair = JSON.parse(request.project);
		if (
			!Array.isArray(pair) ||
			typeof pair[0] !== "string" ||
			!path.isAbsolute(pair[0]) ||
			typeof pair[1] !== "string" ||
			!pair[1]
		)
			throw Error("Save this project before using checkpoints.");
		const attempt =
			"attemptId" in request && request.attemptId
				? JSON.stringify([request.project, request.attemptId])
				: undefined;
		let project = attempt ? attempts.get(attempt) : undefined;
		if (!project) {
			try {
				project = await resolveScope(pair[0], pair[1], request.op === "save");
			} catch (error) {
				if (request.op === "list" && (error as NodeJS.ErrnoException).code === "ENOENT")
					return [];
				throw error;
			}
		}
		if ("currentPath" in request && request.currentPath) {
			const file = request.currentPath;
			if (!path.isAbsolute(file)) return false;
			try {
				if ((await resolveScope(file, pair[1], false)) !== project) return false;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
				throw error;
			}
		}
		const result = await checkpoint(dir, { ...request, project }, media);
		if (attempt) {
			if (request.op === "save") attempts.set(attempt, project);
			else attempts.delete(attempt);
		}
		return result;
	};
}
