import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckpointRequest } from "../src/shared/editorAgent";

export async function checkpoint(dir: string, request: CheckpointRequest) {
	const key = createHash("sha256").update(request.project).digest("hex");
	const folder = path.join(dir, "checkpoints", key);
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
	if (request.op === "discard_attempt") {
		if (!/^[a-f0-9-]{36}$/.test(request.reviewId) || !/^[a-f0-9-]{36}$/.test(request.attemptId))
			throw Error("Invalid review attempt");
		const file = path.join(folder, request.reviewId + ".json");
		// A retry can encounter a baseline created by a prior edit or explicit review.
		const saved = JSON.parse(await readFile(file, "utf8"));
		if (saved.attemptId === request.attemptId) await rm(file);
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
		attemptId: request.attemptId,
	});
	if (Buffer.byteLength(data) > 128 * 1024 * 1024) throw Error("Checkpoint too large");
	const tmp = path.join(folder, randomUUID() + ".tmp");
	try {
		await writeFile(tmp, data, { flag: "wx", mode: 0o600 });
		try {
			await link(tmp, path.join(folder, checkpointId + ".json"));
		} catch (error) {
			if (!request.reviewId || (error as NodeJS.ErrnoException).code !== "EEXIST")
				throw error;
		}
	} finally {
		await rm(tmp, { force: true });
	}
	return { checkpointId };
}
