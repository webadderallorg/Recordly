import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkpoint } from "./agentCheckpoints";

it("keeps the first conversation baseline across reconnects and isolates other projects", async () => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	try {
		const reviewId = randomUUID();
		const save = {
			project: "p",
			op: "save" as const,
			label: "Review",
			snapshot: { phase: "before" },
			reviewId,
		};
		await checkpoint(dir, save);
		await checkpoint(dir, { ...save, snapshot: { phase: "changed" } });
		const load = { project: "p", op: "restore" as const, id: reviewId };
		expect(await checkpoint(dir, load)).toEqual(save.snapshot);
		await expect(checkpoint(dir, { ...load, project: "q" })).rejects.toThrow();
		expect(await checkpoint(dir, { project: "p", op: "list" })).toMatchObject([
			{ reviewId, label: "Review" },
		]);
		await expect(checkpoint(dir, { ...save, reviewId: "../invalid" })).rejects.toThrow();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("drops a stale first edit without deleting an existing conversation baseline", async () => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	try {
		const reviewId = randomUUID(),
			attemptId = randomUUID();
		const save = {
			project: "legacy",
			op: "save" as const,
			reviewId,
			label: "Before agent edits",
			snapshot: { padding: 1 },
		};
		const discard = {
			project: save.project,
			op: "discard_attempt" as const,
			reviewId,
			attemptId,
		};
		await checkpoint(dir, { ...save, attemptId });
		await checkpoint(dir, discard);
		expect(await checkpoint(dir, { op: "list", project: save.project })).toEqual([]);
		await checkpoint(dir, { ...save, snapshot: { padding: 2 } });
		await checkpoint(dir, { ...save, attemptId });
		await checkpoint(dir, discard);
		expect(
			await checkpoint(dir, { op: "restore", project: save.project, id: reviewId }),
		).toEqual({ padding: 2 });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it.each([
	"accept_attempt",
	"discard_attempt",
] as const)("keeps a retry provisional until %s", async (op) => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	try {
		const reviewId = randomUUID(),
			attemptId = randomUUID();
		const save = {
			project: "a",
			op: "save" as const,
			label: "Before",
			snapshot: { padding: 1 },
			reviewId,
			attemptId,
		};
		const discard = {
			project: save.project,
			op: "discard_attempt" as const,
			reviewId,
			attemptId,
		};
		await checkpoint(dir, save);
		const retryId = randomUUID();
		await Promise.all([
			checkpoint(dir, { ...save, attemptId: retryId }),
			checkpoint(dir, discard),
		]);
		expect(
			await checkpoint(dir, { project: save.project, op: "restore", id: reviewId }),
		).toEqual(save.snapshot);
		await checkpoint(dir, { ...discard, op, attemptId: retryId });
		await checkpoint(dir, discard);
		expect(await checkpoint(dir, { project: save.project, op: "list" })).toHaveLength(
			op === "accept_attempt" ? 1 : 0,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("can retry a failed discard without losing ownership", async () => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	try {
		const attempt = { project: "test", reviewId: randomUUID(), attemptId: randomUUID() };
		await checkpoint(dir, { ...attempt, op: "save", label: "a", snapshot: { padding: 1 } });
		const folder = join(dir, "checkpoints", (await readdir(join(dir, "checkpoints")))[0]);
		const file = join(folder, attempt.reviewId + ".json");
		await rename(file, join(folder, "moved"));
		await mkdir(file);
		const discard = { ...attempt, op: "discard_attempt" as const };
		await expect(checkpoint(dir, discard)).rejects.toThrow();
		await rm(file, { recursive: true });
		await rename(join(folder, "moved"), file);
		await checkpoint(dir, discard);
		expect(await checkpoint(dir, { project: attempt.project, op: "list" })).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
