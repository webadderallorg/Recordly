import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	type PreviewProxyProfile,
} from "../../../src/lib/preview-proxy/profile";
import { approvedLocalReadPaths } from "../state";
import { previewDirectory } from "./storage";

const MAX_ENTRIES = 12;
const MAX_BYTES = 2 * 1024 ** 3;
// Do not reuse v1 proxies: a multi-audio source may have been cached
// with the wrong soundtrack. Keep the renditions independent.
const CACHE_VERSIONS: Record<PreviewProxyProfile, string> = {
	"1440p": "preview-mp4-1440p-v1",
	"1080p": "preview-mp4-1080p-v1",
	"720p": "preview-mp4-v2",
	"540p": "preview-mp4-540p-v2",
};

export async function proxyKey(
	source: string,
	profile: PreviewProxyProfile = DEFAULT_PREVIEW_PROXY_PROFILE,
) {
	return sourceKey(source, profile, await fs.lstat(source, { bigint: true }));
}

export function sourceKey(source: string, profile: PreviewProxyProfile, stat: BigIntStats) {
	if (!stat.isFile() || !stat.size) throw new Error("Missing preview source");
	return createHash("sha256")
		.update(
			[
				CACHE_VERSIONS[profile],
				source,
				stat.dev,
				stat.ino,
				stat.size,
				stat.mtimeNs,
				stat.ctimeNs,
			].join("\0"),
		)
		.digest("hex");
}

type Entry = { scope?: symbol; size: number; used: number };

/** The sessionData profile is exclusively reserved by this Recordly instance. */
export class PreviewProxyCache {
	private files = new Map<string, Entry>();
	private generation = Date.now();
	private queue = Promise.resolve();

	private constructor(readonly directory: string) {}

	static async prepare(sessionData: string) {
		const directory = previewDirectory(sessionData);
		await fs.mkdir(directory, { recursive: true, mode: 0o700 });
		const cache = new PreviewProxyCache(directory);
		await cache.checkDirectory();
		for (const name of await fs.readdir(directory)) {
			const file = path.join(directory, name);
			const stat = await fs.lstat(file);
			if (!stat.isFile() || stat.nlink !== 1) continue;
			if (/^[a-f0-9-]{36}\.part$/.test(name)) {
				// Left by a main-process crash; live writers only exist after prepare.
				await fs.rm(file, { force: true });
			}
			const match = /^[a-f0-9]{64}-(\d{13})\.mp4$/.exec(name);
			if (!match) continue;
			cache.generation = Math.max(cache.generation, Number(match[1]));
			cache.files.set(file, { size: stat.size, used: stat.mtimeMs });
		}
		return cache;
	}

	private async checkDirectory() {
		if (!(await fs.lstat(this.directory)).isDirectory())
			throw new Error("Invalid preview cache");
	}

	// Serialize bookkeeping, not encoding or writing to disk.
	private serial<T>(work: () => Promise<T>) {
		const next = this.queue.then(work);
		this.queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	find(key: string, scope: symbol) {
		return this.serial(async () => {
			await this.checkDirectory();
			const file = [...this.files.keys()]
				.filter(
					(file) =>
						this.files.get(file)?.scope === scope &&
						path.basename(file).startsWith(key + "-"),
				)
				.sort()
				.pop();
			if (!file) return;
			const stat = await fs.lstat(file).catch(() => null);
			if (
				!stat?.isFile() ||
				stat.nlink !== 1 ||
				!stat.size ||
				stat.size > MAX_BYTES ||
				stat.size !== this.files.get(file)?.size
			)
				return;
			const now = new Date();
			await fs.lutimes(file, now, now);
			this.files.set(file, { scope, size: stat.size, used: now.getTime() });
			return file;
		});
	}

	// Account for every in-flight file before extending it. If space cannot be
	// reclaimed without disrupting active readers, fall back to the original.
	reserve(part: string, size: number) {
		return this.serial(async () => {
			if (size > MAX_BYTES) throw new Error("Preview cache full");
			let bytes = size;
			let count = 1;
			const evictable = [];
			for (const [file, entry] of this.files) {
				if (file === part) continue;
				bytes += entry.size;
				count++;
				if (file.endsWith(".mp4") && !approvedLocalReadPaths.has(file)) {
					evictable.push({ file, ...entry });
				}
			}
			if (bytes > MAX_BYTES || count > MAX_ENTRIES) {
				await this.checkDirectory();
				for (const entry of evictable.sort((a, b) => a.used - b.used)) {
					if (approvedLocalReadPaths.has(entry.file)) continue;
					await fs.rm(entry.file, { force: true });
					this.files.delete(entry.file);
					bytes -= entry.size;
					count--;
					if (bytes <= MAX_BYTES && count <= MAX_ENTRIES) break;
				}
			}
			if (bytes > MAX_BYTES || count > MAX_ENTRIES) throw new Error("Preview cache full");
			this.files.set(part, { size, used: Date.now() });
		});
	}

	publish(part: string, key: string, scope: symbol, approve: (file: string) => string) {
		return this.serial(async () => {
			await this.checkDirectory();
			const entry = this.files.get(part);
			const stat = await fs.lstat(part);
			if (!stat.isFile() || stat.nlink !== 1 || entry?.size !== stat.size)
				throw new Error("Incomplete preview");
			// A retry gets a fresh URL. A reader seeking in an older generation
			// must never receive ranges from two different MP4s.
			const file = path.join(this.directory, `${key}-${++this.generation}.mp4`);
			await fs.rename(part, file);
			this.files.delete(part);
			this.files.set(file, { ...entry, scope });
			// A waiting reservation must not evict this generation before the
			// media server has approved its URL. Keep approval in the same turn.
			try {
				return approve(file);
			} catch (error) {
				// Publication lost its grant after the rename. Do not retain this generation.
				await this.discard(file);
				throw error;
			}
		});
	}

	async discard(part: string) {
		await this.checkDirectory();
		await fs.rm(part, { force: true });
		this.files.delete(part);
	}
}
