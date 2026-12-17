import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckpointRequest } from "../src/shared/editorAgent";

// Serialize recovery with publication. A list may recover any review in this project.
const writes = new Map<string, Promise<unknown>>();

async function verifyPublished(file: string) {
	if (!(await lstat(file)).isFile()) throw Error("Invalid checkpoint destination");
}

async function publishAccepted(accepted: string, file: string) {
	try {
		await link(accepted, file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		// A previous attempt may already own the conversation's first baseline.
		await verifyPublished(file);
	}
	try {
		await rm(accepted, { force: true });
	} catch (error) {
		// The accepted name itself records that cleanup must be retried on next access.
		console.warn("Could not remove the published checkpoint candidate", error);
	}
}

export type CheckpointMedia = {
	capture: (snapshot: unknown) => Promise<unknown>;
	restore: (snapshot: unknown, grants: unknown) => Promise<void>;
};

export async function checkpoint(dir: string, request: CheckpointRequest, media?: CheckpointMedia) {
	if (deletingSources) throw Error("Source deletion in progress. Retry the checkpoint.");
	const key = JSON.stringify([dir, request.project]);
	const previous = writes.get(key) ?? Promise.resolve();
	const write = previous.catch(() => undefined).then(() => runCheckpoint(dir, request, media));
	writes.set(key, write);
	try {
		return await write;
	} finally {
		if (writes.get(key) === write) writes.delete(key);
	}
}

let deletingSources = false;
export async function withStableCheckpoints<T>(task: () => Promise<T>) {
	if (deletingSources || writes.size)
		throw Error("Checkpoint activity in progress. Retry source deletion.");
	deletingSources = true;
	try {
		return await task();
	} finally {
		deletingSources = false;
	}
}

export function checkpointFolder(dir: string, project: string) {
	return path.join(dir, "checkpoints", createHash("sha256").update(project).digest("hex"));
}

// Stream snapshots individually, including decisions still in flight. Never
// publish pending attempts or restore permissions while inspecting ownership.
export async function* checkpointSnapshots(dir: string, owners: ReadonlyMap<string, string>) {
	// Trashing a project removes its identity sidecar, not its private snapshots.
	// Scan each folder once, using the live owner's location for nearby relinks.
	const root = path.join(dir, "checkpoints");
	const folders = await readdir(root, { withFileTypes: true }).catch(
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return [];
			throw error;
		},
	);
	for (const entry of folders) {
		if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
		if (!entry.isDirectory()) throw Error("Invalid checkpoint directory");
		const folder = path.join(root, entry.name);
		for await (const snapshot of folderSnapshots(folder))
			yield { snapshot, projectPath: owners.get(folder) };
	}
}

async function* folderSnapshots(folder: string) {
	const entries = await readdir(folder, { withFileTypes: true });
	for (const entry of entries) {
		if (!/^[a-f0-9-]{36}\.json(?:\.[a-f0-9-]{36}\.(?:accepted|pending))?$/.test(entry.name))
			continue;
		if (!entry.isFile()) throw Error("Invalid checkpoint file");
		const { snapshot } = JSON.parse(await readFile(path.join(folder, entry.name), "utf8"));
		if (!snapshot || typeof snapshot !== "object") throw Error("Invalid checkpoint snapshot");
		yield snapshot;
	}
}

async function runCheckpoint(dir: string, request: CheckpointRequest, media?: CheckpointMedia) {
	const folder = checkpointFolder(dir, request.project);
	if (request.op === "list" || request.op === "save")
		await mkdir(folder, { recursive: true, mode: 0o700 });
	// Recover only confirmed edits. Private .pending files can belong to edits
	// which never ran, so neither age nor creation order establishes acceptance.
	if (request.op !== "discard_attempt") {
		const id =
			request.op === "list"
				? undefined
				: request.op === "restore"
					? request.id
					: request.reviewId;
		if (id || request.op === "list") {
			for (const entry of await readdir(folder, { withFileTypes: true })) {
				if (!entry.isFile()) continue;
				const match = /^([a-f0-9-]{36})\.json\.[a-f0-9-]{36}\.accepted$/.exec(entry.name);
				if (!match || (id && match[1] !== id)) continue;
				try {
					await publishAccepted(
						path.join(folder, entry.name),
						path.join(folder, match[1] + ".json"),
					);
				} catch (error) {
					if (request.op !== "list") throw error;
					// A read-only folder can still contain healthy recovery points.
					console.warn("Checkpoint publication deferred", match[1], error);
				}
			}
		}
	}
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
		const saved = JSON.parse(await readFile(path.join(folder, request.id + ".json"), "utf8"));
		await media?.restore(saved.snapshot, saved.grants);
		return saved.snapshot;
	}
	if (request.op === "discard_attempt" || request.op === "accept_attempt") {
		if (!/^[a-f0-9-]{36}$/.test(request.reviewId) || !/^[a-f0-9-]{36}$/.test(request.attemptId))
			throw Error("Invalid review attempt");
		const file = path.join(folder, request.reviewId + ".json");
		const pending = file + "." + request.attemptId + ".pending";
		if (request.op === "accept_attempt") {
			// Record the main process's decision before attempting publication. If the
			// link fails or the app exits, recovery precedes any subsequent publication.
			const accepted = file + "." + request.attemptId + ".accepted";
			try {
				await rename(pending, accepted);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				return verifyPublished(file);
			}
			await publishAccepted(accepted, file);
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
		grants: await media?.capture(request.snapshot),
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
