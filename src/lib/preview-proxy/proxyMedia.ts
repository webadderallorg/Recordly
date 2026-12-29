import type { StreamTargetChunk } from "mediabunny";
import { DEFAULT_PREVIEW_PROXY_PROFILE, type PreviewProxyProfile } from "./profile";
import { transcodePreviewProxy } from "./transcode";

export type PreviewProxyBridge = {
	openPreviewProxy(
		path: string,
		regenerate?: boolean,
		profile?: PreviewProxyProfile,
	): Promise<{ id: string; sourceUrl: string; url?: string }>;
	writePreviewProxy(id: string, position: number, chunk: Uint8Array): Promise<void>;
	releasePreviewProxy?(id: string): Promise<void>;
	finishPreviewProxy(id: string, keep: boolean): Promise<{ url?: string }>;
	transcodeNativePreviewProxy?(id: string): Promise<NativePreviewBackend>;
	getPreviewProxyProgress?(id: string): Promise<number>;
};

export type PreviewBackend =
	| NativePreviewBackend
	| { backend: "mediabunny" | "cache" }
	| { backend: "mediabunny-hdr"; fallback: "native-failed" };

export type PreviewMediaInfo = { width: number; height: number; duration: number };

const METADATA_TIMEOUT_MS = 15_000;
const MAX_CHUNK_SIZE = 4 * 1024 * 1024;

type PreparationStage =
	| "open"
	| "source-metadata"
	| "transcode"
	| "native-transcode"
	| "worker-hdr"
	| "publish"
	| "validate";

export class PreviewProxyPreparationError extends Error {
	constructor(
		readonly stage: PreparationStage,
		readonly preparationCause: unknown,
	) {
		super("Preview proxy preparation failed");
	}
}

export function previewProxyFailureDetails(error: unknown) {
	const failure = error instanceof PreviewProxyPreparationError ? error : null;
	const cause = failure?.preparationCause;
	// Never log the exception message: IPC and fetch errors can include the
	// recording path or a signed local media URL.
	const name = cause instanceof Error ? cause.name : "";
	const knownNames = [
		"AbortError",
		"DataError",
		"EncodingError",
		"InvalidStateError",
		"NetworkError",
		"NotSupportedError",
		"OperationError",
		"SecurityError",
		"TimeoutError",
	];
	return {
		stage: failure?.stage ?? "unknown",
		error: knownNames.includes(name) ? name : "Error",
	};
}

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

function runNativeProxy(
	bridge: PreviewProxyBridge,
	id: string,
	signal: AbortSignal,
	onProgress?: (fraction: number) => void,
) {
	const transcode = bridge.transcodeNativePreviewProxy;
	if (!transcode) throw new Error("Native tone mapping unavailable");
	signal.throwIfAborted();
	return new Promise<NativePreviewBackend>((resolve, reject) => {
		let live = true;
		let polling = false;
		const stop = () => {
			live = false;
			clearInterval(timer);
			signal.removeEventListener("abort", onAbort);
		};
		const onAbort = () => {
			stop();
			reject(signal.reason);
		};
		const timer = setInterval(() => {
			if (polling || !bridge.getPreviewProxyProgress) return;
			polling = true;
			void bridge
				.getPreviewProxyProgress(id)
				.then(
					(value) => {
						if (live) onProgress?.(value);
					},
					() => undefined,
				)
				.finally(() => {
					polling = false;
				});
		}, 250);
		signal.addEventListener("abort", onAbort, { once: true });
		void Promise.resolve()
			.then(() => transcode(id))
			.then(
				(backend) => {
					stop();
					resolve(backend);
				},
				(error) => {
					stop();
					reject(error);
				},
			);
	});
}

function workerTarget(bridge: PreviewProxyBridge, id: string, signal: AbortSignal) {
	return new WritableStream<StreamTargetChunk>({
		write: async ({ position, data }) => {
			for (let offset = 0; offset < data.length; offset += MAX_CHUNK_SIZE) {
				signal.throwIfAborted();
				await bridge.writePreviewProxy(
					id,
					position + offset,
					data.subarray(offset, offset + MAX_CHUNK_SIZE),
				);
			}
		},
	});
}

export async function preparePreviewProxy({
	bridge,
	path,
	regenerate = false,
	profile = DEFAULT_PREVIEW_PROXY_PROFILE,
	sourceInfo,
	signal,
	onProgress,
	onBackend,
}: {
	bridge: PreviewProxyBridge;
	path: string;
	regenerate?: boolean;
	profile?: PreviewProxyProfile;
	sourceInfo?: PreviewMediaInfo;
	signal: AbortSignal;
	onProgress?: (fraction: number) => void;
	onBackend?: (backend: PreviewBackend) => void;
}) {
	signal.throwIfAborted();
	let stage: PreparationStage = "open";
	let ownedId: string | null = null;
	let publishedId: string | null = null;
	try {
		let session = await bridge.openPreviewProxy(path, regenerate, profile);
		ownedId = session.url ? null : session.id;
		if (session.url) publishedId = session.id;
		signal.throwIfAborted();
		stage = "source-metadata";
		const source = sourceInfo ?? (await readPreviewMediaInfo(session.sourceUrl, signal));
		let url = session.url;
		let backend: PreviewBackend = { backend: url ? "cache" : "mediabunny" };
		if (!url) {
			stage = "transcode";
			try {
				await transcodePreviewProxy({
					source: session.sourceUrl,
					profile,
					target: workerTarget(bridge, session.id, signal),
					signal,
					onProgress,
				});
			} catch (error) {
				if (!(error instanceof Error) || error.name !== "PreviewProxyHdrError") throw error;
				// The worker identifies HDR before it starts muxing, so the existing
				// cache writer is still empty. Never mix bytes from two encoders.
				stage = "native-transcode";
				try {
					backend = await runNativeProxy(bridge, session.id, signal, onProgress);
					onProgress?.(1);
				} catch {
					signal.throwIfAborted();
					// Some packaged FFmpeg builds lack a software AV1 decoder. Discard
					// all native output before letting Chromium decode the original.
					stage = "worker-hdr";
					await bridge.finishPreviewProxy(session.id, false);
					ownedId = null;
					signal.throwIfAborted();
					session = await bridge.openPreviewProxy(path, true, profile);
					ownedId = session.id;
					await transcodePreviewProxy({
						source: session.sourceUrl,
						profile,
						target: workerTarget(bridge, session.id, signal),
						signal,
						onProgress,
						toneMapHdr: true,
					});
					backend = { backend: "mediabunny-hdr", fallback: "native-failed" };
				}
			}
			signal.throwIfAborted();
			stage = "publish";
			({ url } = await bridge.finishPreviewProxy(session.id, true));
			if (url) publishedId = session.id;
			ownedId = null;
		}
		stage = "validate";
		if (!url || !previewMatchesSource(source, await readPreviewMediaInfo(url, signal))) {
			throw new Error("The proxy does not match the original video");
		}
		onBackend?.(backend);
		signal.throwIfAborted();
		publishedId = null;
		return { url, id: session.id };
	} catch (error) {
		signal.throwIfAborted();
		throw new PreviewProxyPreparationError(stage, error);
	} finally {
		if (publishedId) await bridge.releasePreviewProxy?.(publishedId).catch(() => undefined);
		if (ownedId) {
			await bridge.finishPreviewProxy(ownedId, false).catch(() => undefined);
		}
	}
}
