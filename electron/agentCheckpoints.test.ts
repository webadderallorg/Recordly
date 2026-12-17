import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { checkpoint } from "./agentCheckpoints";

vi.mock(import("node:fs/promises"), async (importOriginal) => {
	const fs = await importOriginal();
	return { ...fs, link: vi.fn(fs.link), rm: vi.fn(fs.rm) };
});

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
		await expect(
			checkpoint(dir, { project: save.project, op: "restore", id: reviewId }),
		).rejects.toThrow();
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
		const file = join(folder, attempt.reviewId + ".json." + attempt.attemptId + ".pending");
		await rename(file, join(folder, "moved"));
		await mkdir(file);
		const discard = { ...attempt, op: "discard_attempt" as const };
		await expect(checkpoint(dir, discard)).rejects.toThrow();
		expect(await checkpoint(dir, { project: attempt.project, op: "list" })).toEqual([]);
		const later = { ...attempt, attemptId: randomUUID() };
		await checkpoint(dir, {
			...later,
			op: "save",
			label: "after manual edit",
			snapshot: { padding: 7 },
		});
		await checkpoint(dir, { ...later, op: "accept_attempt" });
		await checkpoint(dir, { ...later, op: "accept_attempt" });
		await rm(file, { recursive: true });
		await rename(join(folder, "moved"), file);
		await checkpoint(dir, discard);
		expect(
			await checkpoint(dir, {
				project: attempt.project,
				op: "restore",
				id: attempt.reviewId,
			}),
		).toEqual({ padding: 7 });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("retains a published checkpoint when its private name cannot be removed", async () => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const project = "published",
			reviewId = randomUUID(),
			attemptId = randomUUID();
		const save = {
			project,
			reviewId,
			op: "save" as const,
			label: "Start",
			snapshot: { padding: 3 },
		};
		await checkpoint(dir, { ...save, attemptId });
		vi.mocked(rm).mockRejectedValueOnce(new Error("Temporary cleanup failure"));
		await checkpoint(dir, { project, reviewId, attemptId, op: "accept_attempt" });
		expect(warn).toHaveBeenCalledOnce();
		const folder = join(dir, "checkpoints", (await readdir(join(dir, "checkpoints")))[0]);
		expect(await readdir(folder)).toHaveLength(2);
		expect(await checkpoint(dir, { project, op: "restore", id: reviewId })).toEqual(
			save.snapshot,
		);
		expect(await readdir(folder)).toEqual([reviewId + ".json"]);
	} finally {
		warn.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
});

it.each([
	"list",
	"restore",
	"save",
] as const)("recovers a confirmed edit on %s after restarting without publishing abandoned attempts", async (operation) => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	try {
		const project = "recovery",
			reviewId = randomUUID(),
			attemptId = randomUUID();
		const base = {
			project,
			reviewId,
			op: "save" as const,
			label: "Before edit",
			snapshot: { padding: 3 },
		};
		await checkpoint(dir, { ...base, attemptId: randomUUID(), snapshot: { padding: 1 } });
		await checkpoint(dir, { ...base, attemptId });
		vi.mocked(link).mockRejectedValueOnce(new Error("Publication interrupted"));
		await expect(
			checkpoint(dir, { project, reviewId, attemptId, op: "accept_attempt" }),
		).rejects.toThrow("Publication interrupted");
		vi.resetModules();
		const { checkpoint: reopened } = await import("./agentCheckpoints");
		const restore = { project, op: "restore" as const, id: reviewId };
		if (operation === "list") {
			expect(await reopened(dir, { project, op: "list" })).toMatchObject([{ reviewId }]);
		} else if (operation === "save") {
			await reopened(dir, { ...base, snapshot: { padding: 8 } });
		}
		expect(await reopened(dir, restore)).toEqual(base.snapshot);
		await reopened(dir, { project, reviewId, attemptId, op: "accept_attempt" });
		expect(await reopened(dir, restore)).toEqual(base.snapshot);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("lists healthy checkpoints while another review cannot publish", async () => {
	const dir = await mkdtemp(join(tmpdir(), "review-"));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const project = "read-only",
			reviewId = randomUUID(),
			attemptId = randomUUID();
		const save = { project, op: "save" as const, label: "Healthy", snapshot: { padding: 2 } };
		await checkpoint(dir, save);
		await checkpoint(dir, { ...save, label: "Interrupted", reviewId, attemptId });
		const denied = Object.assign(Error("Read only"), { code: "EACCES" });
		vi.mocked(link)
			.mockRejectedValueOnce(denied)
			.mockRejectedValueOnce(denied)
			.mockRejectedValueOnce(denied);
		await expect(
			checkpoint(dir, { op: "accept_attempt", project, reviewId, attemptId }),
		).rejects.toThrow(denied);
		expect(await checkpoint(dir, { project, op: "list" })).toMatchObject([
			{ label: "Healthy" },
		]);
		expect(warn).toHaveBeenCalledWith("Checkpoint publication deferred", reviewId, denied);
		await expect(checkpoint(dir, { op: "restore", project, id: reviewId })).rejects.toThrow(
			denied,
		);
		expect(await checkpoint(dir, { project, op: "list" })).toHaveLength(2);
	} finally {
		warn.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
});
