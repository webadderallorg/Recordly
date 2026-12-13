import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { trashAgentProject } from "./agentTrash";

const mock = vi.hoisted(() => ({ trashItem: vi.fn(), currentProjectPath: "" }));
vi.mock("electron", () => ({ shell: mock }));
vi.mock("./ipc/state", () => mock);
it("requires a closed, unchanged and confirmed project, and uses system trash only", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-trash-"));
	try {
		const project = {
			name: "sample.recordly",
			confirm: true,
			revision: createHash("sha256").update("{}").digest("hex"),
		};
		const file = join(dir, project.name);
		await writeFile(file, "{}");
		mock.currentProjectPath = file;
		await expect(trashAgentProject(dir, project)).rejects.toThrow(/Close/);
		mock.currentProjectPath = "";
		for (const change of [
			{ name: "../sample.recordly" },
			{ revision: "wrong" },
			{ confirm: false },
		])
			await expect(trashAgentProject(dir, { ...project, ...change })).rejects.toThrow();
		expect(mock.trashItem).not.toHaveBeenCalled();
		await trashAgentProject(dir, project);
		expect(mock.trashItem).toHaveBeenCalledWith(file);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
