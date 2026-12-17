import { createHash, randomUUID } from "node:crypto";
import { access, link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckpointRequest } from "../src/shared/editorAgent";

// Reserve the review ID before publishing. A disconnected caller can still be
// completing its write when a retry arrives, so serialize publication and cleanup.
const writes = new Map<string, Promise<unknown>>();
const pendingCleanup = new Set<string>();

async function removePublishedCandidate(file: string) {
	try {
		await rm(file, { force: true });
		pendingCleanup.delete(file);
	} catch (error) {
		// Publication already succeeded. Only retry unlinking this attempt's
		// private name, never the accepted checkpoint or the edit.
		pendingCleanup.add(file);
		console.warn("Could not remove the published checkpoint candidate", error);
	}
}

export async function checkpoint(dir: string, request: CheckpointRequest) {
	if (request.op === "list" || request.op === "restore" || !request.reviewId)
		return runCheckpoint(dir, request);
	const key = JSON.stringify([dir, request.project, request.reviewId]);
	const previous = writes.get(key) ?? Promise.resolve();
	const write = previous.catch(() => undefined).then(() => runCheckpoint(dir, request));
	writes.set(key, write);
	try {
		return await write;
	} finally {
		if (writes.get(key) === write) writes.delete(key);
	}
}

async function runCheckpoint(dir: string, request: CheckpointRequest) {
	const key = createHash("sha256").update(request.project).digest("hex");
	const folder = path.join(dir, "checkpoints", key);
	for (const file of [...pendingCleanup]) {
		if (path.dirname(file) === folder) await removePublishedCandidate(file);
	}
	if (request.op === "list" || request.op === "save")
		await mkdir(folder, { recursive: true, mode: 0o700 });
	if (request.op === "list") {
		const files = await readdir(folder);
		const entries = [];
		for (const file of files.filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))) {
			try {
				const { label, createdAt, reviewId } = JSON.parse(
					await readFile(path.join(folder, file), "utf8"),
				);
				entries.push({ checkpointId: file.slice(0, -5), label, createdAt, reviewId });
			} catch {
				continue;
			}
		}
		return entries.sort((a, b) => b.createdAt - a.createdAt);
	}
	if (request.op === "restore") {
		if (!/^[a-f0-9-]{36}$/.test(request.id)) throw Error("Invalid checkpoint");
		return JSON.parse(await readFile(path.join(folder, request.id + ".json"), "utf8")).snapshot;
	}
	if (request.op === "discard_attempt" || request.op === "accept_attempt") {
		if (!/^[a-f0-9-]{36}$/.test(request.reviewId) || !/^[a-f0-9-]{36}$/.test(request.attemptId))
			throw Error("Invalid review attempt");
		const file = path.join(folder, request.reviewId + ".json");
		const pending = file + "." + request.attemptId + ".pending";
		if (request.op === "accept_attempt") {
			try {
				await link(pending, file);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				// A retry after a lost reply may already have published and cleaned up.
				if (code === "ENOENT") await access(file);
				else if (code !== "EEXIST") throw error;
			}
			await removePublishedCandidate(pending);
			return;
		}
		await rm(pending, { force: true });
		return;
	}
	if (request.op !== "save" || !request.snapshot) throw Error("Invalid checkpoint");
	const checkpointId = request.reviewId ?? randomUUID();
	if (!/^[a-f0-9-]{36}$/.test(checkpointId)) throw Error("Invalid review ID");
	const data = JSON.stringify({
		createdAt: Date.now(),
		label: request.label,
		reviewId: request.reviewId,
		snapshot: request.snapshot,
	});
	if (Buffer.byteLength(data) > 128 * 1024 * 1024) throw Error("Checkpoint too large");
	const tmp = path.join(folder, randomUUID() + ".tmp");
	try {
		await writeFile(tmp, data, { flag: "wx", mode: 0o600 });
		const file = path.join(folder, checkpointId + ".json");
		// Each automatic edit owns a private candidate. A failed discard or a
		// crash cannot expose it to list/restore or to a later edit's acceptance.
		if (request.attemptId !== undefined) {
			if (!request.reviewId || !/^[a-f0-9-]{36}$/.test(request.attemptId))
				throw Error("Invalid review attempt");
			await link(tmp, file + "." + request.attemptId + ".pending");
		} else {
			try {
				await link(tmp, file);
			} catch (error) {
				if (!request.reviewId || (error as NodeJS.ErrnoException).code !== "EEXIST")
					throw error;
			}
		}
	} finally {
		await rm(tmp, { force: true }).catch((error) =>
			console.warn("Could not clean up checkpoint staging file", error),
		);
	}
	return { checkpointId };
}
