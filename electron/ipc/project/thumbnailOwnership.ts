import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, constants, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lock } from "proper-lockfile";
import { getProjectStorageKey } from "./atomicSave";

// Match only Recordly-managed WebPs, not just the current renderer's version.
const managedWebp = /^([a-f0-9]{64})\.[a-zA-Z0-9_-]+\.webp$/;
const suffix = ".owner";

export function projectPreviewRevision(stats: Stats) {
	return JSON.stringify([stats.mtimeMs, stats.ctimeMs, stats.size, stats.ino, stats.dev]);
}

/** A process-local queue cannot cover other Recordly instances or the startup sweep.
 * Lock the stable cache name (the file itself is atomically replaced). Sort rename pairs.
 */
export async function withThumbnailLocks<T>(
	files: string[],
	run: (lease: AbortSignal) => Promise<T>,
): Promise<T> {
	const releases: Array<() => Promise<void>> = [];
	const lease = new AbortController();
	try {
		for (const file of [...new Set(files)].sort()) {
			if (!managedWebp.test(path.basename(file))) continue;
			await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
			await directoryIdentity(path.dirname(file));
			releases.push(
				await lock(file, {
					realpath: false,
					stale: 60_000,
					retries: { retries: 6, minTimeout: 10, maxTimeout: 100 },
					onCompromised: (error) => lease.abort(error),
				}),
			);
		}
		lease.signal.throwIfAborted();
		return await run(lease.signal);
	} finally {
		for (const release of releases.reverse()) await release().catch(() => undefined);
	}
}

/** Retain recovery metadata until removal of the corresponding image has succeeded. */
export async function removeThumbnail(
	file: string,
	remove: (file: string) => Promise<void>,
	deletedProject?: string,
) {
	await withThumbnailLocks([file], async (lease) => {
		// Trash/rename may have released the project name before we acquired this lock.
		if (
			deletedProject &&
			managedWebp.test(path.basename(file)) &&
			!(await missing(deletedProject))
		)
			return;
		for (const item of withThumbnailOwners([file])) {
			if (await missing(item)) continue;
			lease.throwIfAborted();
			await remove(item);
		}
	});
}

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
export async function writeThumbnailOwner(
	webp: string,
	projectPath: string,
	revision: string | null,
	image: string,
	lease: AbortSignal,
) {
	const owner = webp + suffix;
	const temporary = `${owner}.${randomUUID()}.tmp`;
	// Keep the real spelling, not a case-folded storage key, for existence checks.
	const directory = await fs.realpath(path.dirname(path.resolve(projectPath)));
	const project = path.join(directory, path.basename(projectPath));
	const parent = await directoryIdentity(directory);
	// A failed final rename must not authorize the previous image for this revision.
	const imageId = identity(await fs.lstat(image, { bigint: true }));
	await directoryIdentity(path.dirname(webp));
	try {
		await fs.writeFile(temporary, JSON.stringify({ project, parent, revision, imageId }), {
			flag: "wx",
			mode: 0o600,
		});
		lease.throwIfAborted();
		await fs.rename(temporary, owner);
	} finally {
		await fs.rm(temporary, { force: true }).catch(() => undefined);
	}
}

/** Old/unverifiable WebPs are cache misses. The caller can still try a legacy PNG. */
export async function matchesThumbnailOwner(
	webp: string,
	revision: string | null,
	image?: BigIntStats,
) {
	// A standalone renderer output has no managed cache key or owner yet.
	if (!managedWebp.test(path.basename(webp))) return true;
	if (!revision) return false;
	try {
		const { record } = await readOwner(webp + suffix);
		const stats = image ?? (await fs.lstat(webp, { bigint: true }));
		return stats.isFile() && record.revision === revision && record.imageId === identity(stats);
	} catch {
		return false;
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

async function readOwner(owner: string) {
	const file = await fs.open(
		owner,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const initial = await file.stat({ bigint: true });
		if (!initial.isFile() || initial.size > 128n * 1024n)
			throw new Error("Invalid thumbnail owner");
		return { initial, record: JSON.parse(await file.readFile("utf8")) };
	} finally {
		await file.close();
	}
}

async function pruneOwner(dir: string, cacheId: string, name: string) {
	const leaf = name.slice(0, -suffix.length);
	const match = managedWebp.exec(leaf);
	if (!match) return;
	const owner = path.join(dir, name);
	const webp = path.join(dir, leaf);
	const {
		initial,
		record: { project, parent },
	} = await readOwner(owner);
	// An unmounted drive, inaccessible project or broken leaf symlink isn't a deletion.
	if (typeof project !== "string" || !path.isAbsolute(project) || !(await missing(project)))
		return;
	if ((await directoryIdentity(path.dirname(project))) !== parent) return;
	const key = await getProjectStorageKey(project);
	if (createHash("sha256").update(key).digest("hex") !== match[1]) return;
	// Only orphan candidates need a lock. A new publisher may have won it in the meantime.
	await withThumbnailLocks([webp], async (lease) => {
		const preview = await fs.lstat(webp).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (preview && !preview.isFile()) return;
		const unchanged = async () =>
			(await directoryIdentity(dir)) === cacheId &&
			(await directoryIdentity(path.dirname(project))) === parent &&
			identity(await fs.lstat(owner, { bigint: true })) === identity(initial);
		if (!(await missing(project)) || !(await unchanged())) return;
		lease.throwIfAborted();
		if (preview) await fs.unlink(webp);
		if (!(await unchanged())) return;
		lease.throwIfAborted();
		await fs.unlink(owner);
	});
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
