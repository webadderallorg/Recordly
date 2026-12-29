import { closeSync, constants, fstatSync, openSync } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { PreviewProxyProfile } from "../../../src/lib/preview-proxy/profile";
import { approvedLocalReadPaths } from "../state";
import { type PreviewProxyCache, proxyKey, sourceKey } from "./cache";

const MAX_CHUNK_BYTES = 4 * 1024 ** 2;

/** Mediabunny rewrites MP4 headers, so allow seeks but never sparse files. */
export class PreviewProxyWriter {
	private pending = Promise.resolve();
	private backlog = 0;
	private size = 0;
	private canceled = false;

	private constructor(
		private cache: PreviewProxyCache,
		private source: string,
		private key: string,
		private scope: symbol,
		readonly profile: PreviewProxyProfile,
		private part: string,
		private handle: FileHandle,
	) {}

	static async open(
		cache: PreviewProxyCache,
		source: string,
		key: string,
		id: string,
		scope: symbol,
		profile: PreviewProxyProfile,
	) {
		const part = path.join(cache.directory, `${id}.part`);
		return new PreviewProxyWriter(
			cache,
			source,
			key,
			scope,
			profile,
			part,
			await fs.open(part, "wx+", 0o600),
		);
	}

	// The child inherits the inspected descriptor, never a mutable pathname.
	openNativeInput() {
		const fd = openSync(
			this.source,
			constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
		);
		try {
			if (sourceKey(this.source, this.profile, fstatSync(fd, { bigint: true })) !== this.key)
				throw new Error("Changed preview source");
			return fd;
		} catch (error) {
			closeSync(fd);
			throw error;
		}
	}

	async write(position: number, data: Uint8Array) {
		if (
			!Number.isSafeInteger(position) ||
			position < 0 ||
			position > this.size ||
			!(data instanceof Uint8Array) ||
			!data.byteLength ||
			data.byteLength > MAX_CHUNK_BYTES ||
			this.backlog + data.byteLength > 2 * MAX_CHUNK_BYTES
		) {
			throw new Error("Invalid preview proxy write");
		}
		const size = Math.max(this.size, position + data.byteLength);
		this.size = size;
		this.backlog += data.byteLength;
		const chunk = Buffer.from(data);
		this.pending = this.pending.then(async () => {
			if (this.canceled) return;
			await this.cache.reserve(this.part, size);
			let offset = 0;
			while (offset < chunk.length && !this.canceled) {
				const { bytesWritten } = await this.handle.write(
					chunk,
					offset,
					chunk.length - offset,
					position + offset,
				);
				if (!bytesWritten) throw new Error("Preview write made no progress");
				offset += bytesWritten;
			}
			this.backlog -= chunk.length;
		});
		await this.pending;
	}

	/** The trusted native encoder has stopped before another backend is tried. */
	async reset() {
		await this.pending;
		if (this.canceled) throw new Error("Preview canceled");
		await this.handle.truncate(0);
		await this.cache.reserve(this.part, 0);
		this.size = 0;
	}

	async finish(approve?: (file: string) => string) {
		this.canceled = !approve;
		try {
			try {
				if (!approve) {
					// Drain in-flight writes, but report only cleanup errors on discard.
					// The writer's caller already received any failed write.
					await this.pending.catch(() => undefined);
					return;
				}
				await this.pending;
				const header = Buffer.alloc(8);
				await this.handle.read(header, 0, header.length, 0);
				if (header.toString("ascii", 4) !== "ftyp") throw new Error("Invalid preview MP4");
			} finally {
				await this.handle.close();
			}
			if (
				(await proxyKey(this.source, this.profile)) !== this.key ||
				!approvedLocalReadPaths.has(this.source)
			) {
				throw new Error("Changed preview source");
			}
			return await this.cache.publish(this.part, this.key, this.scope, approve);
		} finally {
			await this.cache.discard(this.part);
		}
	}
}
