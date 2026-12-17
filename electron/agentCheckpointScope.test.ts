import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
	checkpointScopePath,
	createProjectCheckpoints,
	finishNamedRename,
} from "./agentCheckpointScope";
import { renameLibraryProject } from "./ipc/project/renameLibraryProject";

vi.mock("./ipc/project/manager", () => ({}));

it("moves checkpoint history on library rename, including an in-flight decision", async () => {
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

it("retries private decisions after named save but not against a filesystem copy", async () => {
	const dir = await mkdtemp(join(tmpdir(), "agent-named-"));
	try {
		const [source, copy, target] = ["a", "b", "c"].map((name) => join(dir, name + ".recordly"));
		for (const f of [source, copy, target]) await writeFile(f, "{}");
		const run = createProjectCheckpoints(dir);
		const key = (file: string) => JSON.stringify([file, "shared"]);
		const attempt = { project: key(source), reviewId: randomUUID(), attemptId: randomUUID() };
		const save = { op: "save" as const, snapshot: {}, label: "test" };
		await run({ ...save, ...attempt });
		await run({ ...save, project: key(copy) });
		const decide = { ...attempt, op: "accept_attempt" as const };
		expect(await run({ ...decide, currentPath: copy })).toBe(false);
		expect(await finishNamedRename(source, target, () => true)).toBe(true);
		await run({ ...decide, currentPath: target });
		expect(await run({ op: "list", project: key(target) })).toHaveLength(1);
		expect(await run({ op: "list", project: key(source) })).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("restores approved media across reopen without approving changed or untrusted files", async () => {
	const { checkpointMedia } = await import("./agentCheckpointMedia");
	const dir = await mkdtemp(join(tmpdir(), "checkpoint-video-"));
	try {
		const { realpath } = await import("node:fs/promises");
		const videoPath = join(dir, "external.mp4");
		await writeFile(videoPath, "original");
		const project = JSON.stringify([join(dir, "a.recordly"), "A"]);
		const restored: string[] = [];
		const media = checkpointMedia(
			async (file) => (file === videoPath || file === audio ? realpath(file) : null),
			async (file) => {
				restored.push(file);
			},
			() => true,
		);
		const id = randomUUID();
		const audio = join(dir, "music.wav");
		await writeFile(audio, "audio");
		const webcam = join(dir, "unapproved.mp4");
		await writeFile(webcam, "other");
		await createProjectCheckpoints(dir)(
			{
				op: "save",
				project,
				reviewId: id,
				label: "video",
				snapshot: {
					videoPath,
					editor: {
						webcam: { sourcePath: webcam },
						audioRegions: [{ audioPath: audio }],
					},
				},
			},
			media,
		);
		const reopen = () => createProjectCheckpoints(dir)({ op: "restore", project, id }, media);
		await reopen();
		expect(restored).toEqual([await realpath(videoPath), await realpath(audio)]);
		await writeFile(videoPath, "changed");
		await reopen();
		expect(restored).toEqual([
			await realpath(videoPath),
			await realpath(audio),
			await realpath(audio),
		]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("restores the old checkpoint key when the active project changes mid-transfer", async () => {
	const dir = await mkdtemp(join(tmpdir(), "checkpoint-rollback-"));
	try {
		const source = join(dir, "a.recordly"),
			target = join(dir, "b.recordly");
		await writeFile(source, "{}");
		const run = createProjectCheckpoints(dir);
		const project = JSON.stringify([source, "A"]);
		await run({ op: "save", project, snapshot: {}, label: "before" });
		const original = await checkpointScopePath(source);
		expect(await finishNamedRename(source, target, () => existsSync(original))).toBe(false);
		expect(await run({ op: "list", project })).toHaveLength(1);
		expect(await run({ op: "list", project: JSON.stringify([target, "A"]) })).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("does not overwrite another project's checkpoint identity during handoff", async () => {
	const dir = await mkdtemp(join(tmpdir(), "checkpoint-existing-"));
	try {
		const run = createProjectCheckpoints(dir);
		const paths = [join(dir, "a.recordly"), join(dir, "b.recordly")];
		for (const file of paths) {
			await writeFile(file, "{}");
			await run({
				op: "save",
				project: JSON.stringify([file, "same"]),
				label: file,
				snapshot: {},
			});
		}
		await expect(finishNamedRename(paths[0], paths[1], () => true)).rejects.toThrow(
			/already owns/,
		);
		for (const file of paths)
			expect(
				await run({ op: "list", project: JSON.stringify([file, "same"]) }),
			).toMatchObject([{ label: file }]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
