import type { StreamTargetChunk } from "mediabunny";
import { transcodePreviewProxy } from "./transcode";

export type PreviewProxyBridge = {
	openPreviewProxy(
		path: string,
		regenerate?: boolean,
	): Promise<{ id: string; sourceUrl: string; url?: string }>;
	writePreviewProxy(id: string, position: number, chunk: Uint8Array): Promise<void>;
	finishPreviewProxy(id: string, keep: boolean): Promise<{ url?: string }>;
};

export type PreviewMediaInfo = { width: number; height: number; duration: number };

const METADATA_TIMEOUT_MS = 15_000;
const MAX_CHUNK_SIZE = 4 * 1024 * 1024;

export function readPreviewMediaInfo(url: string, signal: AbortSignal): Promise<PreviewMediaInfo> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const video = document.createElement("video");
		video.preload = "metadata";
		const cleanup = () => {
			clearTimeout(timeout);
			signal.removeEventListener("abort", onAbort);
			video.removeEventListener("loadedmetadata", onLoaded);
			video.removeEventListener("error", onError);
			video.removeAttribute("src");
			video.load();
		};
		const fail = (error: unknown) => {
			cleanup();
			reject(error);
		};
		const onAbort = () => fail(signal.reason);
		const onError = () => fail(new Error("Could not read preview video metadata"));
		const onLoaded = () => {
			const { videoWidth: width, videoHeight: height, duration } = video;
			if (width <= 0 || height <= 0 || !Number.isFinite(duration) || duration <= 0) {
				onError();
				return;
			}
			cleanup();
			resolve({ width, height, duration });
		};
		const timeout = setTimeout(onError, METADATA_TIMEOUT_MS);
		signal.addEventListener("abort", onAbort, { once: true });
		video.addEventListener("loadedmetadata", onLoaded, { once: true });
		video.addEventListener("error", onError, { once: true });
		video.src = url;
	});
}

export function previewMatchesSource(original: PreviewMediaInfo, proxy: PreviewMediaInfo) {
	// Allow one low-frame-rate frame and rounding of an odd display dimension.
	// Keep the source timeline and original display aspect ratio as authoritative.
	const aspectDrift = Math.abs(proxy.width * original.height - proxy.height * original.width);
	return (
		Math.abs(original.duration - proxy.duration) <= 0.083 &&
		aspectDrift <= 2 * Math.max(original.width, original.height)
	);
}

export async function preparePreviewProxy({
	bridge,
	path,
	regenerate,
	sourceInfo,
	signal,
	onProgress,
}: {
	bridge: PreviewProxyBridge;
	path: string;
	regenerate?: boolean;
	sourceInfo?: PreviewMediaInfo;
	signal: AbortSignal;
	onProgress?: (fraction: number) => void;
}): Promise<string> {
	signal.throwIfAborted();
	const session = await (regenerate
		? bridge.openPreviewProxy(path, true)
		: bridge.openPreviewProxy(path));
	let owned = !session.url;
	try {
		signal.throwIfAborted();
		const source = sourceInfo ?? (await readPreviewMediaInfo(session.sourceUrl, signal));
		let url = session.url;
		if (!url) {
			const target = new WritableStream<StreamTargetChunk>({
				write: async ({ position, data }) => {
					for (let offset = 0; offset < data.length; offset += MAX_CHUNK_SIZE) {
						signal.throwIfAborted();
						await bridge.writePreviewProxy(
							session.id,
							position + offset,
							data.subarray(offset, offset + MAX_CHUNK_SIZE),
						);
					}
				},
			});
			await transcodePreviewProxy({ source: session.sourceUrl, target, signal, onProgress });
			signal.throwIfAborted();
			({ url } = await bridge.finishPreviewProxy(session.id, true));
			owned = false;
		}
		if (!url || !previewMatchesSource(source, await readPreviewMediaInfo(url, signal))) {
			throw new Error("The proxy does not match the original video");
		}
		return url;
	} finally {
		if (owned) {
			await bridge.finishPreviewProxy(session.id, false).catch(() => undefined);
		}
	}
}
