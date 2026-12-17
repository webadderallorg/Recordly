import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { isLoadableProjectData } from "../../../src/shared/projectVersion";
import {
	checkpointScopePath,
	createProjectCheckpoints,
	projectCheckpointFolder,
} from "../../agentCheckpointScope";
import { checkpointSnapshots } from "../../agentCheckpoints";
import { getProjectBackupPaths } from "./atomicSave";
import { canonicalMediaSources } from "./canonicalMediaSources";
import {
	type LibraryDeletionDependencies,
	prepareLibraryDeletion,
	protectedLibrarySources,
	removableLibrarySources,
} from "./libraryDeletion";

vi.mock("../utils", () => ({ normalizeVideoSourcePath: (value: string) => value }));

function productionDependencies(projects: string[], recordings: string[]) {
	const declaration = (relativeFile: string, name: string) => {
		const file = ts.createSourceFile(
			relativeFile,
			readFileSync(new URL(relativeFile, import.meta.url), "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		const fn = file.statements.find(
			(node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
		);
		if (!fn) throw new Error(`Missing production function: ${name}`);
		return fn.getText(file).replace(/^export /, "");
	};
	// Execute the real main-process reader and validator without booting Electron.
	const source = [
		declaration("../register/project.ts", "getProjectId"),
		declaration("../register/project.ts", "libraryDeletionDependencies"),
		"libraryDeletionDependencies();",
	].join("\n");
	return runInNewContext(
		ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
			.outputText,
		{
			fs,
			path,
			projectCheckpointFolder,
			checkpointSnapshots,
			app: { getPath: () => path.dirname(projects[0]) },
			isLoadableProjectData,
			listProjectLibraryEntries: async () => ({
				entries: projects.map((file) => ({ path: file })),
			}),
			getProjectBackupPaths,
			listRecordings: async () => recordings.map((file) => ({ path: file })),
			currentVideoPath: null,
			currentRecordingSession: null,
			normalizeVideoSourcePath: (value: unknown) =>
				typeof value === "string" ? value : null,
			parseJsonWithByteOrderMark: JSON.parse,
			canonicalMediaSources,
		},
	) as LibraryDeletionDependencies;
}

it("protects moved sources referenced by another project's recovery copy", async () => {
	const root = await fs.realpath(
		await fs.mkdtemp(path.join(os.tmpdir(), "recordly-moved-sources-")),
	);
	try {
		const moved = path.join(root, "Moved");
		await fs.mkdir(moved);
		const source = path.join(moved, "shared.mp4");
		const mic = path.join(moved, "shared.mic.wav");
		const selected = path.join(root, "selected.recordly");
		const other = path.join(moved, "other.recordly");
		const backup = (await getProjectBackupPaths(other))[0];
		await fs.mkdir(path.dirname(backup), { recursive: true });
		await Promise.all([
			fs.writeFile(source, "video"),
			fs.writeFile(mic, "mic"),
			fs.writeFile(selected, JSON.stringify({ version: "3", videoPath: source, editor: {} })),
			fs.writeFile(
				other,
				JSON.stringify({ version: 1, videoPath: path.join(root, "other.mp4"), editor: {} }),
			),
			fs.writeFile(
				backup,
				JSON.stringify({
					version: 1,
					videoPath: path.join(root, "Old folder", "shared.mp4"),
					editor: {},
				}),
			),
		]);

		const deps = productionDependencies([selected, other], [source, mic]);
		const plan = await prepareLibraryDeletion([selected], deps);
		expect(plan.sourceOwners).toEqual({});
		expect(plan.preservedSources).toEqual([source, mic]);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});

describe.skipIf(process.platform === "win32")("listed primary project symlinks", () => {
	it("keeps canonical media protected while allowing deletion reviews beside a linked recent project", async () => {
		const root = await fs.realpath(
			await fs.mkdtemp(path.join(os.tmpdir(), "recordly-primary-link-")),
		);
		try {
			const media = path.join(root, "media"),
				alias = path.join(root, "media-alias");
			await fs.mkdir(media);
			await fs.symlink(media, alias);
			const shared = path.join(media, "shared.mp4"),
				companion = path.join(media, "shared.mic.wav"),
				unique = path.join(media, "unique.mp4");
			for (const file of [shared, companion, unique]) await fs.writeFile(file, "media bytes");
			const target = path.join(root, "target.recordly"),
				linked = path.join(root, "recent.recordly"),
				selected = path.join(root, "selected.recordly");
			const targetContents = JSON.stringify({
				version: 2,
				videoPath: path.join(alias, "shared.mp4"),
				editor: {},
			});
			await fs.writeFile(target, targetContents);
			await fs.symlink(target, linked);
			await fs.writeFile(
				selected,
				JSON.stringify({
					version: 2,
					videoPath: unique,
					editor: { audioRegions: [{ audioPath: shared }] },
				}),
			);
			const deps = productionDependencies([selected, linked], [shared, companion, unique]);
			const reads = vi.spyOn(deps, "readSources");
			expect((await protectedLibrarySources(deps)).has(shared)).toBe(true);
			const plan = await prepareLibraryDeletion([selected], deps);
			expect(Object.keys(plan.sourceOwners)).toEqual([unique]);
			expect(plan.preservedSources).toEqual([shared, companion]);
			expect((await prepareLibraryDeletion([linked], deps)).preservedSources).toEqual([
				shared,
				companion,
			]);
			// A regular recovery generation continues protecting its own references.
			const backup = (await getProjectBackupPaths(linked))[0];
			await fs.mkdir(path.dirname(backup), { recursive: true });
			await fs.writeFile(
				backup,
				JSON.stringify({ version: 2, videoPath: unique, editor: {} }),
			);
			expect((await prepareLibraryDeletion([selected], deps)).sourceOwners).toEqual({});
			for (const primary of [selected, linked]) {
				expect(reads).toHaveBeenCalledWith(primary, "primary", primary);
				for (const recovery of await getProjectBackupPaths(primary)) {
					expect(reads).toHaveBeenCalledWith(recovery, "recovery", primary);
				}
			}
			expect((await fs.lstat(linked)).isSymbolicLink()).toBe(true);
			await expect(fs.readFile(target, "utf8")).resolves.toBe(targetContents);
			for (const file of [shared, companion, unique])
				await expect(fs.readFile(file, "utf8")).resolves.toBe("media bytes");
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it.each([
		[0, false],
		[0, true],
		[1, false],
		[1, true],
		[2, false],
		[2, true],
	])("still rejects recovery-copy generation %s symlinks (dangling: %s)", async (generation, dangling) => {
		const root = await fs.realpath(
			await fs.mkdtemp(path.join(os.tmpdir(), "recordly-recovery-link-")),
		);
		try {
			const actual = path.join(root, "actual"),
				alias = path.join(root, "alias");
			await fs.mkdir(actual);
			await fs.symlink(actual, alias);
			const primary = path.join(alias, "primary.recordly"),
				backupTarget = path.join(root, "other.recordly");
			const contents = JSON.stringify({
				version: 2,
				videoPath: path.join(root, "capture.mp4"),
				editor: {},
			});
			await fs.writeFile(primary, contents);
			if (!dangling) await fs.writeFile(backupTarget, contents);
			const backups = await getProjectBackupPaths(primary);
			expect(backups).toHaveLength(3);
			const backup = backups[generation as number];
			await fs.mkdir(path.dirname(backup), { recursive: true });
			await fs.symlink(backupTarget, backup);
			await expect(
				protectedLibrarySources(productionDependencies([primary], [])),
			).rejects.toThrow("not a regular file");
			expect((await fs.lstat(backup)).isSymbolicLink()).toBe(true);
			if (!dangling) await expect(fs.readFile(backupTarget, "utf8")).resolves.toBe(contents);
			await expect(fs.readFile(primary, "utf8")).resolves.toBe(contents);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it.each([
		"missing",
		"directory",
		"corrupt",
	])("fails closed for a %s primary symlink target", async (kind) => {
		const root = await fs.realpath(
			await fs.mkdtemp(path.join(os.tmpdir(), "recordly-invalid-primary-")),
		);
		try {
			const target = path.join(root, "target"),
				linked = path.join(root, "recent.recordly");
			if (kind === "directory") await fs.mkdir(target);
			if (kind === "corrupt") await fs.writeFile(target, "invalid JSON");
			await fs.symlink(target, linked);
			await expect(
				protectedLibrarySources(productionDependencies([linked], [])),
			).rejects.toThrow();
			expect((await fs.lstat(linked)).isSymbolicLink()).toBe(true);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});

const capture = path.resolve("/r/a.mp4");
const microphone = path.resolve("/r/a.mic.wav");
const otherBackup = path.resolve("/p/b.bak");
const otherProject = path.resolve("/p/b");
const selectedBackup = path.resolve("/p/a.bak");
const selectedProject = path.resolve("/p/a");
const sharedCapture = path.resolve("/r/shared.mp4");
const unrelatedCapture = path.resolve("/r/unrelated.mp4");

function fixture(overrides: Partial<LibraryDeletionDependencies> = {}) {
	const data: Record<string, string[]> = {
		[selectedProject]: [capture, path.resolve("/external/import.mp4")],
		[otherProject]: [sharedCapture],
		[selectedBackup]: [sharedCapture],
	};
	return {
		list: async () => ({ entries: [{ path: selectedProject }, { path: otherProject }] }),
		backupPaths: (p: string) => [p + ".bak"],
		readSources: async (p: string) =>
			data[p] ? { sourcePaths: data[p], sourcePathsComplete: true } : null,
		recordings: async () =>
			[capture, microphone, sharedCapture, unrelatedCapture].map((path) => ({
				path,
			})),
		...overrides,
	} satisfies LibraryDeletionDependencies;
}
describe("library deletion source planning", () => {
	it("keeps sources when the listing is incomplete even if the selected project is visible", async () => {
		const deps = fixture({
			list: async () => ({
				entries: [{ path: selectedProject }],
				warning: "Offline library",
			}),
		});
		await expect(protectedLibrarySources(deps)).rejects.toThrow("Source files were kept");
		await expect(prepareLibraryDeletion([selectedProject], deps)).rejects.toThrow(
			"Source files were kept",
		);
	});
	it("includes only selected managed captures and companions, preserving unselected references", async () => {
		const plan = await prepareLibraryDeletion([selectedProject], fixture());
		expect(Object.keys(plan.sourceOwners)).toEqual([capture, microphone]);
		expect(plan.preservedSources).toEqual([sharedCapture]);
	});
	it("protects sources referenced only by an unselected recovery copy", async () => {
		const deps = fixture({
			readSources: async (p) => ({
				sourcePaths: p === otherBackup ? [capture] : p === selectedProject ? [capture] : [],
				sourcePathsComplete: true,
			}),
		});
		expect(
			Object.keys((await prepareLibraryDeletion([selectedProject], deps)).sourceOwners),
		).toEqual([]);
	});
	it("fails closed for unavailable primary or incomplete recovery references and rejects unknown paths", async () => {
		await expect(prepareLibraryDeletion([path.resolve("/evil")], fixture())).rejects.toThrow(
			"not in the library",
		);
		await expect(
			prepareLibraryDeletion([selectedProject], fixture({ readSources: async () => null })),
		).rejects.toThrow("could not be checked");
		await expect(
			prepareLibraryDeletion(
				[selectedProject],
				fixture({
					readSources: async (p) => ({
						sourcePaths: [],
						sourcePathsComplete: p !== otherBackup,
					}),
				}),
			),
		).rejects.toThrow("recovery copies");
	});
	it("canonicalizes unsaved active aliases for both raw deletion protection and project planning", async () => {
		const dir = await fs.realpath(
			await fs.mkdtemp(path.join(os.tmpdir(), "recordly-cleanup-")),
		);
		try {
			const source = path.join(dir, "capture.mp4"),
				alias = path.join(dir, "alias.mp4");
			await fs.writeFile(source, "");
			await fs.symlink(source, alias);
			const deps = fixture({
				activeSources: () => [alias],
				recordings: async () => [{ path: source }],
				readSources: async (p) => ({
					sourcePaths: p === selectedProject ? [source] : [],
					sourcePathsComplete: true,
				}),
			});
			expect((await protectedLibrarySources(deps)).has(source)).toBe(true);
			expect(
				(await prepareLibraryDeletion([selectedProject], deps)).preservedSources,
			).toEqual([source]);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

it("keeps media after a partial project deletion or a new remaining reference", () => {
	const owners = {
		"/r/shared.mp4": ["/p/a", "/p/b"],
		"/r/a.mp4": ["/p/a"],
		"/r/new.mp4": ["/p/a"],
	};
	expect(removableLibrarySources(owners, ["/p/a"], new Set(["/r/new.mp4"]))).toEqual({
		removable: ["/r/a.mp4"],
		kept: ["/r/shared.mp4", "/r/new.mp4"],
	});
});

it("protects companions of a missing active main recording through a symlinked folder", async () => {
	const dir = await fs.realpath(
		await fs.mkdtemp(path.join(os.tmpdir(), "recordly-missing-main-")),
	);
	try {
		const actual = path.join(dir, "actual"),
			alias = path.join(dir, "alias");
		await fs.mkdir(actual);
		await fs.symlink(actual, alias);
		const mic = path.join(actual, "capture.mic.wav");
		await fs.writeFile(mic, "");
		const deps = fixture({
			activeSources: () => [path.join(alias, "capture.mp4")],
			recordings: async () => [{ path: mic }],
			readSources: async () => ({ sourcePaths: [mic], sourcePathsComplete: true }),
		});
		const refs = await protectedLibrarySources(deps);
		expect(refs.has(path.join(actual, "capture.mp4"))).toBe(true);
		expect((await prepareLibraryDeletion(["/p/a"], deps)).preservedSources).toEqual([mic]);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("protects recordings owned only by a retained checkpoint without adding them to deletion candidates", async () => {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "checkpoint-source-")));
	try {
		const file = path.join(root, "active.recordly"),
			old = path.join(root, "before.mp4"),
			other = path.join(root, "unrelated.mp4");
		const doc = {
			version: 2,
			projectId: "id",
			videoPath: path.join(root, "now.mp4"),
			editor: {},
		};
		await fs.writeFile(file, JSON.stringify(doc));
		await fs.writeFile(old, "saved");
		await createProjectCheckpoints(path.join(root, "mcp"))({
			op: "save",
			label: "Before",
			project: JSON.stringify([file, "id"]),
			snapshot: { ...doc, videoPath: old },
		});
		const deps = productionDependencies([file], [old, other]);
		const sources = await protectedLibrarySources(deps);
		expect(sources.has(old)).toBe(true);
		expect(sources.has(other)).toBe(false);
		expect((await prepareLibraryDeletion([file], deps)).sourceOwners).toEqual({});
		// A separate source removal must respect the checkpoint even after project Trash.
		await fs.unlink(file);
		await fs.unlink(await checkpointScopePath(file));
		deps.list = async () => ({ entries: [] });
		expect(await protectedLibrarySources(deps)).toEqual(new Set([old]));
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
