import { randomUUID } from "node:crypto";
import path from "node:path";
import { app, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import { getMediaContentType } from "../../mediaTypes";
import { isTrustedRenderer } from "../../trustedRenderer";
import { PreviewProxyCache, proxyKey } from "../preview-proxy/cache";
import { PreviewProxyWriter } from "../preview-proxy/writer";
import { resolveApprovedLocalMediaPath } from "../project/manager";
import { approvedLocalReadPaths } from "../state";

type Job = {
	owner: WebContents;
	release: () => void;
	writer?: PreviewProxyWriter;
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
		return { writer: job.writer, release: job.release };
	}

	ipcMain.handle(
		"open-preview-proxy",
		async (event, candidate: unknown, regenerate?: boolean) => {
			const owner = trustedOwner(event);
			const base = getMediaServerBaseUrl();
			if (
				!base ||
				typeof candidate !== "string" ||
				!path.isAbsolute(candidate) ||
				jobs.size >= 2
			)
				throw new Error("Preview proxy unavailable");

			// Watch before the first await: a reload can race even the source stat.
			const id = randomUUID();
			const job: Job = { owner, release };
			const abandon = () => {
				release();
				void job.writer?.finish(false).catch(() => undefined);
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
				const key = await proxyKey(source);
				const hit = await storage.find(key);
				const sourceUrl = buildMediaUrl(base, source);
				if (!hit || regenerate === true)
					job.writer = await PreviewProxyWriter.open(storage, source, key, id);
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
	ipcMain.handle("write-preview-proxy", async (event, id, position, chunk) =>
		ownedWriter(event, id).writer.write(position, chunk),
	);
	ipcMain.handle("finish-preview-proxy", async (event, id, keep) => {
		const job = ownedWriter(event, id);
		job.release();
		const file = await job.writer.finish(keep === true);
		return file ? { url: proxyUrl(file) } : {};
	});
}
