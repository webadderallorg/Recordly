import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { writeProjectFileAtomically } from "./atomicSave";
import { renameLibraryProject } from "./renameLibraryProject";

it.each([
	true,
	false,
])("renames a library project with its preview without overwriting another project (hard links %s)", async (supported) => {
	if (!supported)
		vi.spyOn(fs, "link").mockRejectedValue(
			Object.assign(new Error("Unsupported"), { code: "ENOTSUP" }),
		);
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-"));
	const original = path.join(dir, "Original.recordly"),
		target = path.join(dir, "Renamed.recordly");
	const sidecars = (file: string) => [`${file}.png`];
	try {
		await fs.writeFile(original, "project");
		await fs.writeFile(`${original}.png`, "preview");
		const savedAt = 1700000000;
		await fs.utimes(original, savedAt, savedAt);
		await fs.utimes(`${original}.png`, savedAt + 1, savedAt + 1);
		await fs.writeFile(target, "keep");
		await expect(
			renameLibraryProject(original, "Renamed", [original], sidecars),
		).rejects.toThrow();
		expect(await fs.readFile(target, "utf8")).toBe("keep");
		await fs.rm(target);
		await expect(
			renameLibraryProject(original, "../escape", [original], sidecars),
		).rejects.toThrow();
		await expect(renameLibraryProject(original, "Renamed", [], sidecars)).rejects.toThrow();
		expect(await renameLibraryProject(original, "Renamed", [original], sidecars)).toBe(target);
		expect((await fs.stat(target)).mtimeMs).toBe(savedAt * 1000);
		expect((await fs.stat(`${target}.png`)).mtimeMs).toBe((savedAt + 1) * 1000);
		expect(await fs.readFile(target, "utf8")).toBe("project");
		expect(await fs.readFile(`${target}.png`, "utf8")).toBe("preview");
		await expect(fs.access(original)).rejects.toThrow();
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("moves legacy backups and previews into managed storage while leaving one visible document", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-managed-"));
	const original = path.join(dir, "Original.recordly"),
		target = path.join(dir, "Renamed.recordly");
	const cache = path.join(dir, ".managed");
	const sidecars = (file: string) => [
		[path.join(cache, `${path.basename(file)}.png`), `${file}.png`],
		[path.join(cache, `${path.basename(file)}.backup`), `${file}.bak`],
	];
	try {
		await fs.writeFile(original, "project");
		await fs.writeFile(`${original}.png`, "preview");
		await fs.writeFile(`${original}.bak`, "previous project");
		expect(await renameLibraryProject(original, "Renamed", [original], sidecars)).toBe(target);
		expect((await fs.readdir(dir)).filter((name) => !name.startsWith("."))).toEqual([
			"Renamed.recordly",
		]);
		expect(await fs.readFile(sidecars(target)[0][0], "utf8")).toBe("preview");
		expect(await fs.readFile(sidecars(target)[1][0], "utf8")).toBe("previous project");
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("preserves unique recovery generations when legacy and managed versions conflict", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-conflict-"));
	const original = path.join(dir, "Original.recordly"),
		target = path.join(dir, "Renamed.recordly");
	const sidecars = (file: string) => [[`${file}.managed`, `${file}.bak`]];
	try {
		await fs.writeFile(original, "project");
		await fs.writeFile(`${original}.managed`, "generation 1");
		await fs.writeFile(`${original}.bak`, "generation 2");
		await expect(
			renameLibraryProject(original, "Renamed", [original], sidecars),
		).rejects.toThrow("conflict");
		expect(await fs.readFile(original, "utf8")).toBe("project");
		expect(await fs.readFile(`${original}.managed`, "utf8")).toBe("generation 1");
		expect(await fs.readFile(`${original}.bak`, "utf8")).toBe("generation 2");
		await expect(fs.access(target)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("renames a refreshed managed preview even when its older legacy PNG differs", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-previews-"));
	const original = path.join(dir, "Original.recordly"),
		target = path.join(dir, "Renamed.recordly");
	const cache = path.join(dir, ".managed");
	const previews = (file: string) => [
		path.join(cache, `${path.basename(file)}.png`),
		`${file}.png`,
	];
	try {
		await fs.mkdir(cache);
		await fs.writeFile(original, "project");
		await fs.writeFile(`${original}.png`, "older legacy PNG");
		await fs.writeFile(previews(original)[0], "refreshed managed PNG");
		await fs.utimes(`${original}.png`, new Date(1000), new Date(1000));
		await fs.utimes(previews(original)[0], new Date(2000), new Date(2000));
		expect(
			await renameLibraryProject(original, "Renamed", [original], () => [], previews),
		).toBe(target);
		expect(await fs.readFile(previews(target)[0], "utf8")).toBe("refreshed managed PNG");
		expect((await fs.stat(previews(target)[0])).mtimeMs).toBe(2000);
		expect((await fs.readdir(dir)).filter((name) => !name.startsWith("."))).toEqual([
			"Renamed.recordly",
		]);
		for (const previous of previews(original))
			await expect(fs.access(previous)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("keeps a completed rename and its recovery when cache I/O fails", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-preview-failed-"));
	const source = path.join(dir, "Original.recordly");
	const target = path.join(dir, "Renamed.recordly");
	const recovery = (file: string) => [`${file}.backup`];
	try {
		await fs.writeFile(source, "project");
		await fs.writeFile(recovery(source)[0], "recovery");
		let projectAlreadyMoved = false;
		const previewPaths = vi.fn(async () => {
			projectAlreadyMoved =
				!(await fs.stat(source).catch(() => null)) &&
				(await fs.readFile(recovery(target)[0], "utf8")) === "recovery";
			throw Object.assign(new Error("Cache offline"), { code: "EACCES" });
		});
		await expect(
			renameLibraryProject(source, "Renamed", [source], recovery, previewPaths),
		).resolves.toBe(target);
		expect(previewPaths).toHaveBeenCalledOnce();
		expect(projectAlreadyMoved).toBe(true);
		await expect(fs.readFile(target, "utf8")).resolves.toBe("project");
		await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.readFile(recovery(target)[0], "utf8")).resolves.toBe("recovery");
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("leaves previews untouched when distinct recovery backups conflict", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-mixed-conflict-"));
	const original = path.join(dir, "Original.recordly"),
		target = path.join(dir, "Renamed.recordly");
	const recovery = (file: string) => [[`${file}.managed.backup`, `${file}.bak`]];
	const previews = vi.fn((file: string) => [`${file}.managed.png`, `${file}.png`]);
	try {
		await fs.writeFile(original, "project");
		await fs.writeFile(`${original}.managed.png`, "new PNG");
		await fs.writeFile(`${original}.png`, "old PNG");
		await fs.writeFile(`${original}.managed.backup`, "generation 1");
		await fs.writeFile(`${original}.bak`, "generation 2");
		await expect(
			renameLibraryProject(original, "Renamed", [original], recovery, previews),
		).rejects.toThrow("conflict");
		expect(previews).not.toHaveBeenCalled();
		expect(await fs.readFile(original, "utf8")).toBe("project");
		expect(await fs.readFile(`${original}.managed.png`, "utf8")).toBe("new PNG");
		expect(await fs.readFile(`${original}.png`, "utf8")).toBe("old PNG");
		expect(await fs.readFile(`${original}.managed.backup`, "utf8")).toBe("generation 1");
		expect(await fs.readFile(`${original}.bak`, "utf8")).toBe("generation 2");
		await expect(fs.access(target)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.access(`${target}.managed.png`)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it.each([
	true,
	false,
])("retires orphan target previews without following symlinks (source preview: %s)", async (withPreview) => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-orphan-"));
	const source = path.join(dir, "Source.recordly"),
		target = path.join(dir, "Target.recordly");
	const victim = path.join(dir, "unrelated.txt");
	const previews = (file: string) => [`${file}.managed.png`, `${file}.png`];
	try {
		await fs.writeFile(source, "source project");
		await fs.writeFile(victim, "preserve unrelated contents");
		await fs.symlink(victim, previews(target)[0]);
		await fs.writeFile(previews(target)[1], "orphan legacy preview");
		if (withPreview) await fs.writeFile(previews(source)[0], "source preview");
		expect(await renameLibraryProject(source, "Target", [source], () => [], previews)).toBe(
			target,
		);
		expect(await fs.readFile(target, "utf8")).toBe("source project");
		expect(await fs.readFile(victim, "utf8")).toBe("preserve unrelated contents");
		await expect(fs.access(previews(target)[1])).rejects.toMatchObject({
			code: "ENOENT",
		});
		if (withPreview) {
			expect((await fs.lstat(previews(target)[0])).isSymbolicLink()).toBe(false);
			expect(await fs.readFile(previews(target)[0], "utf8")).toBe("source preview");
		} else
			await expect(fs.access(previews(target)[0])).rejects.toMatchObject({
				code: "ENOENT",
			});
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("preserves an orphan target recovery generation rather than overwriting it on rename", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-target-backup-"));
	const source = path.join(dir, "Source.recordly"),
		target = path.join(dir, "Target.recordly");
	const sidecars = (file: string) => [[`${file}.backup`, `${file}.bak`]];
	try {
		await fs.writeFile(source, "source project");
		await fs.writeFile(sidecars(source)[0][0], "source recovery generation");
		await fs.writeFile(sidecars(target)[0][0], "target recovery generation");
		await expect(
			renameLibraryProject(source, "Target", [source], sidecars),
		).rejects.toMatchObject({ code: "EEXIST" });
		expect(await fs.readFile(source, "utf8")).toBe("source project");
		expect(await fs.readFile(sidecars(source)[0][0], "utf8")).toBe(
			"source recovery generation",
		);
		expect(await fs.readFile(sidecars(target)[0][0], "utf8")).toBe(
			"target recovery generation",
		);
		await expect(fs.access(target)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

afterEach(() => vi.restoreAllMocks());

it("renames the generation committed by an in-flight save on a copy-only volume", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-queued-"));
	const source = path.join(dir, "Original.recordly");
	try {
		await fs.writeFile(source, '{"version":1}');
		await fs.utimes(source, 1700000000, 1700000000);
		vi.spyOn(fs, "link").mockRejectedValue(
			Object.assign(new Error("Unsupported"), { code: "ENOTSUP" }),
		);
		const save = writeProjectFileAtomically(source, '{"version":2}');
		const rename = renameLibraryProject(source, "Renamed", [source], () => []);
		const [, target] = await Promise.all([save, rename]);
		expect(await fs.readFile(target, "utf8")).toBe('{"version":2}');
		expect((await fs.stat(target)).mtimeMs).toBeGreaterThan(1700000000000);
		await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("preserves an external PNG sidecar when the managed cache is on another volume", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-rename-cross-device-"));
	const original = path.join(dir, "Source.recordly");
	const target = path.join(dir, "Target.recordly");
	const cache = path.join(dir, "cache");
	const previews = (file: string) => [
		path.join(cache, path.basename(file) + ".png"),
		file + ".png",
	];
	const rename = fs.rename.bind(fs);
	vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
		if (from === previews(original)[1] && to === previews(target)[0]) {
			throw Object.assign(new Error("Different volume"), { code: "EXDEV" });
		}
		await rename(from, to);
	});
	try {
		await fs.writeFile(original, "project");
		await fs.writeFile(previews(original)[1], "external PNG");
		await fs.utimes(previews(original)[1], 1700000000, 1700000000);
		expect(await renameLibraryProject(original, "Target", [original], () => [], previews)).toBe(
			target,
		);
		expect(await fs.readFile(previews(target)[1], "utf8")).toBe("external PNG");
		expect((await fs.stat(previews(target)[1])).mtimeMs).toBe(1700000000000);
		await expect(fs.access(previews(original)[1])).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});
