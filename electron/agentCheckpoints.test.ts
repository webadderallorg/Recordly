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
