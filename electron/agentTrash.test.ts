import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { trashAgentProject } from "./agentTrash";
import { withProjectAccess, withStableProjectNames } from "./ipc/project/projectAccess";

const mock = vi.hoisted(() => ({
	beforeResolve: vi.fn(),
	trashItem: vi.fn(),
	currentProjectPath: "",
}));
vi.mock("node:fs/promises", async (original) => {
	const fs = await original<typeof import("node:fs/promises")>();
	return {
		...fs,
		realpath: async (name: string) => {
			await mock.beforeResolve(name);
			return fs.realpath(name);
		},
	};
});
vi.mock("electron", () => ({ shell: mock }));
vi.mock("./ipc/state", () => mock);
it("requires a closed, unchanged and confirmed project, and uses system trash only", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-trash-"));
	try {
		const project = {
			name: ".draft.recordly",
			confirm: true,
			revision: createHash("sha256").update("{}").digest("hex"),
		};
		const file = join(dir, project.name);
		await writeFile(file, "{}");
		mock.currentProjectPath = file;
		await expect(trashAgentProject(dir, project)).rejects.toThrow(/Close/);
		mock.currentProjectPath = join(dir, "missing.recordly");
		for (const change of [
			{ name: "../sample.recordly" },
			{ name: "x:y.recordly" },
			{ name: "x\ny.recordly" },
			{ name: "x\\y.recordly" },
			{ revision: "wrong" },
			{ confirm: false },
		])
			await expect(trashAgentProject(dir, { ...project, ...change })).rejects.toThrow();
		expect(mock.trashItem).not.toHaveBeenCalled();
		let finish: () => void = () => {};
		mock.trashItem.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const trash = trashAgentProject(dir, project);
		await vi.waitFor(() => expect(mock.trashItem).toHaveBeenCalled());
		await expect(withProjectAccess("open", file, async () => {})).rejects.toThrow(/busy/);
		await withProjectAccess("open", join(dir, "another.recordly"), async () => {});
		finish();
		await trash;
		await withProjectAccess("open", file, async () => {});
		expect(mock.trashItem).toHaveBeenCalledWith(file);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("refuses a sync replacement during the active project check", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-sync-"));
	try {
		const name = "synced.recordly";
		const file = join(dir, name);
		await writeFile(file, "{}");
		const replacement = join(dir, "incoming");
		await writeFile(replacement, "[]");
		mock.currentProjectPath = join(dir, "active.recordly");
		mock.trashItem.mockClear();
		mock.beforeResolve.mockImplementation(async (target: string) => {
			if (target !== mock.currentProjectPath) return;
			// Windows refuses a rename over an open file. Move the original
			// aside first so the sync client can install a different file.
			await rename(file, join(dir, "previous"));
			await rename(replacement, file);
		});
		await expect(
			trashAgentProject(dir, {
				name,
				confirm: true,
				revision: createHash("sha256").update("{}").digest("hex"),
			}),
		).rejects.toThrow(/replaced/);
		expect(mock.trashItem).not.toHaveBeenCalled();
		expect(await readFile(file, "utf8")).toBe("[]");
	} finally {
		mock.beforeResolve.mockReset();
		await rm(dir, { recursive: true, force: true });
	}
});

it("retires recovery data and checkpoint identities after moving the primary", async () => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-recovery-"));
	try {
		const name = "closed.recordly",
			file = join(dir, name);
		const { checkpointScopePath } = await import("./agentCheckpointScope");
		const { getProjectBackupPath } = await import("./ipc/project/atomicSave");
		const { mkdir } = await import("node:fs/promises");
		await mkdir(join(dir, ".recordly-recovery"));
		const files = [file, await getProjectBackupPath(file), await checkpointScopePath(file)];
		for (const item of files) await writeFile(item, "{}");
		mock.currentProjectPath = "";
		mock.trashItem.mockClear();
		await trashAgentProject(dir, {
			name,
			confirm: true,
			revision: createHash("sha256").update("{}").digest("hex"),
		});
		expect(mock.trashItem.mock.calls.map(([p]) => p)).toEqual(files);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("keeps checkpoint names stable across the final source scan in either order", async () => {
	const file = join(tmpdir(), "scan.recordly");
	const ok = async () => true;
	await withStableProjectNames(async () => {
		await expect(withProjectAccess("rename", file, ok)).rejects.toThrow(/busy/);
	});
	await withProjectAccess("rename", file, async () => {
		await expect(withStableProjectNames(ok)).rejects.toThrow(/busy/);
	});
	await expect(withStableProjectNames(ok)).resolves.toBe(true);
});
