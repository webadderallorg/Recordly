import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlankRenderedFrameError, ExportFrameCapture } from "./exportFrameCapture";

// Every image here is one flat brightness. A canvas can render one value and hand the
// encoder another through GPU capture, which is the driver failure behind black exports.
type FakeCanvas = { width: number; height: number; brightness: number; gpuCapture?: number };
type Flat = { brightness: number };

function fakeContext() {
	let brightness = 0;
	return {
		clearRect: () => {
			brightness = 0;
		},
		drawImage: (source: Flat) => {
			brightness = source.brightness;
		},
		getImageData: (_x: number, _y: number, width: number, height: number) => ({
			data: new Uint8ClampedArray(width * height * 4).fill(brightness),
		}),
	};
}

beforeEach(() => {
	vi.stubGlobal("document", {
		createElement: () => ({ width: 0, height: 0, getContext: () => fakeContext() }),
	});
	vi.stubGlobal(
		"VideoFrame",
		class {
			brightness: number;
			closed = false;
			constructor(source: FakeCanvas | Uint8ClampedArray) {
				this.brightness =
					source instanceof Uint8ClampedArray
						? source[0]
						: (source.gpuCapture ?? source.brightness);
			}
			close() {
				this.closed = true;
			}
		},
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const canvas = (brightness: number, gpuCapture?: number) =>
	({ width: 64, height: 36, brightness, gpuCapture }) as unknown as HTMLCanvasElement &
		FakeCanvas;
const brightnessOf = (frame: VideoFrame) => (frame as unknown as Flat).brightness;

describe("export frame capture check", () => {
	it("switches to CPU readback when GPU capture of a rendered canvas is black", () => {
		const onDiagnostic = vi.fn();
		const onCpuReadbackFallback = vi.fn();
		const capture = new ExportFrameCapture({ onDiagnostic, onCpuReadbackFallback });
		const rendered = canvas(180, 0);
		expect(brightnessOf(capture.createFrame(rendered, { timestamp: 0 }))).toBe(0);

		expect(capture.verify(0, () => rendered, { checkCapture: true })).toBe("capture-blank");
		expect(capture.cpuReadback).toBe(true);
		expect(onCpuReadbackFallback).toHaveBeenCalledOnce();
		expect(onDiagnostic).toHaveBeenCalledWith(
			"frame-check",
			expect.objectContaining({ verdict: "capture-blank", frame: 0, captured: 0 }),
		);
		// The encoder now gets the picture the canvas rendered.
		expect(brightnessOf(capture.createFrame(rendered, { timestamp: 1 }))).toBe(180);
		for (const frame of [15, 30, 45])
			capture.verify(frame, () => rendered, { checkCapture: true });
		expect(onDiagnostic).toHaveBeenLastCalledWith(
			"frame-check",
			expect.objectContaining({ verdict: "ok", capture: "cpu-readback" }),
		);
	});

	it("reports a capture failure if CPU readback is also black while the canvas has a picture", () => {
		const capture = new ExportFrameCapture({ cpuReadback: true });
		const rendered = canvas(150, 0);
		vi.spyOn(capture, "createFrame").mockReturnValue(
			new VideoFrame(rendered, { timestamp: 0 }),
		);
		expect(() => capture.verify(0, () => rendered, { checkCapture: true })).toThrow(
			BlankRenderedFrameError,
		);
	});

	it("keeps checking capture after a dark opening", () => {
		const capture = new ExportFrameCapture();
		expect(capture.verify(0, () => canvas(0), { checkCapture: true })).toBeNull();
		expect(capture.verify(15, () => canvas(150, 0), { checkCapture: true })).toBe(
			"capture-blank",
		);
	});

	it("treats a genuinely black opening as inconclusive and stops checking", () => {
		const onDiagnostic = vi.fn();
		const capture = new ExportFrameCapture({ onDiagnostic });
		for (let frame = 0; frame <= 315; frame += 15)
			capture.verify(frame, () => canvas(2, 0), { checkCapture: true });
		expect(capture.cpuReadback).toBe(false);
		expect(onDiagnostic).toHaveBeenCalledOnce();
		expect(onDiagnostic).toHaveBeenCalledWith(
			"frame-check",
			expect.objectContaining({ verdict: "inconclusive" }),
		);
	});

	it("passes healthy GPU capture after three checks and leaves it on the GPU", () => {
		const onDiagnostic = vi.fn();
		const capture = new ExportFrameCapture({ onDiagnostic });
		const rendered = canvas(120);
		const verdicts = [0, 5, 15, 30, 45].map((frame) =>
			capture.verify(frame, () => rendered, { checkCapture: true }),
		);
		expect(verdicts).toEqual([null, null, null, "ok", null]);
		expect(capture.cpuReadback).toBe(false);
		expect(onDiagnostic).toHaveBeenCalledOnce();
	});

	it("skips the capture check for raw FFmpeg frames and starts on a remembered CPU route", () => {
		const capture = new ExportFrameCapture({ cpuReadback: true });
		const rendered = canvas(120, 0);
		expect(capture.verify(0, () => rendered, { checkCapture: false })).toBeNull();
		expect(brightnessOf(capture.createFrame(rendered, { timestamp: 0 }))).toBe(120);
	});
});
