import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkpointScopePath } from "../../agentCheckpointScope";
import { getProjectBackupPath } from "./atomicSave";
import { duplicateLibraryProject } from "./duplicateLibraryProject";

let directory: string;
let source: string;
const project = {
	version: "4",
	projectId: "original",
	editor: { captions: ["Hello"] },
	videoPath: "./source.mp4",
};
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-project-copy-"));
	source = path.join(directory, "Demo.recordly");
	await fs.writeFile(source, "\uFEFF" + JSON.stringify(project));
});
afterEach(async () => fs.rm(directory, { recursive: true, force: true }));

it("duplicates edits and relative media references with a fresh document identity", async () => {
	const first = await duplicateLibraryProject(source);
	const next = await duplicateLibraryProject(source);
	expect(path.basename(first)).toBe("Demo copy.recordly");
	expect(path.basename(next)).toBe("Demo copy 2.recordly");
	const copy = JSON.parse(await fs.readFile(first, "utf8"));
	expect(copy).toEqual({ ...project, projectId: expect.any(String) });
	expect(copy.projectId).not.toBe(project.projectId);
	expect(JSON.parse(await fs.readFile(next, "utf8")).projectId).not.toBe(copy.projectId);
	await fs.writeFile(first, "edited");
	expect(await fs.readFile(source, "utf8")).toBe("\uFEFF" + JSON.stringify(project));
});

it("skips orphaned checkpoints and recovery generations", async () => {
	const checkpoint = await checkpointScopePath(path.join(directory, "Demo copy.recordly"));
	const backup = await getProjectBackupPath(path.join(directory, "Demo copy 2.recordly"));
	await fs.mkdir(path.dirname(backup), { recursive: true });
	await fs.writeFile(checkpoint, "existing");
	await fs.writeFile(backup, "previous");
	expect(path.basename(await duplicateLibraryProject(source))).toBe("Demo copy 3.recordly");
	expect(await fs.readFile(checkpoint, "utf8")).toBe("existing");
	expect(await fs.readFile(backup, "utf8")).toBe("previous");
});

it("does not publish invalid files or follow symlinks", async () => {
	await fs.writeFile(source, "{}");
	await expect(duplicateLibraryProject(source)).rejects.toThrow("Invalid project");
	const alias = path.join(directory, "Alias.recordly");
	await fs.symlink(source, alias);
	await expect(duplicateLibraryProject(alias)).rejects.toThrow("Expected a project");
	expect((await fs.readdir(directory)).filter((file) => file.includes("copy"))).toEqual([]);
});
