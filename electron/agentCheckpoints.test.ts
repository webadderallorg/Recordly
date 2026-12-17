import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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

it("keeps a retry recoverable when a disconnected attempt tries to discard its baseline", async () => {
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
		await Promise.all([
			checkpoint(dir, { ...save, attemptId: randomUUID() }),
			checkpoint(dir, discard),
		]);
		expect(
			await checkpoint(dir, { project: save.project, op: "restore", id: reviewId }),
		).toEqual(save.snapshot);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
