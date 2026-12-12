import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => ({
	Sprite: vi.fn(),
	Texture: { from: vi.fn() },
}));

vi.mock("@/components/video-editor/videoPlayback/zoomTransform", () => ({
	applyZoomTransform: vi.fn(),
}));

vi.mock("./annotationRenderer", () => ({
	renderAnnotations: vi.fn(async () => undefined),
}));

vi.mock("./captionRenderer", () => ({
	renderCaptions: vi.fn(),
}));

import { renderFrame } from "./legacyFramePipeline";

type RenderFrameContext = Parameters<typeof renderFrame>[0];

describe("legacy frame pipeline cursor sizing", () => {
	it("sizes the export cursor against the camera scale of the frame being drawn", async () => {
		const cursorOverlay = {
			setCameraScale: vi.fn(),
			update: vi.fn(),
		};
		const animationState = {
			scale: 1,
			appliedScale: 1,
			progress: 0,
			focusX: 0.5,
			focusY: 0.5,
			x: 0,
			y: 0,
		};
		const maskRect = { x: 0, y: 0, width: 1920, height: 1080 };
		const context = {
			sourceRedaction: { render: vi.fn(() => null) },
			sourceRedactionTextureActive: false,
			app: { stage: {}, renderer: { render: vi.fn() } },
			videoContainer: {},
			cameraContainer: { visible: true },
			compositeCtx: {},
			currentVideoTime: 0,
			webcamMotionBlur: { reset: vi.fn() },
			updateAnimationState: vi.fn(() => {
				animationState.appliedScale = 2.5;
				return 0;
			}),
			backgroundForwardFrameSource: null,
			backgroundVideoElement: null,
			syncBackgroundFrame: vi.fn(),
			compositeWithShadows: vi.fn(),
			videoSprite: {},
			videoTextureSource: { update: vi.fn() },
			cursorOverlay,
			cursorContainer: {},
			updateLayout: vi.fn(),
			layoutCache: { stageSize: { width: 1920, height: 1080 }, maskRect },
			webcamForwardFrameSource: null,
			webcamVideoElement: null,
			syncWebcamFrame: vi.fn(),
			config: {
				width: 1920,
				height: 1080,
				videoWidth: 1920,
				videoHeight: 1080,
				showCursor: true,
				cursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5 }],
			},
			webcamMotionTimeMs: 0,
			zoomBlurFilter: null,
			motionBlurFilter: null,
			animationState,
			motionBlurState: {},
		} as unknown as RenderFrameContext;

		await renderFrame(context, { displayWidth: 1920, displayHeight: 1080 } as VideoFrame, 0);

		expect(cursorOverlay.setCameraScale).toHaveBeenCalledWith(2.5);
		expect(cursorOverlay.update).toHaveBeenCalledWith(
			[{ timeMs: 0, cx: 0.5, cy: 0.5 }],
			0,
			maskRect,
			true,
			false,
		);
		expect(cursorOverlay.setCameraScale.mock.invocationCallOrder[0]).toBeLessThan(
			cursorOverlay.update.mock.invocationCallOrder[0],
		);
	});
});
