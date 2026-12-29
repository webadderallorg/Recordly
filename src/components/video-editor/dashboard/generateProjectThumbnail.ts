import { FrameRenderer } from "@/lib/exporter/frameRenderer";
import { PROJECT_THUMBNAIL_FRAME } from "@/lib/projectThumbnail";
import { captureProjectThumbnailCanvas } from "@/lib/projectThumbnailCanvas";
import type { ProjectPreviewData } from "@/types/projectPreview";

import { normalizeProjectEditor } from "../projectPersistence";
import { type CursorTelemetryPoint, getClipSourceStartMs, sortClipRegions } from "../types";

import type { GeneratedProjectThumbnail } from "./projectThumbnailCache";

export async function generateProjectThumbnail(
	sourceUrl: string,
	metadata: ProjectPreviewData | null,
	signal?: AbortSignal,
): Promise<GeneratedProjectThumbnail> {
	signal?.throwIfAborted();
	const editor = metadata ? normalizeProjectEditor(metadata.project.editor) : null;
	const clip = editor ? sortClipRegions(editor.clipRegions)[0] : null;
	const sourceSeconds = clip ? getClipSourceStartMs(clip) / 1000 : 0;

	const video = document.createElement("video");
	let renderer: FrameRenderer | null = null;
	let frame: VideoFrame | null = null;
	let expired = false;
	const checkDeadline = () => {
		signal?.throwIfAborted();
		if (expired) throw new Error("Thumbnail render timed out");
	};
	// Both the hard deadline and the render's finally path own cleanup; a
	// late completion must not release the same GPU resources twice.
	let released = false;
	const cleanup = () => {
		if (released) return;
		released = true;
		frame?.close();
		frame = null;
		renderer?.destroy();
		video.onloadeddata = video.onseeked = video.onerror = null;
		video.removeAttribute("src");
		video.load();
	};
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timeout = setTimeout(() => {
			expired = true;
			reject(new Error("Thumbnail render timed out"));
		}, 15000);
	});
	const render = async (): Promise<GeneratedProjectThumbnail> => {
		try {
			video.muted = true;
			video.preload = "auto";
			video.crossOrigin = "anonymous";
			await new Promise<void>((resolve, reject) => {
				const finish = (error?: Error) => {
					clearTimeout(decodeTimeout);
					signal?.removeEventListener("abort", cancel);
					video.onloadeddata = video.onseeked = video.onerror = null;
					error ? reject(error) : resolve();
				};
				const decodeTimeout = window.setTimeout(
					() => finish(new Error("Thumbnail decode timed out")),
					15000,
				);
				// Interrupt decoding immediately. Once the compositor is in use,
				// check cancellation between stages, keeping the hard deadline.
				const cancel = () => finish(signal?.reason);
				signal?.addEventListener("abort", cancel, { once: true });
				video.onerror = () => finish(new Error("Thumbnail source unavailable"));
				video.onloadeddata = () => {
					if (sourceSeconds > 0) {
						video.onseeked = () => finish();
						video.currentTime = sourceSeconds;
					} else finish();
				};
				video.src = sourceUrl;
			});
			checkDeadline();
			if (!video.videoWidth || !video.videoHeight)
				throw new Error("Thumbnail source has no frame");
			const duration = video.duration;
			if (editor && metadata) {
				// Cursor positions live in the recording sidecar, outside saved editor settings.
				let cursorTelemetry: CursorTelemetryPoint[] = [];
				try {
					const result = await window.electronAPI?.getCursorTelemetry?.(
						metadata.project.videoPath,
					);
					if (result?.success) cursorTelemetry = result.samples;
				} catch {
					// Missing sidecars must not prevent the rest of the preview from rendering.
				}
				checkDeadline();
				const renderSize = PROJECT_THUMBNAIL_FRAME;
				renderer = new FrameRenderer({
					...editor,
					cursorTelemetry,
					timelineEffects: true,
					preferMediaElementSampling: true,
					...renderSize,
					videoWidth: video.videoWidth,
					videoHeight: video.videoHeight,
					showShadow: editor.shadowIntensity > 0,
					webcamUrl: metadata?.webcamUrl,
				});
				try {
					await renderer.initialize();
				} finally {
					// Pixi can attach a new app after deadline cleanup ran while
					// initialize was awaiting it. Dispose that late allocation too.
					if (released) renderer.destroy();
				}
				checkDeadline();

				frame = new VideoFrame(video, { timestamp: sourceSeconds * 1_000_000 });
				await renderer.renderFrame(
					frame,
					sourceSeconds * 1_000_000,
					sourceSeconds * 1_000_000,
					undefined,
					(clip?.startMs ?? 0) * 1000,
				);
				checkDeadline();
				return {
					url: captureProjectThumbnailCanvas(
						renderer.getCanvas(),
						renderSize.width,
						renderSize.height,
					),
					duration,
				};
			}
			return {
				url: captureProjectThumbnailCanvas(
					video,
					video.videoWidth,
					video.videoHeight,
					true,
				),
				duration,
			};
		} finally {
			cleanup();
		}
	};
	try {
		return await Promise.race([render(), deadline]);
	} finally {
		expired = true;
		clearTimeout(timeout);
		cleanup();
	}
}
