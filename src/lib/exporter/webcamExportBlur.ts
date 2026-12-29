import { WebcamBackgroundBlurEngine } from "@/lib/webcamBackgroundBlurEngine";
import type { WebcamBackgroundBlurSettings } from "@/lib/webcamBackgroundBlur";

export class WebcamExportBlur {
	private readonly engine = new WebcamBackgroundBlurEngine();
	private failed = false;
	private staging?: HTMLCanvasElement;
	async process<T extends CanvasImageSource>(
		source: T,
		width: number,
		height: number,
		time: number,
		blur: WebcamBackgroundBlurSettings,
		onWarning?: () => void,
	): Promise<T | HTMLCanvasElement> {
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
				frameKey: `export:${time.toFixed(6)}`,
			});
			if (processed) return processed;
		} catch (error) {
			console.warn("Webcam background blur unavailable", error);
		}
		this.failed = true;
		onWarning?.();
		return source;
	}
	dispose() {
		this.engine.dispose();
		this.staging = undefined;
	}
}
