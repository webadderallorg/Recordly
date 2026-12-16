import fs from "node:fs/promises";
import path from "node:path";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";

import { queueProjectWrite } from "./atomicSave";
import { withThumbnailOwners, writeThumbnailOwner } from "./thumbnailOwnership";

type ProjectSidecar = string | string[] | { paths: string[]; kind: "preview" };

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
	return queueProjectWrite(source, () => moveProject(source, target, sidecars));
}

async function moveProject(
	source: string,
	target: string,
	sidecars: (path: string) => ProjectSidecar[] | Promise<ProjectSidecar[]>,
) {
	// Exclusive creation prevents a rename from overwriting another project.
	const copiedMtime = await linkOrCopyExclusive(source, target);
	const copied: string[] = [];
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
			if (previous[i].kind === "preview" && next[i].kind === "preview") {
				// The primary target was absent before exclusive creation. Its old previews
				// are orphaned caches; unlink them without following possible symlinks.
				for (const preview of withThumbnailOwners(next[i].paths))
					await fs.rm(preview, { force: true });
			}
			if (!existing) continue;
			let destination = next[i].paths[0];
			if (next[i].kind === "preview") {
				// The reader picks a decoder by extension. Keep managed-first ordering
				// within the selected format, including when moving a legacy PNG.
				const extension = path.extname(existing.path);
				const match = next[i].paths.find((file) => path.extname(file) === extension);
				if (!match) continue;
				destination = match;
			}
			await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
			if (next[i].kind === "preview" && destination.endsWith(".webp")) {
				copied.push(await writeThumbnailOwner(destination, target));
			}
			await fs.copyFile(existing.path, destination, fs.constants.COPYFILE_EXCL);
			copied.push(destination);
			// Renaming must not make an obsolete cached frame appear newer than the document.
			await fs.utimes(destination, new Date(), existing.modifiedAt / 1000);
		}
		await fs.unlink(source);
	} catch (error) {
		await Promise.all([target, ...copied].map((file) => fs.rm(file, { force: true })));
		throw error;
	}
	// Auxiliary files can be cleaned up independently once the project has moved.
	await Promise.all(
		(await sidecars(source))
			.flatMap((value) => withThumbnailOwners(sidecarGroup(value).paths))
			.map((file) => fs.rm(file, { force: true }).catch(() => undefined)),
	);
	return target;
}
