import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS } from "../types";
import { usePlaybackCursorOverlay, usePlaybackRenderer } from "./usePlaybackRenderer";

const mocks = vi.hoisted(() => ({
	cleanup: undefined as (() => void) | undefined,
	preload: vi.fn().mockResolvedValue(undefined),
	setCursorReady: vi.fn(),
	initialize: vi.fn(),
	createCursorOverlay: vi.fn(),
	setReduceIdleMotion: vi.fn(),
}));
vi.mock("react", () => ({
	useRef: (current: unknown) => ({ current }),
	useState: () => [false, mocks.setCursorReady],
	useEffect: (effect: () => () => void) => {
		mocks.cleanup = effect();
	},
}));
vi.mock("pixi.js", () => ({
	Application: class {},
	Container: class {
		addChild = vi.fn();
	},
}));
vi.mock("./cursorRenderer", () => ({
	preloadCursorAssets: mocks.preload,
	DEFAULT_CURSOR_CONFIG: { dotRadius: 28 },
	PixiCursorOverlay: class {
		container = {};
		destroy = vi.fn();
		setFilterResolution = vi.fn();
		setReduceIdleMotion = mocks.setReduceIdleMotion;
		constructor(config: unknown) {
			mocks.createCursorOverlay(config);
		}
	},
}));
vi.mock("./initializePreviewRenderer", () => ({
	initializePixiRenderer: mocks.initialize,
	toRendererErrorMessage: String,
}));
vi.mock("@/lib/exporter/videoBlurFilters", () => ({
	createVideoBlurFilters: () => ({ zoom: null, motion: null }),
}));
vi.mock("@/lib/pixiApplicationLifecycle", () => ({ destroyPixiApplication: vi.fn() }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function playbackInput() {
	const ref = () => ({ current: null });
	const numberRef = { current: 1 };
	return {
		containerRef: { current: { appendChild: vi.fn() } },
		appRef: ref(),
		cameraContainerRef: ref(),
		videoEffectsContainerRef: ref(),
		zoomBlurFilterRef: ref(),
		motionBlurFilterRef: ref(),
		syncPreviewMotionBlurQuality: vi.fn(),
		videoContainerRef: ref(),
		cursorContainerRef: ref(),
		cursorOverlayRef: ref(),
		cursorSizeRef: numberRef,
		cursorStyleRef: { current: "dot" },
		cursorSmoothingRef: numberRef,
		cursorSpringStiffnessMultiplierRef: numberRef,
		cursorSpringDampingMultiplierRef: numberRef,
		cursorSpringMassMultiplierRef: numberRef,
		cursorMotionBlurRef: numberRef,
		cursorClickEffectRef: { current: "none" },
		cursorClickEffectColorRef: { current: "#ffffff" },
		cursorPerButtonClickEffectsRef: { current: DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS },
		cursorClickEffectScaleRef: numberRef,
		cursorClickEffectOpacityRef: numberRef,
		cursorClickEffectDurationMsRef: numberRef,
		cursorClickBounceRef: numberRef,
		cursorClickBounceDurationRef: numberRef,
		cursorSwayRef: numberRef,
		videoSpriteRef: ref(),
		requestPausedFrameRefresh: vi.fn(),
		setPixiReady: vi.fn(),
		setBasicPreview: vi.fn(),
		onError: vi.fn(),
	} as unknown as Parameters<typeof usePlaybackRenderer>[0] &
		Parameters<typeof usePlaybackCursorOverlay>[0];
}

it("does not allocate a GPU context after a hover preview immediately leaves", async () => {
	usePlaybackRenderer(playbackInput());
	mocks.cleanup?.();
	await Promise.resolve();
	expect(mocks.initialize).not.toHaveBeenCalled();
});

it("opens the renderer without decoding cursor images for a plain video", async () => {
	mocks.initialize.mockResolvedValueOnce({
		canvas: {},
		ticker: {},
		renderer: { resolution: 1 },
		stage: { addChild: vi.fn() },
	});
	const input = playbackInput();
	usePlaybackRenderer(input);
	const cleanup = mocks.cleanup;
	await vi.waitFor(() => expect(input.setPixiReady).toHaveBeenCalledWith(true));
	usePlaybackCursorOverlay({ ...input, pixiReady: true, cursorTelemetry: [] });
	try {
		expect(mocks.preload).not.toHaveBeenCalled();
		expect(mocks.createCursorOverlay).not.toHaveBeenCalled();
	} finally {
		cleanup?.();
	}
});

it("does not attach a late cursor overlay after the recording was closed", async () => {
	let finishLoading = () => {};
	mocks.preload.mockReturnValueOnce(
		new Promise<void>((resolve) => {
			finishLoading = resolve;
		}),
	);
	const input = playbackInput();
	input.appRef.current = {} as NonNullable<typeof input.appRef.current>;
	input.cursorContainerRef.current = {} as NonNullable<typeof input.cursorContainerRef.current>;
	usePlaybackCursorOverlay({
		...input,
		pixiReady: true,
		cursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5 }],
	});
	expect(mocks.preload).toHaveBeenCalledOnce();
	mocks.cleanup?.();
	finishLoading();
	await Promise.resolve();
	expect(mocks.createCursorOverlay).not.toHaveBeenCalled();
	expect(mocks.setCursorReady).not.toHaveBeenCalledWith(true);
});

it("updates the open preview when Reduce Motion changes and stops listening on cleanup", async () => {
	const preference = Object.assign(new EventTarget(), { matches: true });
	const changePreference = (matches: boolean) => {
		preference.matches = matches;
		preference.dispatchEvent(Object.assign(new Event("change"), { matches }));
	};
	vi.stubGlobal("window", { matchMedia: vi.fn(() => preference) });
	mocks.initialize.mockResolvedValueOnce({
		canvas: {},
		ticker: {},
		renderer: { resolution: 1 },
		stage: { addChild: vi.fn() },
	});
	const input = playbackInput();
	usePlaybackRenderer(input);
	const cleanupRenderer = mocks.cleanup;
	await vi.waitFor(() => expect(input.setPixiReady).toHaveBeenCalledWith(true));
	usePlaybackCursorOverlay({
		...input,
		pixiReady: true,
		cursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5 }],
	});
	try {
		await vi.waitFor(() => expect(mocks.setCursorReady).toHaveBeenCalledWith(true));
		expect(mocks.initialize).toHaveBeenCalledOnce();
		expect(mocks.createCursorOverlay).toHaveBeenCalledWith(
			expect.objectContaining({ reduceIdleMotion: true }),
		);
		changePreference(false);
		expect(mocks.setReduceIdleMotion).toHaveBeenLastCalledWith(false);
		changePreference(true);
		expect(mocks.setReduceIdleMotion).toHaveBeenLastCalledWith(true);
		expect(input.requestPausedFrameRefresh).toHaveBeenCalledTimes(2);
	} finally {
		mocks.cleanup?.();
		cleanupRenderer?.();
	}
	changePreference(false);
	expect(mocks.setReduceIdleMotion).toHaveBeenCalledTimes(2);
	expect(input.requestPausedFrameRefresh).toHaveBeenCalledTimes(2);
});

it("switches to basic playback if neither Pixi backend is supported", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const input = playbackInput();
	mocks.initialize.mockRejectedValueOnce(new Error("CanvasRenderer is not yet implemented"));
	usePlaybackRenderer(input);
	try {
		await vi.waitFor(() => expect(input.setBasicPreview).toHaveBeenCalledWith(true));
		expect(input.setPixiReady).not.toHaveBeenCalledWith(true);
		expect(input.onError).not.toHaveBeenCalled();
	} finally {
		mocks.cleanup?.();
		warn.mockRestore();
	}
	expect(input.setBasicPreview).toHaveBeenLastCalledWith(false);
});
