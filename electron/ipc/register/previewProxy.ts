import { randomUUID } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import path from "node:path";
import { app, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	isPreviewProxyProfile,
	type PreviewProxyProfile,
} from "../../../src/lib/preview-proxy/profile";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import { getMediaContentType } from "../../mediaTypes";
import { isTrustedRenderer } from "../../trustedRenderer";
import { approveProxy, canServeMedia } from "../preview-proxy/approval";
import { PreviewProxyCache, proxyKey } from "../preview-proxy/cache";
import { runNativePreviewProxy } from "../preview-proxy/nativeTranscode";
import { clearLegacySessions } from "../preview-proxy/storage";
import { PreviewProxyWriter } from "../preview-proxy/writer";
import { resolveApprovedLocalMediaPath } from "../project/manager";
import { approvedLocalReadPaths } from "../state";

type Job = {
	owner: WebContents;
	canceled?: boolean;
	writes: number;
	setIdle: (idle: boolean) => void;
	release: () => void;
	writer?: PreviewProxyWriter;
	source?: string;
	native?: {
		controller: AbortController;
		work: Promise<NativePreviewBackend | undefined>;
		progress: number;
	};
};

function trustedOwner(event: IpcMainInvokeEvent) {
	if (!isTrustedRenderer(event) || event.sender.isDestroyed())
		throw new Error("Invalid renderer");
	return event.sender;
}

export function registerPreviewProxyHandlers() {
	let cache: Promise<PreviewProxyCache> | undefined;
	void clearLegacySessions(app.getPath("sessionData")).catch(() =>
		console.warn("[preview-proxy] Could not remove legacy previews"),
	);
	const jobs = new Map<string, Job>();
	// Worker-written bytes have no trusted provenance outside this document.
	const scopes = new WeakMap<WebContents, symbol>();
	function documentScope(owner: WebContents) {
		const current = scopes.get(owner);
		if (current) return current;
		const scope = Symbol();
		scopes.set(owner, scope);
		function expire() {
			scopes.delete(owner);
			owner.removeListener("did-start-navigation", navigate);
			owner.removeListener("render-process-gone", expire);
			owner.removeListener("did-navigate", expire);
		}
		function navigate(
			details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
		) {
			if (details.isMainFrame && !details.isSameDocument) expire();
		}
		owner.on("did-start-navigation", navigate);
		owner.on("render-process-gone", expire);
		owner.on("did-navigate", expire);
		return scope;
	}

	// Each open, including a cache hit, owns one independent read lease.
	// A renderer can release only its own IDs. Watch its lifetime once.
	const readers = new Map<WebContents, ReturnType<typeof watchReader>>();
	function watchReader(owner: WebContents) {
		const leases = new Map<string, () => void>();
		function navigate(
			details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
		) {
			if (details.isMainFrame && !details.isSameDocument) close();
		}
		function close() {
			owner.removeListener("destroyed", close);
			owner.removeListener("render-process-gone", close);
			owner.removeListener("did-navigate", close);
			owner.removeListener("did-start-navigation", navigate);
			readers.delete(owner);
			for (const drop of leases.values()) drop();
			leases.clear();
		}
		owner.on("destroyed", close);
		owner.on("render-process-gone", close);
		owner.on("did-navigate", close);
		owner.on("did-start-navigation", navigate);
		return { leases, close };
	}
	ipcMain.handle("release-preview-proxy", (event, id) => {
		const reader = readers.get(trustedOwner(event));
		if (!reader) return;
		reader.leases.get(id)?.();
		reader.leases.delete(id);
		if (!reader.leases.size) reader.close();
	});

	function approvedSource(id: string) {
		const job = jobs.get(id);
		if (
			!job?.source ||
			job.canceled ||
			job.owner.isDestroyed() ||
			!approvedLocalReadPaths.has(job.source)
		)
			throw new Error("Preview canceled");
		return job.source;
	}

	function proxyUrl(id: string, file: string, profile: PreviewProxyProfile) {
		const base = getMediaServerBaseUrl();
		if (!base) throw new Error("Preview server unavailable");
		// The project can change during cache I/O. Grant the main-generated
		// derivative only in the same turn as the live source check.
		const source = approvedSource(id);
		const url = buildMediaUrl(base, file);
		const owner = jobs.get(id)!.owner;

		const release = approveProxy(file, source, profile, invalidate);
		const reader = readers.get(owner) ?? watchReader(owner);
		readers.set(owner, reader);
		// The decoder can buffer an entire preview, so a rejected future
		// range request alone cannot retire a stale displayed frame.
		function invalidate() {
			if (!reader.leases.has(id)) return;
			reader.leases.get(id)?.();
			reader.leases.delete(id);
			if (!reader.leases.size) reader.close();
			if (!owner.isDestroyed()) {
				try {
					owner.send("preview-proxy-invalidated", id);
				} catch {
					console.warn("[preview-proxy] Could not notify preview owner");
				}
			}
		}

		const changed = async () => {
			if (!(await canServeMedia(file))) invalidate();
		};
		reader.leases.set(id, () => {
			unwatchFile(source, changed);
			release();
		});
		watchFile(source, { interval: 1000, persistent: false }, changed);
		return url;
	}

	function ownedWriter(event: IpcMainInvokeEvent, id: string) {
		const job = jobs.get(id);
		if (trustedOwner(event) !== job?.owner || !job.writer) throw new Error("Unknown proxy");
		return { job, writer: job.writer };
	}

	ipcMain.handle(
		"open-preview-proxy",
		async (
			event,
			candidate: unknown,
			regenerate?: boolean,
			profile: unknown = DEFAULT_PREVIEW_PROXY_PROFILE,
		) => {
			const owner = trustedOwner(event);
			const base = getMediaServerBaseUrl();
			if (
				!base ||
				typeof candidate !== "string" ||
				!path.isAbsolute(candidate) ||
				!isPreviewProxyProfile(profile) ||
				jobs.size >= 2
			)
				throw new Error("Preview proxy unavailable");

			// Watch before the first await: a reload can race even the source stat.
			const scope = documentScope(owner);
			const id = randomUUID();
			// A renderer may disappear logically without navigating (for example
			// a failed project load). Reclaim unclaimed writers after inactivity.
			let timer: ReturnType<typeof setTimeout> | undefined;
			const job: Job = {
				owner,
				release,
				writes: 0,
				setIdle(idle) {
					clearTimeout(timer);
					if (idle && !job.writes && job.writer && !job.canceled)
						timer = setTimeout(abandon, 120_000);
				},
			};
			const abandon = () => {
				if (job.canceled) return;
				job.canceled = true;
				job.setIdle(false);
				job.native?.controller.abort();
				// Open and finish own cleanup while the writer is absent. Otherwise
				// detach it immediately, but retain the job slot until all writes drain.
				const writer = job.writer;
				if (!writer) return;
				job.writer = undefined;
				void (async () => {
					try {
						await job.native?.work.catch(() => undefined);
						await writer.finish();
					} finally {
						release();
					}
				})().catch(() =>
					console.warn("[preview-proxy] Failed to discard canceled preview"),
				);
			};
			const navigate = (
				details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
			) => {
				if (details.isMainFrame && !details.isSameDocument) abandon();
			};
			function release() {
				clearTimeout(timer);
				jobs.delete(id);
				owner.removeListener("destroyed", abandon);
				owner.removeListener("render-process-gone", abandon);
				owner.removeListener("did-navigate", abandon);
				owner.removeListener("did-start-navigation", navigate);
			}
			jobs.set(id, job);
			owner.on("destroyed", abandon);
			owner.on("render-process-gone", abandon);
			owner.on("did-navigate", abandon);
			owner.on("did-start-navigation", navigate);
			try {
				const source = await resolveApprovedLocalMediaPath(candidate);
				if (!source || !getMediaContentType(source).startsWith("video/"))
					throw new Error("Unapproved preview source");
				cache ??= PreviewProxyCache.prepare(app.getPath("sessionData")).catch((error) => {
					cache = undefined;
					throw error;
				});
				const storage = await cache;
				if (path.dirname(source) === storage.directory)
					throw new Error("Cannot proxy a proxy");
				job.source = source;
				const key = await proxyKey(source, profile);
				const hit = await storage.find(key, scope);
				if (!hit || regenerate === true)
					job.writer = await PreviewProxyWriter.open(
						storage,
						source,
						key,
						id,
						scope,
						profile,
					);
				const sourceUrl = buildMediaUrl(base, approvedSource(id));
				if (hit && !job.writer) {
					const url = proxyUrl(id, hit, profile);
					release();
					return { id, sourceUrl, url };
				}
				job.setIdle(true);
				return { id, sourceUrl };
			} catch (error) {
				const writer = job.writer;
				job.writer = undefined;
				try {
					await writer?.finish();
				} finally {
					release();
				}
				throw error;
			}
		},
	);
	ipcMain.handle("write-preview-proxy", async (event, id, position, chunk) => {
		const { job, writer } = ownedWriter(event, id);
		if (job.native) throw new Error("Proxy is already transcoding");
		job.setIdle(false);
		try {
			job.writes++;
			await writer.write(position, chunk);
		} finally {
			job.writes--;
			job.setIdle(true);
		}
	});
	ipcMain.handle("transcode-native-preview-proxy", async (event, id) => {
		const { job, writer } = ownedWriter(event, id);
		if (job.native || job.writes) throw new Error("Invalid native preview source");
		approvedSource(id);
		const controller = new AbortController();
		let position = 0;
		const native: NonNullable<Job["native"]> = {
			controller,
			work: Promise.resolve(undefined),
			progress: 0,
		};
		job.setIdle(false);
		job.native = native;
		native.work = runNativePreviewProxy({
			openApprovedSource: () => {
				approvedSource(id);
				return writer.openNativeInput();
			},
			profile: writer.profile,
			signal: controller.signal,
			onProgress: (fraction) => {
				if (Number.isFinite(fraction))
					native.progress = Math.max(native.progress, Math.min(1, fraction));
			},
			reset: async () => {
				controller.signal.throwIfAborted();
				await writer.reset();
				position = 0;
			},
			write: async (chunk) => {
				controller.signal.throwIfAborted();
				await writer.write(position, chunk);
				position += chunk.byteLength;
			},
		});
		try {
			return await native.work;
		} finally {
			job.setIdle(true);
		}
	});
	ipcMain.handle("progress-preview-proxy", (event, id) => {
		const { job } = ownedWriter(event, id);
		return job.native?.progress ?? 0;
	});
	ipcMain.handle("finish-preview-proxy", async (event, id, keep) => {
		const { job, writer } = ownedWriter(event, id);
		// Refuse further IPC on this writer, but keep watching its owner until
		// publication settles. Only this handler now owns writer cleanup.
		job.setIdle(false);
		job.writer = undefined;
		try {
			if (keep !== true) job.native?.controller.abort();
			try {
				await job.native?.work;
			} catch (error) {
				await writer.finish();
				if (keep === true) throw error;
				return {};
			}
			const url = await writer.finish(
				keep === true ? (file) => proxyUrl(id, file, writer.profile) : undefined,
			);
			return url ? { url } : {};
		} finally {
			job.release();
		}
	});
}
