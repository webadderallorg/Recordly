import fs from "node:fs/promises";
import path from "node:path";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";
import { queueProjectWrite } from "./atomicSave";
import { removeThumbnail } from "./thumbnailOwnership";

type RecoveryPaths = string | string[];

export async function renameLibraryProject(
	source: string,
	name: string,
	allowedPaths: string[],
	recoveryPaths: (path: string) => RecoveryPaths[] | Promise<RecoveryPaths[]>,
	previewPaths?: (path: string) => string[] | Promise<string[]>,
) {
	if (!allowedPaths.includes(source)) throw new Error("Project is not in the library");
	const clean = name.trim();
	if (
		!clean ||
		clean === "." ||
		clean === ".." ||
		/[<>:"/\\|?*]/.test(clean) ||
		[...clean].some((char) => char.charCodeAt(0) < 32) ||
		/[. ]$/.test(clean)
	)
		throw new Error("Choose a valid project name");
	const target = path.join(path.dirname(source), `${clean}${path.extname(source)}`);
	if (target === source) return target;
	// A concurrent autosave replaces the source atomically. Keep its timestamp,
	// contents and removal in the same queue as those replacements.
	await queueProjectWrite(source, async () => {
		const previous = (await recoveryPaths(source)).map((group) => [group].flat());
		const next = (await recoveryPaths(target)).map((group) => [group].flat());
		await moveProject(source, target, previous, next);
	});

	// A rename is already committed before doing any disposable preview work.
	// An offline cache or failed move must never be reported as a project failure.
	if (previewPaths) await movePreviews(source, target, previewPaths).catch(() => undefined);
	return target;
}

async function moveProject(source: string, target: string, previous: string[][], next: string[][]) {
	// Exclusive creation prevents a rename from overwriting another project.
	const copiedMtime = await linkOrCopyExclusive(source, target);
	const copied: string[] = [];
	try {
		if (copiedMtime !== undefined) await fs.utimes(target, new Date(), copiedMtime / 1000);
		for (let i = 0; i < previous.length; i++) {
			let existing: { path: string; contents: Buffer; modifiedAt: number } | undefined;
			for (const candidate of previous[i]) {
				try {
					const contents = await fs.readFile(candidate);
					const modifiedAt = (await fs.stat(candidate)).mtimeMs;
					if (existing && !contents.equals(existing.contents))
						throw new Error(
							"Project recovery files conflict. Save the project before renaming it.",
						);
					existing ??= { path: candidate, contents, modifiedAt };
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
			}
			if (!existing) continue;
			const destination = next[i][0];
			await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
			await fs.copyFile(existing.path, destination, fs.constants.COPYFILE_EXCL);
			copied.push(destination);
			await fs.utimes(destination, new Date(), existing.modifiedAt / 1000);
		}
		await fs.unlink(source);
	} catch (error) {
		await Promise.all([target, ...copied].map((file) => fs.rm(file, { force: true })));
		throw error;
	}
	await Promise.all(
		previous.flat().map((file) => fs.rm(file, { force: true }).catch(() => undefined)),
	);
}

async function movePreviews(
	source: string,
	target: string,
	previewPaths: (path: string) => string[] | Promise<string[]>,
) {
	const previous = await previewPaths(source);
	// A managed WebP is tied to a path and a project revision. Never publish it at
	// the new key here; Home can regenerate it through the owner-first writer.
	for (const file of previous.filter((file) => file.endsWith(".webp"))) {
		void removeThumbnail(file, (item) => fs.rm(item, { force: true }), source).catch(
			() => undefined,
		);
	}

	const oldPngs = previous.filter((file) => file.endsWith(".png"));
	const newPngs = (await previewPaths(target)).filter((file) => file.endsWith(".png"));
	let newest: { path: string; modifiedAt: number } | undefined;
	for (const file of oldPngs) {
		const stat = await fs.lstat(file).catch(() => null);
		if (stat?.isFile() && (!newest || stat.mtimeMs > newest.modifiedAt))
			newest = { path: file, modifiedAt: stat.mtimeMs };
	}
	// A PNG from a previous project with the new name isn't a valid preview.
	for (const file of newPngs) await fs.rm(file, { force: true });
	const [destination] = newPngs;
	if (newest && destination) {
		await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
		await fs.copyFile(newest.path, destination, fs.constants.COPYFILE_EXCL);
		await fs.utimes(destination, new Date(), newest.modifiedAt / 1000);
	}
	for (const file of oldPngs) await fs.rm(file, { force: true });
}
