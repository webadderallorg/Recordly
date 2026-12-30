import { CanvasSource, Texture, type VideoSource } from "pixi.js";
import { SourceRedactionCanvas } from "@/lib/exporter/sourceRedaction";
import type { CropRegion } from "../types";

type RedactionOptions = Omit<Parameters<SourceRedactionCanvas["render"]>[1], "width" | "height">;

// Decoding can finish before a portrait replay. An earlier frame may stay
// visible only if its privacy masks still describe the same source pixels.
export function resolvePreviewUpload({
	decoded,
	layoutPending,
	portrait,
	composedTimeMs,
	timeMs,
	privacyKey,
	lastPrivacyKey,
	crop,
	lastCrop,
	requestPausedFrameRefresh,
}: {
	decoded: boolean;
	layoutPending: boolean;
	portrait: boolean;
	composedTimeMs: number | null;
	timeMs: number;
	privacyKey: string;
	lastPrivacyKey: string | null;
	crop: CropRegion;
	lastCrop: CropRegion | null;
	requestPausedFrameRefresh: () => void;
}) {
	if (decoded && !layoutPending) {
		if (!portrait || composedTimeMs === timeMs) return "upload";
		// Playback can stop between the final time update and the next tick.
		// A paused privacy edit then needs an exact camera composition too.
		requestPausedFrameRefresh();
	}
	if (privacyKey !== lastPrivacyKey) return "hide";
	if (
		privacyKey !== "[]" &&
		(!lastCrop ||
			crop.x !== lastCrop.x ||
			crop.y !== lastCrop.y ||
			crop.width !== lastCrop.width ||
			crop.height !== lastCrop.height)
	)
		return "hide";
	return "retain";
}

const INVALIDATE_PAUSED_FRAME = ["seeking", "seeked", "emptied", "loadeddata", "play"];

/** Composes source privacy masks before any camera filter can sample the frame. */
export class PreviewFrameTexture {
	private readonly videoTexture: Texture;
	private readonly media: HTMLVideoElement;
	private pausedFrame: { src: string; time: number } | null = null;
	private readonly invalidate = () => {
		this.pausedFrame = null;
	};
	private redactedTexture: Texture<CanvasSource> | null = null;

	constructor(
		private readonly videoSource: VideoSource,
		private readonly redaction: Pick<
			SourceRedactionCanvas,
			"render" | "dispose"
		> = new SourceRedactionCanvas(),
	) {
		// Only the compositor may upload frames. An asynchronous video upload
		// must not put a new raw frame under the previous annotation timestamp.
		videoSource.autoUpdate = false;
		this.videoTexture = new Texture({ source: videoSource, dynamic: true });
		this.media = videoSource.resource;
		for (const event of INVALIDATE_PAUSED_FRAME)
			this.media.addEventListener(event, this.invalidate);
		videoSource.on("unload", this.invalidate);
	}

	update(video: HTMLVideoElement, options: RedactionOptions): Texture {
		const canvas = this.redaction.render(video, {
			...options,
			width: video.videoWidth,
			height: video.videoHeight,
		});
		if (!canvas) {
			// Mount, layout and the first camera composition can all request the
			// same paused pixels. Reuse only the upload, never skip redaction above.
			const paused = video.paused && !video.seeking && !video.srcObject && video.currentSrc;
			if (
				paused &&
				this.pausedFrame?.src === video.currentSrc &&
				this.pausedFrame.time === video.currentTime &&
				this.videoSource.pixelWidth === video.videoWidth &&
				this.videoSource.pixelHeight === video.videoHeight
			)
				return this.videoTexture;
			this.invalidate();
			this.videoSource.update();
			if (paused) this.pausedFrame = { src: video.currentSrc, time: video.currentTime };
			return this.videoTexture;
		}
		this.invalidate();

		if (this.redactedTexture?.source.resource !== canvas) {
			this.redactedTexture?.destroy(true);
			this.redactedTexture = new Texture({
				source: new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false }),
			});
		}
		this.redactedTexture.source.update();
		return this.redactedTexture;
	}

	dispose(): void {
		// The persistent VideoSource may already have detached its resource.
		for (const event of INVALIDATE_PAUSED_FRAME)
			this.media.removeEventListener(event, this.invalidate);
		this.videoSource.off("unload", this.invalidate);
		this.videoTexture.destroy(false);
		this.redactedTexture?.destroy(true);
		this.redactedTexture = null;
		this.redaction.dispose();
	}
}
