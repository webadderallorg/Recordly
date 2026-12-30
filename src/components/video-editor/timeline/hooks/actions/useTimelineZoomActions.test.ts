import { describe, expect, it, vi } from "vitest";
import { getInitialLocale } from "@/i18n/locale";
import { setActiveLocale } from "@/i18n/runtime";
import { DEFAULT_ZOOM_BLOCK_DURATION_MS } from "../../core/constants";
import { timelineNotifications } from "../utils/timelineNotifications";
import { useTimelineZoomActions } from "./useTimelineZoomActions";

vi.mock("react", () => ({
	useCallback: (callback: unknown) => callback,
	useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("../utils/timelineNotifications", () => ({
	timelineNotifications: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

type Params = Parameters<typeof useTimelineZoomActions>[0];
function setup(overrides: Partial<Params> = {}) {
	const params: Params = {
		timeline: { videoDuration: 6, totalMs: 6000, currentTimeMs: 0 },
		regions: {
			zoom: [],
			clip: [{ id: "clip", startMs: 0, endMs: 6000, sourceStartMs: 0, speed: 1 }],
		},
		cursorTelemetry: [
			{ timeMs: 0, cx: 0.5, cy: 0.5, interactionType: "move" },
			{ timeMs: 2000, cx: 0.5, cy: 0.5, interactionType: "click" },
			{ timeMs: 2050, cx: 0.5, cy: 0.5, interactionType: "mouseup" },
			{ timeMs: 6000, cx: 0.5, cy: 0.5, interactionType: "move" },
		],
		onZoomAdded: vi.fn(),
		onZoomSuggested: vi.fn(),
		...overrides,
	};
	const actions = useTimelineZoomActions(params);
	return { params, actions };
}

describe("timeline zoom availability", () => {
	it.each([
		0,
		Number.NaN,
	])("does not suggest or add zooms before valid source duration (%s)", (videoDuration) => {
		const { actions, params } = setup({
			timeline: { videoDuration, totalMs: 0, currentTimeMs: 0 },
		});
		actions.handleSuggestZooms();
		actions.addZoomAtMs(1000);
		expect(params.onZoomSuggested).not.toHaveBeenCalled();
		expect(params.onZoomAdded).not.toHaveBeenCalled();
	});

	it("keeps manual placement usable when current-source telemetry is missing", () => {
		const { actions, params } = setup({ cursorTelemetry: [] });
		actions.handleSuggestZooms();
		expect(params.onZoomSuggested).not.toHaveBeenCalled();
		actions.addZoomAtMs(1000);
		expect(params.onZoomAdded).toHaveBeenCalledWith({
			start: 1000,
			end: 1000 + DEFAULT_ZOOM_BLOCK_DURATION_MS,
		});
	});

	it("keeps the empty row clickable when cursor movement yields no suggestions", () => {
		const { actions, params } = setup({
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.1, cy: 0.1, interactionType: "move" },
				{ timeMs: 4000, cx: 0.8, cy: 0.4, interactionType: "move" },
			],
		});
		expect(actions.onApplyAutoZooms).toBeUndefined();
		expect(actions.canPlaceZoomAtMs(1000)).toBe(true);
		actions.addZoomAtMs(1000);
		expect(params.onZoomAdded).toHaveBeenCalledOnce();
	});

	it("hides the prompt when the click was trimmed away", () => {
		const { actions } = setup({
			regions: {
				zoom: [],
				clip: [{ id: "clip", startMs: 0, endMs: 2500, sourceStartMs: 3500, speed: 1 }],
			},
		});
		expect(actions.onApplyAutoZooms).toBeUndefined();
	});

	it("suggests from usable current-source telemetry once it is available", () => {
		const { actions, params } = setup();
		expect(actions.onApplyAutoZooms).toBeDefined();
		actions.onApplyAutoZooms?.();
		expect(params.onZoomSuggested).toHaveBeenCalledOnce();
	});
});

it("distinguishes loading, failed and empty activity, and localizes the number of zooms", ({
	onTestFinished,
}) => {
	onTestFinished(() => setActiveLocale(getInitialLocale()));
	setActiveLocale("zh-CN");
	vi.clearAllMocks();
	setup({ typingTelemetry: "loading" }).actions.handleSuggestTypingZooms();
	expect(timelineNotifications.info).toHaveBeenCalledExactlyOnceWith("正在加载输入活动…");
	const retry = vi.fn();
	const failed = setup({ typingTelemetry: { status: "failed", retry } });
	failed.actions.handleSuggestTypingZooms();
	expect(retry).toHaveBeenCalledOnce();
	expect(failed.params.onZoomSuggested).not.toHaveBeenCalled();
	expect(timelineNotifications.info).toHaveBeenLastCalledWith("无法加载输入活动。正在重试…");
	expect(timelineNotifications.info).toHaveBeenCalledTimes(2);
	setup({ typingTelemetry: [] }).actions.handleSuggestTypingZooms();
	expect(timelineNotifications.info).toHaveBeenLastCalledWith(
		"此录制没有输入活动记录",
		expect.stringContaining("X11"),
	);
	const { actions, params } = setup({
		typingTelemetry: [{ timeMs: 1000, cx: 0.5, cy: 0.5 }],
	});
	actions.handleSuggestTypingZooms();
	expect(params.onZoomSuggested).toHaveBeenCalledOnce();
	expect(timelineNotifications.success).toHaveBeenCalledExactlyOnceWith(
		"已根据输入活动添加 1 个缩放区域",
	);
});

it("reports when all recorded typing falls outside the retained clip", ({ onTestFinished }) => {
	onTestFinished(() => setActiveLocale(getInitialLocale()));
	setActiveLocale("en");
	vi.clearAllMocks();
	const { actions, params } = setup({
		typingTelemetry: [{ timeMs: 1000, cx: 0.5, cy: 0.5 }],
		regions: {
			zoom: [],
			clip: [{ id: "clip", startMs: 0, endMs: 2500, sourceStartMs: 3500, speed: 1 }],
		},
	});
	actions.handleSuggestTypingZooms();
	expect(params.onZoomSuggested).not.toHaveBeenCalled();
	expect(timelineNotifications.info).toHaveBeenCalledExactlyOnceWith(
		"No typing activity in the remaining footage",
	);
});
