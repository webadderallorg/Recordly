import {
	commitEditorBlurStrength,
	previewEditorBlurStrength,
	saveEditorBlurPreference,
} from "@/components/webcam/webcamBlurPreference";

const warning = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ toast: { warning } }));

import { beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
	previous: { current: null as unknown },
	layout: [] as (() => void)[],
	effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useRef: () => hooks.previous,
	useLayoutEffect: (effect: () => void) => hooks.layout.push(effect),
	useEffect: (effect: () => void) => hooks.effects.push(effect),
}));
vi.mock("../editorPreferences", async (original) => ({
	...(await original<typeof import("../editorPreferences")>()),
	saveEditorPreferences: vi.fn(),
}));

import { DEFAULT_EDITOR_PREFERENCES, saveEditorPreferences } from "../editorPreferences";
import { DEFAULT_PADDING } from "../types";
import { useEditorPreferencesPersistence } from "./useEditorPreferencesPersistence";

type Input = Parameters<typeof useEditorPreferencesPersistence>[0];
const restoringPreferencesRef = { current: false };

function render(
	appearance: Partial<Input["appearance"]> = {},
	enabled = true,
	captureSourceKind: Input["captureSourceKind"] = "screen",
	passiveCleanup?: () => void,
) {
	hooks.layout = [];
	hooks.effects = [];
	useEditorPreferencesPersistence({
		enabled,
		restoringPreferencesRef,
		captureSourceKind,
		appearance: {
			...DEFAULT_EDITOR_PREFERENCES,
			padding: DEFAULT_PADDING,
			...appearance,
		} as Input["appearance"],
		aspectRatio: "native",
		whisperExecutablePath: null,
		whisperModelPath: null,
	});
	for (const effect of hooks.layout) effect();
	passiveCleanup?.();
	for (const effect of hooks.effects) effect();
}

beforeEach(() => {
	hooks.previous.current = null;
	restoringPreferencesRef.current = false;
	vi.clearAllMocks();
});

it("opening a project does not save its look; editing another control saves only that control", () => {
	render();
	restoringPreferencesRef.current = true;
	const webcam = { ...DEFAULT_EDITOR_PREFERENCES.webcam, shadow: 0.67 };
	render({ webcam, shadowIntensity: 0.5 });
	expect(saveEditorPreferences).not.toHaveBeenCalled();
	render({ webcam: { ...webcam, width: 55 }, shadowIntensity: 0.5 });
	expect(saveEditorPreferences).toHaveBeenCalledExactlyOnceWith({ webcam: { width: 55 } });
});

it("an explicit webcam shadow edit saves zero without overwriting other webcam preferences", () => {
	render();
	render({ webcam: { ...DEFAULT_EDITOR_PREFERENCES.webcam, shadow: 0 } });
	expect(saveEditorPreferences).toHaveBeenCalledExactlyOnceWith({ webcam: { shadow: 0 } });
});

it("smoke exports never save appearance overrides into user preferences", () => {
	render({}, false);
	render({ webcam: { ...DEFAULT_EDITOR_PREFERENCES.webcam, shadow: 0.67 } }, false);
	expect(saveEditorPreferences).not.toHaveBeenCalled();
});

it("persists the automatic zoom opt-out without overwriting the current project look", () => {
	render();
	render({ autoApplyFreshRecordingAutoZooms: false });
	expect(saveEditorPreferences).toHaveBeenCalledExactlyOnceWith({
		autoApplyFreshRecordingAutoZooms: false,
	});
});

it("remembers padding separately for screen and window recordings", () => {
	const padding = { top: 12, bottom: 12, left: 12, right: 12, linked: true };
	render({}, true, "window");
	render({ padding }, true, "window");
	expect(saveEditorPreferences).toHaveBeenLastCalledWith({ windowPadding: padding });
	hooks.previous.current = null;
	render({}, true, "screen");
	render({ padding }, true, "screen");
	expect(saveEditorPreferences).toHaveBeenLastCalledWith({ screenPadding: padding });
});

it("does not remember padding edits when the capture kind is unknown", () => {
	render({}, true, null);
	render({ padding: { top: 40, bottom: 40, left: 40, right: 40, linked: true } }, true, null);
	expect(saveEditorPreferences).not.toHaveBeenCalled();
});

it("restoring another project neither writes blur nor allows the previous retry", async ({
	onTestFinished,
}) => {
	const save = vi.fn().mockResolvedValue({ success: false });
	vi.stubGlobal("window", { electronAPI: { setRecordingPreferences: save } });
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	render();
	await saveEditorBlurPreference({ enabled: true, amount: 9 });
	const retry = warning.mock.calls[0][1].action.onClick;
	restoringPreferencesRef.current = true;
	render({
		webcam: {
			...DEFAULT_EDITOR_PREFERENCES.webcam,
			backgroundBlur: { enabled: true, amount: 18 },
		},
	});
	retry();
	expect(save).toHaveBeenCalledOnce();
});

it("ignores a failed save retry after webcam footage is replaced", async ({ onTestFinished }) => {
	const save = vi.fn().mockResolvedValue({ success: false });
	vi.stubGlobal("window", { electronAPI: { setRecordingPreferences: save } });
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	warning.mockClear();
	render({ webcam: { ...DEFAULT_EDITOR_PREFERENCES.webcam, sourcePath: "first.mp4" } });
	await saveEditorBlurPreference({ enabled: true, amount: 9 });
	const retry = warning.mock.calls[0][1].action.onClick;
	render({ webcam: { ...DEFAULT_EDITOR_PREFERENCES.webcam, sourcePath: "second.mp4" } });
	retry();
	expect(save).toHaveBeenCalledOnce();
});

it("cancels a drag before the old slider unmounts when webcam footage changes", ({
	onTestFinished,
}) => {
	const save = vi.fn().mockResolvedValue({ success: true });
	vi.stubGlobal("window", { electronAPI: { setRecordingPreferences: save } });
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	const webcam = { ...DEFAULT_EDITOR_PREFERENCES.webcam, sourcePath: "first.mp4" };
	render({ webcam });
	previewEditorBlurStrength({ enabled: true, amount: 14 });
	render({ webcam: { ...webcam, sourcePath: "second.mp4" } }, true, "screen", () =>
		commitEditorBlurStrength(14),
	);
	expect(save).not.toHaveBeenCalled();
});
