import type { StreamTargetChunk } from "mediabunny";
import type { PreviewProxyProfile } from "./profile";

export interface ProxySourceMetadata {
	width: number;
	height: number;
	/** Original timeline length in seconds. */
	duration: number;
}

export interface ProxyJob {
	/** A range-capable local media URL, or a file-backed Blob. */
	source: string | Blob;
	profile?: PreviewProxyProfile;
	target: WritableStream<StreamTargetChunk>;
	/** Use Chromium's SDR canvas if native HDR conversion was unavailable. */
	toneMapHdr?: boolean;
}

export type ProxyEvent =
	| { type: "progress"; fraction: number }
	| { type: "done"; metadata: ProxySourceMetadata }
	| { type: "error"; name: string; message: string };

export async function transcodePreviewProxy({
	source,
	target,
	profile,
	toneMapHdr,
	signal,
	onProgress,
}: ProxyJob & {
	signal: AbortSignal;
	onProgress?: (fraction: number) => void;
}): Promise<ProxySourceMetadata> {
	signal.throwIfAborted();
	const worker = new Worker(new URL("./transcode.worker.ts", import.meta.url), {
		type: "module",
	});
	// Keep the final sink on this side of the transfer: worker completion alone
	// doesn't mean the last positional write has reached disk.
	const { readable, writable } = new TransformStream<StreamTargetChunk>();
	const controller = new AbortController();
	const abort = () => controller.abort(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	const drained = readable.pipeTo(target, { signal: controller.signal });

	try {
		const completed = new Promise<ProxySourceMetadata>((resolve, reject) => {
			worker.onmessage = ({ data }: MessageEvent<ProxyEvent>) => {
				if (data.type === "done") resolve(data.metadata);
				else if (data.type === "error") reject(new DOMException(data.message, data.name));
				else onProgress?.(data.fraction);
			};
			worker.onerror = (error) => reject(new Error(error.message));
			worker.onmessageerror = () => reject(new Error("Invalid preview proxy response"));
			worker.postMessage(
				{ source, target: writable, toneMapHdr, profile } satisfies ProxyJob,
				[writable],
			);
		});
		const [metadata] = await Promise.all([completed, drained]);
		signal.throwIfAborted();
		onProgress?.(1);
		return metadata;
	} finally {
		// Terminating this single-use worker cancels even an in-flight metadata read.
		worker.terminate();
		signal.removeEventListener("abort", abort);
		controller.abort();
		await drained.catch(() => undefined);
	}
}
