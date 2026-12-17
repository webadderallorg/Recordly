import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS } from "../types";
import { usePlaybackRenderer } from "./usePlaybackRenderer";

const mocks = vi.hoisted(() => ({
	cleanup: undefined as (() => void) | undefined,
	preload: vi.fn(),
	initialize: vi.fn(),
	createCursorOverlay: vi.fn(),
	setReduceIdleMotion: vi.fn(),
}));
vi.mock("react", () => ({
	useRef: (current: unknown) => ({ current }),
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
		setCursorReady: vi.fn(),
		setBasicPreview: vi.fn(),
		onError: vi.fn(),
	} as unknown as Parameters<typeof usePlaybackRenderer>[0];
}

it("does not allocate a GPU context for an immediately detached hover", async () => {
	usePlaybackRenderer(playbackInput());
	mocks.cleanup?.();
	await Promise.resolve();
	expect(mocks.initialize).not.toHaveBeenCalled();
	expect(mocks.preload).not.toHaveBeenCalled();
});

it.each([
	true,
	false,
])("opens video before slow cursors and respects teardown (mounted=%s)", async (stayMounted) => {
	vi.stubGlobal("window", { matchMedia: () => new EventTarget() });
	let finishLoading = () => {};
	mocks.preload.mockReturnValueOnce(
		new Promise<void>((resolve) => {
			finishLoading = resolve;
		}),
	);
	mocks.initialize.mockResolvedValueOnce({
		canvas: {},
		ticker: {},
		renderer: { resolution: 1 },
		stage: { addChild: vi.fn() },
	});
	const input = playbackInput();
	usePlaybackRenderer(input);
	try {
		await vi.waitFor(() => expect(input.setPixiReady).toHaveBeenCalledWith(true));
		expect(mocks.createCursorOverlay).not.toHaveBeenCalled();
		if (!stayMounted) mocks.cleanup?.();
		finishLoading();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mocks.createCursorOverlay).toHaveBeenCalledTimes(stayMounted ? 1 : 0);
		if (stayMounted) expect(input.setCursorReady).toHaveBeenCalledWith(true);
		else expect(input.setCursorReady).not.toHaveBeenCalledWith(true);
	} finally {
		if (stayMounted) mocks.cleanup?.();
	}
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
	try {
		await vi.waitFor(() => expect(input.setPixiReady).toHaveBeenCalledWith(true));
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
