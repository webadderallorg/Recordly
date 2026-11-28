import { EXPORT_CANVAS_COLOR_SPACE } from "./videoColorSpace";

// A 16x16 downscale is enough to tell a picture from an all-black frame.
const SAMPLE_SIZE = 16;
// Channel values at or below this are black, allowing for encoder and dither noise.
const BLANK_MAX_CHANNEL = 8;
// A frame needs at least one channel this bright before it can prove anything.
const CONTENT_MIN_CHANNEL = 24;
const CHECK_EVERY_FRAMES = 15;
const LAST_CHECKED_FRAME = 300;
const PASSES_NEEDED = 3;
// A zoom into a dark corner can render one black frame from a bright source; a broken
// renderer stays black.
const BLANK_RENDERS_NEEDED = 3;

export type FrameCheckVerdict = "ok" | "capture-blank" | "render-blank" | "inconclusive";

/** The renderer drew nothing although the source frame has a picture. */
export class BlankRenderedFrameError extends Error {
	constructor(frameIndex: number) {
		super(
			`Rendered export frame ${frameIndex} is blank although its source frame has a picture`,
		);
		this.name = "BlankRenderedFrameError";
	}
}

type FrameInit = { timestamp: number; duration?: number };

/**
 * Creates encoder input from the rendered canvas and checks the first seconds of an
 * export for black output. Some GPU drivers (older Intel graphics on Windows among
 * them) return an all-black VideoFrame from a WebGL canvas that renders correctly.
 * When that happens, capture switches to a CPU readback of the same canvas, as
 * OpenScreen does on Linux and as the Legacy pipeline's 2D compositing effectively does.
 */
export class ExportFrameCapture {
	cpuReadback: boolean;
	private passes = 0;
	private blankRenders = 0;
	private settled = false;
	private sampler: CanvasRenderingContext2D | null | undefined;
	private readback: { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } | null =
		null;

	constructor(
		private readonly options: {
			cpuReadback?: boolean;
			onDiagnostic?: (event: string, details: Record<string, unknown>) => void;
			onCpuReadbackFallback?: () => void;
		} = {},
	) {
		this.cpuReadback = options.cpuReadback === true;
	}

	/** Start checking again, for a restarted attempt. The capture mode is kept. */
	resetCheck(): void {
		this.passes = 0;
		this.blankRenders = 0;
		this.settled = false;
	}

	createFrame(canvas: HTMLCanvasElement, init: FrameInit): VideoFrame {
		if (!this.cpuReadback) {
			return new VideoFrame(canvas, {
				...init,
				colorSpace: EXPORT_CANVAS_COLOR_SPACE,
			} as VideoFrameInit);
		}
		const { width, height } = canvas;
		const context = this.ensureReadbackContext(width, height);
		context.drawImage(canvas, 0, 0);
		const pixels = context.getImageData(0, 0, width, height).data;
		return new VideoFrame(pixels, {
			format: "RGBA",
			codedWidth: width,
			codedHeight: height,
			timestamp: init.timestamp,
			duration: init.duration,
			colorSpace: EXPORT_CANVAS_COLOR_SPACE,
		});
	}

	/**
	 * Check a rendered frame before it is encoded. Switches capture to CPU readback when
	 * GPU capture is black, and throws BlankRenderedFrameError when the canvas itself is
	 * black although the source has a picture, so recovery can try another renderer.
	 */
	verify(
		frameIndex: number,
		source: VideoFrame | null,
		getCanvas: () => HTMLCanvasElement,
		{ checkCapture }: { checkCapture: boolean },
	): FrameCheckVerdict | null {
		if (this.settled || frameIndex % CHECK_EVERY_FRAMES !== 0) return null;
		if (frameIndex > LAST_CHECKED_FRAME) {
			this.settle("inconclusive", frameIndex);
			return "inconclusive";
		}
		// A check that cannot read the canvas proves nothing and must never fail the export.
		let canvas: HTMLCanvasElement;
		try {
			canvas = getCanvas();
		} catch {
			return null;
		}
		const rendered = this.brightness(canvas);
		if (rendered === null) return null;
		if (source && rendered <= BLANK_MAX_CHANNEL) {
			const sourceBrightness = this.brightness(source);
			if (sourceBrightness !== null && sourceBrightness >= CONTENT_MIN_CHANNEL) {
				if (++this.blankRenders >= BLANK_RENDERS_NEEDED) {
					this.settle("render-blank", frameIndex, { source: sourceBrightness, rendered });
					throw new BlankRenderedFrameError(frameIndex);
				}
				return null;
			}
		}
		this.blankRenders = 0;
		// A dark title card or a black screen proves nothing either way.
		if (rendered < CONTENT_MIN_CHANNEL) return null;
		if (checkCapture) {
			let captured: number | null = null;
			try {
				const frame = this.createFrame(canvas, { timestamp: 0 });
				try {
					captured = this.brightness(frame);
				} finally {
					frame.close();
				}
			} catch {
				return null;
			}
			if (captured !== null && captured <= BLANK_MAX_CHANNEL) {
				if (this.cpuReadback) {
					this.settle("render-blank", frameIndex, { rendered, captured });
					throw new BlankRenderedFrameError(frameIndex);
				}
				this.cpuReadback = true;
				this.passes = 0;
				this.options.onCpuReadbackFallback?.();
				this.report("capture-blank", frameIndex, { rendered, captured });
				return "capture-blank";
			}
		}
		this.passes++;
		if (this.passes >= PASSES_NEEDED) {
			this.settle("ok", frameIndex);
			return "ok";
		}
		return null;
	}

	private settle(
		verdict: FrameCheckVerdict,
		frame: number,
		details: Record<string, number> = {},
	) {
		this.settled = true;
		this.report(verdict, frame, details);
	}

	private report(verdict: FrameCheckVerdict, frame: number, details: Record<string, number>) {
		this.options.onDiagnostic?.("frame-check", {
			verdict,
			frame,
			capture: this.cpuReadback ? "cpu-readback" : "gpu",
			...details,
		});
	}

	/** Brightest channel of a small downscale, or null when it cannot be read. */
	private brightness(source: CanvasImageSource): number | null {
		try {
			if (this.sampler === undefined) {
				const canvas = document.createElement("canvas");
				canvas.width = SAMPLE_SIZE;
				canvas.height = SAMPLE_SIZE;
				this.sampler = canvas.getContext("2d", { willReadFrequently: true });
			}
			const sampler = this.sampler;
			if (!sampler) return null;
			sampler.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
			sampler.drawImage(source, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
			const pixels = sampler.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
			let max = 0;
			for (let index = 0; index < pixels.length; index += 4) {
				max = Math.max(max, pixels[index], pixels[index + 1], pixels[index + 2]);
			}
			return max;
		} catch {
			return null;
		}
	}

	private ensureReadbackContext(width: number, height: number): CanvasRenderingContext2D {
		if (!this.readback) {
			const canvas = document.createElement("canvas");
			const context = canvas.getContext("2d", { willReadFrequently: true });
			if (!context) throw new Error("Canvas readback is unavailable for frame capture");
			this.readback = { canvas, context };
		}
		const { canvas, context } = this.readback;
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		return context;
	}
}
