import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkpointScopePath, createProjectCheckpoints } from "./agentCheckpointScope";
import { renameLibraryProject } from "./ipc/project/renameLibraryProject";

it("moves checkpoint history only on library rename, including an in-flight decision", async () => {
	const dir = await mkdtemp(join(tmpdir(), "agent-rename-"));
	try {
		const original = join(dir, "a.recordly");
		const duplicate = join(dir, "b.recordly");
		await writeFile(original, "{}");
		const key = (file: string) => JSON.stringify([file.replace(/\\/g, "/"), "same-id"]);
		const project = key(original);
		const run = createProjectCheckpoints(dir);
		const attempt = { project, attemptId: randomUUID(), reviewId: randomUUID() };
		const save = { op: "save" as const, label: "Undo", snapshot: { value: 1 } };
		await run({ ...save, project });
		await run({ ...save, ...attempt });
		await copyFile(original, duplicate);
		expect(await run({ op: "list", project: key(duplicate) })).toEqual([]);
		await expect(
			run({ op: "restore", id: attempt.reviewId, project: key(duplicate) }),
		).rejects.toThrow();
		await writeFile(await checkpointScopePath(join(dir, "renamed.recordly")), randomUUID());
		const target = await renameLibraryProject(original, "renamed", [original], async (file) => [
			{ paths: [await checkpointScopePath(file)], kind: "checkpoint" },
		]);
		await run({ ...attempt, op: "accept_attempt" });
		const reopened = createProjectCheckpoints(dir);
		expect(await reopened({ op: "list", project: key(target) })).toHaveLength(2);
		expect(
			await reopened({ op: "restore", project: key(target), id: attempt.reviewId }),
		).toEqual(save.snapshot);
		await copyFile(target, original);
		expect(await reopened({ op: "list", project })).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
