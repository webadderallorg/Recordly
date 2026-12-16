import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getProjectStorageKey } from "./atomicSave";

// Match only Recordly-managed WebPs, not just the current renderer's version.
const managedWebp = /^([a-f0-9]{64})\.[a-zA-Z0-9_-]+\.webp$/;
const suffix = ".owner";

export function withThumbnailOwners(files: string[]) {
	return files.flatMap((file) =>
		managedWebp.test(path.basename(file)) ? [file, file + suffix] : [file],
	);
}

function identity(stats: BigIntStats) {
	return `${stats.dev}:${stats.ino}`;
}

async function directoryIdentity(dir: string) {
	const stats = await fs.lstat(dir, { bigint: true });
	if (!stats.isDirectory()) throw new Error("Not a thumbnail owner directory");
	return identity(stats);
}

/** Publish the owner before the image. Never put a private project path inside the image. */
export async function writeThumbnailOwner(webp: string, projectPath: string) {
	const owner = webp + suffix;
	const temporary = `${owner}.${randomUUID()}.tmp`;
	// Keep the real spelling, not a case-folded storage key, for existence checks.
	const directory = await fs.realpath(path.dirname(path.resolve(projectPath)));
	const project = path.join(directory, path.basename(projectPath));
	const parent = await directoryIdentity(directory);
	await directoryIdentity(path.dirname(webp));
	try {
		await fs.writeFile(temporary, JSON.stringify({ project, parent }), {
			flag: "wx",
			mode: 0o600,
		});
		await fs.rename(temporary, owner);
		return owner;
	} finally {
		await fs.rm(temporary, { force: true }).catch(() => undefined);
	}
}

async function missing(file: string) {
	try {
		await fs.lstat(file);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
}

async function pruneOwner(dir: string, cacheId: string, name: string) {
	const leaf = name.slice(0, -suffix.length);
	const match = managedWebp.exec(leaf);
	if (!match) return;
	const owner = path.join(dir, name);
	const webp = path.join(dir, leaf);
	const file = await fs.open(
		owner,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const initial = await file.stat({ bigint: true });
		if (!initial.isFile() || initial.size > 128n * 1024n) return;
		const { project, parent } = JSON.parse(await file.readFile("utf8"));
		// An unmounted drive, inaccessible project or broken leaf symlink isn't a deletion.
		if (typeof project !== "string" || !path.isAbsolute(project) || !(await missing(project)))
			return;
		if ((await directoryIdentity(path.dirname(project))) !== parent) return;
		const key = await getProjectStorageKey(project);
		if (createHash("sha256").update(key).digest("hex") !== match[1]) return;
		// A replacement writer publishes a new owner first. Recheck both identities and
		// the document immediately before unlinking, never following a preview symlink.
		const preview = await fs.lstat(webp).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (preview && !preview.isFile()) return;
		const unchanged = async () =>
			(await directoryIdentity(dir)) === cacheId &&
			identity(await fs.lstat(owner, { bigint: true })) === identity(initial);
		if (!(await missing(project)) || !(await unchanged())) return;
		if (preview) await fs.unlink(webp);
		if (await unchanged()) await fs.unlink(owner);
	} finally {
		await file.close();
	}
}

/** Stream one record at a time; the library and recents never enumerate every valid project. */
export async function pruneThumbnailCache(dir: string) {
	try {
		const cacheId = await directoryIdentity(dir);
		let scanned = 0;
		for await (const entry of await fs.opendir(dir)) {
			// Leave ownerless previews alone: a digest alone cannot prove deletion.
			if (++scanned % 32 === 0) await delay(25, undefined, { ref: false });
			if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
			// A malformed record or disconnected volume must not block other entries.
			await pruneOwner(dir, cacheId, entry.name).catch(() => undefined);
		}
	} catch {
		// Cache absent or unavailable. Retry on the next launch.
	}
}
