import fs from "node:fs/promises";
import path from "node:path";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";
import { getProjectStorageKey, queueProjectWrite } from "./atomicSave";
import { withProjectAccess } from "./projectAccess";
import { publishProjectCopy } from "./recentMetadata";
import { removeThumbnail } from "./thumbnailOwnership";

type ProjectSidecar = string | string[] | { paths: string[]; kind: "preview" | "checkpoint" };

function sidecarGroup(value: ProjectSidecar) {
	return typeof value === "string"
		? { paths: [value], kind: "recovery" as const }
		: Array.isArray(value)
			? { paths: value, kind: "recovery" as const }
			: value;
}

export async function renameLibraryProject(
	source: string,
	name: string,
	allowedPaths: string[],
	sidecars: (path: string) => ProjectSidecar[] | Promise<ProjectSidecar[]>,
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
	await queueProjectWrite(source, () =>
		withProjectAccess("rename", target, async () => {
			// When only the capitalization of one file changes, both names already
			// open the same recovery files and thumbnails.
			const sameFile =
				(await getProjectStorageKey(source)) === (await getProjectStorageKey(target)) &&
				(await isSameFile(source, target));
			if (sameFile) {
				await moveOlderFiles(source, target, sidecars);
				await fs.rename(source, target);
			} else await moveProject(source, target, sidecars);
			publishProjectCopy(target, source);
			if (sameFile) return;
			// Keep the destination reserved until disposable PNG transfer finishes.
			// WebP cleanup remains independent and checks ownership under its cache lock.
			if (previewPaths)
				await movePreviews(source, target, previewPaths).catch(() => undefined);
		}),
	);
	return target;
}

/** True when both names open one directory entry. Hard links and symlinks are separate entries. */
async function isSameFile(source: string, target: string) {
	const stat = (file: string) =>
		fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});
	const [from, to] = await Promise.all([stat(source), stat(target)]);
	if (!from || !to || from.dev !== to.dev || from.ino !== to.ino) return false;
	return (await fs.realpath(source)) === (await fs.realpath(target));
}

/** The old name's files that the new name does not also open. Files that cannot be checked are kept. */
export async function filesOnlyUnder(previous: string[], next: string[]) {
	const only: string[] = [];
	for (const file of previous) {
		const shared = await Promise.all(
			next.map((kept) => kept === file || isSameFile(file, kept).catch(() => true)),
		);
		if (!shared.includes(true)) only.push(file);
	}
	return only;
}

/** Older versions hashed the exact spelling. Move those files to the path both names share. */
async function moveOlderFiles(
	source: string,
	target: string,
	sidecars: (path: string) => ProjectSidecar[] | Promise<ProjectSidecar[]>,
) {
	const previous = (await sidecars(source)).map(sidecarGroup);
	const next = (await sidecars(target)).map(sidecarGroup);
	for (let i = 0; i < previous.length; i++) {
		const [shared] = next[i].paths;
		for (const file of await filesOnlyUnder(previous[i].paths, next[i].paths)) {
			try {
				await linkOrCopyExclusive(file, shared);
			} catch (error) {
				const { code } = error as NodeJS.ErrnoException;
				if (code === "ENOENT") continue;
				if (code !== "EEXIST") throw error;
				if (!(await fs.readFile(file)).equals(await fs.readFile(shared)))
					throw new Error(
						"Project recovery files conflict. Save the project before renaming it.",
					);
			}
			await fs.rm(file, { force: true });
		}
	}
}

async function moveProject(
	source: string,
	target: string,
	sidecars: (path: string) => ProjectSidecar[] | Promise<ProjectSidecar[]>,
) {
	// Exclusive creation prevents a rename from overwriting another project.
	const copiedMtime = await linkOrCopyExclusive(source, target);
	const copied: string[] = [];
	let checkpoint: { from: string; to: string } | undefined;
	try {
		// Preview freshness compares the document and thumbnail timestamps.
		if (copiedMtime !== undefined) await fs.utimes(target, new Date(), copiedMtime / 1000);
		const previous = (await sidecars(source)).map(sidecarGroup);
		const next = (await sidecars(target)).map(sidecarGroup);
		for (let i = 0; i < previous.length; i++) {
			let existing: { path: string; contents: Buffer; modifiedAt: number } | undefined;
			for (const candidate of previous[i].paths) {
				try {
					const contents = await fs.readFile(candidate);
					const modifiedAt = (await fs.stat(candidate)).mtimeMs;
					if (
						existing &&
						previous[i].kind !== "preview" &&
						!contents.equals(existing.contents)
					) {
						throw new Error(
							"Project recovery files conflict. Save the project before renaming it.",
						);
					}
					// Previews are disposable cached alternatives, not distinct recovery generations.
					// Prefer the newest; equal timestamps retain the managed-first ordering.
					if (
						!existing ||
						(previous[i].kind === "preview" && modifiedAt > existing.modifiedAt)
					) {
						existing = { path: candidate, contents, modifiedAt };
					}
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
			}
			// Names that differ only in capitalization can share managed files.
			if (existing && next[i].paths.includes(existing.path)) continue;
			if (next[i].kind === "checkpoint") {
				// Exclusive creation proved the destination had no live project.
				// Detach any orphan identity without deleting its checkpoint data.
				await fs.rm(next[i].paths[0], { force: true });
			}
			if (previous[i].kind === "preview" && next[i].kind === "preview") {
				// The primary target was absent before exclusive creation. Its old previews
				// are orphaned caches; unlink them without following possible symlinks.
				for (const preview of next[i].paths) await fs.rm(preview, { force: true });
			}
			if (!existing) continue;
			await fs.mkdir(path.dirname(next[i].paths[0]), { recursive: true, mode: 0o700 });
			if (next[i].kind === "checkpoint") {
				checkpoint = { from: existing.path, to: next[i].paths[0] };
				continue;
			}
			await fs.copyFile(existing.path, next[i].paths[0], fs.constants.COPYFILE_EXCL);
			copied.push(next[i].paths[0]);
			// Renaming must not make an obsolete cached frame appear newer than the document.
			await fs.utimes(next[i].paths[0], new Date(), existing.modifiedAt / 1000);
		}
		// Transfer identity only after all other fallible copies have completed.
		if (checkpoint) await fs.rename(checkpoint.from, checkpoint.to);
		try {
			await fs.unlink(source);
		} catch (error) {
			if (checkpoint) {
				await fs.rename(checkpoint.to, checkpoint.from);
			}
			throw error;
		}
	} catch (error) {
		await Promise.all([target, ...copied].map((file) => fs.rm(file, { force: true })));
		throw error;
	}
	// Auxiliary files can be cleaned up independently once the project has moved.
	const files = async (project: string) =>
		(await sidecars(project)).flatMap((value) => sidecarGroup(value).paths);
	await Promise.all(
		(await filesOnlyUnder(await files(source), await files(target))).map((file) =>
			fs.rm(file, { force: true }).catch(() => undefined),
		),
	);
	return target;
}

async function movePreviews(
	source: string,
	target: string,
	previewPaths: (path: string) => string[] | Promise<string[]>,
) {
	const sourcePaths = await previewPaths(source);
	const targetPaths = await previewPaths(target);
	const previous = await filesOnlyUnder(sourcePaths, targetPaths);
	// A managed WebP is tied to a path and a project revision. Never publish it at
	// the new key here; Home can regenerate it through the owner-first writer.
	for (const file of previous.filter((file) => file.endsWith(".webp"))) {
		void removeThumbnail(file, (item) => fs.rm(item, { force: true }), source).catch(
			() => undefined,
		);
	}

	const oldPngs = previous.filter((file) => file.endsWith(".png"));
	const newPngs = (await filesOnlyUnder(targetPaths, sourcePaths)).filter((file) =>
		file.endsWith(".png"),
	);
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
		const { path: sourcePng } = newest;
		try {
			await fs.rename(sourcePng, destination);
		} catch (error) {
			// A legacy sidecar can stay with the external project if the managed cache
			// lives on another volume. Rename within that directory to preserve freshness.
			const localDestination = newPngs.find(
				(file) => path.dirname(file) === path.dirname(sourcePng),
			);
			if ((error as NodeJS.ErrnoException).code !== "EXDEV" || !localDestination) throw error;
			await fs.rename(sourcePng, localDestination);
		}
	}
	for (const file of oldPngs) await fs.rm(file, { force: true });
}
