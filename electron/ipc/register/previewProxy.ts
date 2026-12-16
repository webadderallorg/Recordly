import { randomUUID } from "node:crypto";
import path from "node:path";
import { app, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	isPreviewProxyProfile,
} from "../../../src/lib/preview-proxy/profile";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import { getMediaContentType } from "../../mediaTypes";
import { isTrustedRenderer } from "../../trustedRenderer";
import { PreviewProxyCache, proxyKey } from "../preview-proxy/cache";
import { runNativePreviewProxy } from "../preview-proxy/nativeTranscode";
import { PreviewProxyWriter } from "../preview-proxy/writer";
import { resolveApprovedLocalMediaPath } from "../project/manager";
import { approvedLocalReadPaths } from "../state";

type Job = {
	owner: WebContents;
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

function proxyUrl(file: string) {
	const base = getMediaServerBaseUrl();
	if (!base) throw new Error("Preview server unavailable");
	// This is a main-generated canonical path, never a renderer-supplied filename.
	approvedLocalReadPaths.add(file);
	return buildMediaUrl(base, file);
}

export function registerPreviewProxyHandlers() {
	let cache: Promise<PreviewProxyCache> | undefined;
	const jobs = new Map<string, Job>();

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
			const id = randomUUID();
			const job: Job = { owner, release };
			const abandon = () => {
				release();
				job.native?.controller.abort();
				void (async () => {
					await job.native?.work.catch(() => undefined);
					await job.writer?.finish(false);
				})().catch(() => undefined);
			};
			const navigate = (
				details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
			) => {
				if (details.isMainFrame && !details.isSameDocument) abandon();
			};
			function release() {
				jobs.delete(id);
				owner.removeListener("destroyed", abandon);
				owner.removeListener("render-process-gone", abandon);
				owner.removeListener("did-start-navigation", navigate);
			}
			jobs.set(id, job);
			owner.on("destroyed", abandon);
			owner.on("render-process-gone", abandon);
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
				const hit = await storage.find(key);
				const sourceUrl = buildMediaUrl(base, source);
				if (!hit || regenerate === true)
					job.writer = await PreviewProxyWriter.open(storage, source, key, id, profile);
				if (!jobs.has(id) || !approvedLocalReadPaths.has(source))
					throw new Error("Preview canceled");
				if (hit && !job.writer) {
					release();
					return { id, sourceUrl, url: proxyUrl(hit) };
				}
				return { id, sourceUrl };
			} catch (error) {
				release();
				await job.writer?.finish(false);
				throw error;
			}
		},
	);
	ipcMain.handle("write-preview-proxy", async (event, id, position, chunk) => {
		const { job, writer } = ownedWriter(event, id);
		if (job.native) throw new Error("Proxy is already transcoding");
		await writer.write(position, chunk);
	});
	ipcMain.handle("transcode-native-preview-proxy", async (event, id) => {
		const { job, writer } = ownedWriter(event, id);
		const source = job.source;
		if (job.native || !source || !approvedLocalReadPaths.has(source))
			throw new Error("Invalid native preview source");
		const controller = new AbortController();
		let position = 0;
		const native: NonNullable<Job["native"]> = {
			controller,
			work: Promise.resolve(undefined),
			progress: 0,
		};
		job.native = native;
		native.work = runNativePreviewProxy({
			source,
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
		return await native.work;
	});
	ipcMain.handle("progress-preview-proxy", (event, id) => {
		const { job } = ownedWriter(event, id);
		return job.native?.progress ?? 0;
	});
	ipcMain.handle("finish-preview-proxy", async (event, id, keep) => {
		const { job, writer } = ownedWriter(event, id);
		job.release();
		if (keep !== true) job.native?.controller.abort();
		try {
			await job.native?.work;
		} catch (error) {
			await writer.finish(false);
			if (keep === true) throw error;
			return {};
		}
		const file = await writer.finish(keep === true);
		return file ? { url: proxyUrl(file) } : {};
	});
}
