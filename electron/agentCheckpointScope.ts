import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckpointRequest } from "../src/shared/editorAgent";
import { checkpoint } from "./agentCheckpoints";
import { getProjectBackupPath, queueProjectWrite } from "./ipc/project/atomicSave";

// Only Recordly library renames move this private sidecar. A filesystem
// copy can keep the document ID but must never inherit its restore targets.
export async function checkpointScopePath(file: string) {
	return (await getProjectBackupPath(file)) + ".checkpoint-id";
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

export function createProjectCheckpoints(dir: string) {
	// A rename can happen between staging an edit and its final decision.
	const attempts = new Map<string, string>();
	return async (request: CheckpointRequest) => {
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
		const result = await checkpoint(dir, { ...request, project });
		if (attempt) {
			if (request.op === "save") attempts.set(attempt, project);
			else attempts.delete(attempt);
		}
		return result;
	};
}
