import type { WebcamBackgroundBlurSettings } from "@/lib/webcamBackgroundBlur";
import { WebcamBackgroundBlurEngine } from "@/lib/webcamBackgroundBlurEngine";

/** ForwardFrameSource preserves the selected frame timestamp in microseconds,
 * even when several output samples select the same frame. */
export function webcamBlurFrameKey(
	decoded: VideoFrame | null,
	video: HTMLVideoElement | null,
	target: number,
): string {
	if (decoded && Number.isFinite(decoded.timestamp)) return `decoded:${decoded.timestamp}`;
	const seconds = video && Number.isFinite(video.currentTime) ? video.currentTime : target;
	return `media:${seconds.toFixed(6)}`;
}

export class WebcamExportBlur {
	private disposed = false;
	private readonly engine = new WebcamBackgroundBlurEngine();
	private failed = false;
	private staging?: HTMLCanvasElement;
	async process<T extends CanvasImageSource>(
		source: T,
		width: number,
		height: number,
		frameKey: string,
		blur: WebcamBackgroundBlurSettings,
		onWarning?: () => void,
	): Promise<T | HTMLCanvasElement> {
		if (this.disposed) throw new DOMException("Export cancelled", "AbortError");
		if (this.failed || !blur.enabled) return source;
		try {
			let input: HTMLVideoElement | HTMLCanvasElement;
			if (
				(typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) ||
				(typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement)
			)
				input = source;
			else {
				this.staging ??= document.createElement("canvas");
				const staging = this.staging;
				if (staging.width !== width) staging.width = width;
				if (staging.height !== height) staging.height = height;
				const ctx = staging.getContext("2d");
				if (!ctx) throw new Error("Webcam frame staging failed");
				ctx.drawImage(source, 0, 0, width, height);
				input = staging;
			}
			const processed = await this.engine.processFrame(input, {
				amount: blur.amount,
				frameKey,
			});
			if (processed && !this.disposed) return processed;
		} catch (error) {
			console.warn("Webcam background blur unavailable", error);
		}
		if (this.disposed) throw new DOMException("Export cancelled", "AbortError");
		// External destinations can reject the raw fallback. Only remember it once
		// the caller has allowed this renderer to use the unprocessed source.
		onWarning?.();
		this.failed = true;
		return source;
	}
	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.engine.dispose();
		this.staging = undefined;
	}
}
