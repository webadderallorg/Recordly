import { ProgressBar } from "@heroui/react";
import {
	Children,
	type ComponentProps,
	type ElementType,
	isValidElement,
	type ReactElement,
	type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import * as choicesModule from "@/components/ui/choice-group";
import { ChoiceGroup } from "@/components/ui/choice-group";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import * as preferences from "../editorPreferences";
import { DEFAULT_EDITOR_PREFERENCES } from "../editorPreferences";
import { useVideoEditorPresets } from "../presets/useVideoEditorPresets";
import { SliderControl } from "../SliderControl";
import { useAppearanceState } from "../state/useAppearanceState";
import { useTimelineState } from "../state/useTimelineState";
import {
	type CropRegion,
	DEFAULT_AUTO_CAPTION_SETTINGS,
	DEFAULT_WEBCAM_ROUNDNESS,
	DEFAULT_WEBCAM_SIZE,
	type WebcamOverlaySettings,
} from "../types";
import { WebcamCropControl } from "../WebcamCropControl";
import { BackgroundSettings } from "./BackgroundSettings";
import { CaptionGenerationSettings } from "./CaptionGenerationSettings";
import { CursorClickEffectCards } from "./CursorAppearancePreviews";
import { WebcamSettings } from "./WebcamSettings";

const warning = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ toast: { warning, success: vi.fn() } }));
const language = vi.hoisted(() => ({ locale: "en" }));
vi.mock("@/hooks/useWebcamBackgroundBlurStatus", () => ({
	useWebcamBackgroundBlurStatus: () => ({ status: "idle", retry: vi.fn() }),
}));
vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({
		locale: language.locale,
		t: (key: string, fallback?: string) => fallback ?? key,
	}),
	useScopedT: () => (key: string, fallback?: string) => fallback ?? key,
}));

// Inspect each section's controlled UI contract without substituting its UI components.
function elements(tree: ReactNode): ReactElement<{ children?: ReactNode }>[] {
	return Children.toArray(tree).flatMap((child) =>
		isValidElement<{ children?: ReactNode }>(child)
			? [child, ...elements(child.props.children)]
			: [],
	);
}

function control<T extends ElementType>(
	tree: ReactNode,
	type: T,
	match: (props: ComponentProps<T>) => boolean = () => true,
): ComponentProps<T> {
	const element = elements(tree).find(
		(node) => node.type === type && match(node.props as ComponentProps<T>),
	);
	expect(element, "Expected the section to expose this control").toBeDefined();
	return element!.props as ComponentProps<T>;
}

function webcamView(overrides: Partial<ComponentProps<typeof WebcamSettings>> = {}) {
	const webcam: WebcamOverlaySettings = {
		...DEFAULT_EDITOR_PREFERENCES.webcam,
		enabled: true,
		sourcePath: "/recordings/camera.mp4",
		shape: "squircle",
		width: 40,
		height: 40,
		size: 40,
		timeOffsetMs: 75,
		visibleRanges: [{ startMs: 100, endMs: 2500 }],
	};
	return WebcamSettings({
		advanced: true,
		webcam,
		webcamPreviewSrc: "preview.mp4",
		webcamPreviewCurrentTime: 2,
		webcamPlayheadMs: 2000,
		webcamPreviewPlaying: true,
		...overrides,
	});
}

function captionView(overrides: Partial<ComponentProps<typeof CaptionGenerationSettings>> = {}) {
	return CaptionGenerationSettings({
		advanced: true,
		captionCueCount: 2,
		autoCaptionSettings: { ...DEFAULT_AUTO_CAPTION_SETTINGS, fontFamily: "Saved font" },
		whisperModelPath: "/models/small.bin",
		whisperModelDownloadStatus: "downloaded",
		whisperModelDownloadProgress: 100,
		isGeneratingCaptions: false,
		...overrides,
	});
}

beforeEach(() => {
	language.locale = "en";
});

describe("webcam settings controls", () => {
	it.each([
		"rejected",
		"unsuccessful",
	])("keeps the editor blur and retries a failed save (%s)", async (failure) => {
		const setRecordingPreferences = vi.fn().mockResolvedValue({ success: true });
		if (failure === "rejected")
			setRecordingPreferences.mockRejectedValueOnce(new Error("IPC unavailable"));
		else setRecordingPreferences.mockResolvedValueOnce({ success: false });
		const onWebcamChange = vi.fn();
		vi.stubGlobal("window", { electronAPI: { setRecordingPreferences } });
		warning.mockClear();
		try {
			const tree = webcamView({ onWebcamChange });
			const toggle = control(
				tree,
				Switch,
				(p) => p["aria-label"] === "effects.webcamBackgroundBlur",
			);
			toggle.onCheckedChange?.(true);
			await Promise.resolve();
			expect(warning).toHaveBeenCalledOnce();
			const retry = warning.mock.calls[0][1].action.onClick;
			retry();
			retry();
			expect(onWebcamChange).toHaveBeenCalledOnce();
			const choice = onWebcamChange.mock.calls[0][0].backgroundBlur;
			expect(choice.enabled).toBe(true);
			expect(setRecordingPreferences.mock.calls).toEqual([
				[{ webcamBackgroundBlur: choice }],
				[{ webcamBackgroundBlur: choice }],
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses the same retry for presets and discards errors superseded by another edit", async () => {
		const choice = { enabled: true, amount: 18 };
		const preset = vi.spyOn(preferences, "loadEditorPresets").mockReturnValue([
			{
				id: "blur",
				name: "Blur",
				createdAt: "",
				updatedAt: "",
				snapshot: preferences.normalizeEditorPresetSnapshot({
					webcam: { ...DEFAULT_EDITOR_PREFERENCES.webcam, backgroundBlur: choice },
				}),
			},
		]);
		const older = Promise.withResolvers<{ success: boolean }>();
		const save = vi
			.fn()
			.mockResolvedValue({ success: true })
			.mockReturnValueOnce(older.promise)
			.mockResolvedValueOnce({ success: false })
			.mockResolvedValueOnce({ success: false });
		vi.stubGlobal("window", { electronAPI: { setRecordingPreferences: save } });
		warning.mockClear();
		let apply!: (id: string) => void;
		function Editor() {
			apply = useVideoEditorPresets({
				t: (key) => key,
				appearance: useAppearanceState(DEFAULT_EDITOR_PREFERENCES),
				timeline: useTimelineState(),
				aspectRatio: "native",
				setAspectRatio: vi.fn(),
				captureSourceKind: "screen",
			}).handleApplyEditorPreset;
			return null;
		}
		try {
			renderToStaticMarkup(<Editor />);
			expect(save).not.toHaveBeenCalled();
			const tree = webcamView({ onWebcamChange: vi.fn() });
			const toggle = control(
				tree,
				Switch,
				(p) => p["aria-label"] === "effects.webcamBackgroundBlur",
			);
			toggle.onCheckedChange?.(true);
			apply("blur");
			older.resolve({ success: false });
			await Promise.resolve();
			expect(warning).toHaveBeenCalledOnce();
			warning.mock.calls[0][1].action.onClick();
			await Promise.resolve();
			expect(save).toHaveBeenCalledTimes(3);
			expect(save).toHaveBeenLastCalledWith({ webcamBackgroundBlur: choice });
			const retry = warning.mock.calls[1][1].action.onClick;
			const preview = webcamView({
				onWebcamChange: vi.fn(),
				webcam: {
					...DEFAULT_EDITOR_PREFERENCES.webcam,
					enabled: true,
					sourcePath: "clip.mp4",
					backgroundBlur: choice,
				},
			});
			const strength = control(
				preview,
				SliderControl,
				(p) => p.label === "effects.webcamBackgroundBlurStrength",
			);
			strength.onChange(14);
			retry();
			expect(save).toHaveBeenCalledTimes(3);

			// The preset can be applied by an agent before the pointer is released.
			apply("blur");
			strength.onCommit?.(14);
			expect(save).toHaveBeenCalledTimes(4);
			expect(save).toHaveBeenLastCalledWith({ webcamBackgroundBlur: choice });
			// A subsequent drag remains eligible, even at the same strength.
			strength.onChange(14);
			strength.onCommit?.(14);
			expect(save).toHaveBeenCalledTimes(5);
			expect(save).toHaveBeenLastCalledWith({
				webcamBackgroundBlur: { enabled: true, amount: 14 },
			});
		} finally {
			preset.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("applies blur to the current webcam and saves the preference", () => {
		const setRecordingPreferences = vi.fn().mockResolvedValue({ success: true });
		const onWebcamChange = vi.fn();
		vi.stubGlobal("window", { electronAPI: { setRecordingPreferences } });
		try {
			const tree = webcamView({ onWebcamChange });
			const blur = control(
				tree,
				Switch,
				(props) => props["aria-label"] === "effects.webcamBackgroundBlur",
			);
			expect(blur.checked).toBe(false);
			blur.onCheckedChange?.(true);
			const backgroundBlur = {
				...DEFAULT_EDITOR_PREFERENCES.webcam.backgroundBlur,
				enabled: true,
			};
			expect(onWebcamChange).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ backgroundBlur, sourcePath: "/recordings/camera.mp4" }),
			);
			expect(setRecordingPreferences).toHaveBeenCalledExactlyOnceWith({
				webcamBackgroundBlur: backgroundBlur,
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("previews each blur strength but saves only the final slider value", () => {
		const setRecordingPreferences = vi.fn().mockResolvedValue({ success: true });
		const onWebcamChange = vi.fn();
		vi.stubGlobal("window", { electronAPI: { setRecordingPreferences } });
		try {
			const tree = webcamView({
				webcam: {
					...DEFAULT_EDITOR_PREFERENCES.webcam,
					enabled: true,
					sourcePath: "/recordings/camera.mp4",
					backgroundBlur: { enabled: true, amount: 12 },
				},
				onWebcamChange,
			});
			const slider = control(
				tree,
				SliderControl,
				(p) => p.label === "effects.webcamBackgroundBlurStrength",
			);
			for (const amount of [13, 15, 18]) slider.onChange(amount);
			expect(onWebcamChange).toHaveBeenCalledTimes(3);
			expect(setRecordingPreferences).not.toHaveBeenCalled();
			slider.onCommit?.(18);
			expect(setRecordingPreferences).toHaveBeenCalledExactlyOnceWith({
				webcamBackgroundBlur: { enabled: true, amount: 18 },
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("ends webcam visibility at the playhead independently of the preview source time", () => {
		const onWebcamChange = vi.fn();
		const tree = webcamView({
			onWebcamChange,
			webcamPreviewCurrentTime: 0,
			webcamPlayheadMs: 1875,
		});
		control(tree, Button, (p) => p.children === "End webcam at playhead").onPress?.(
			{} as never,
		);
		const webcam = onWebcamChange.mock.calls[0][0];
		expect(webcam.hideAfterMs).toBe(1875);
		expect(webcam.visibleRanges).toEqual([{ startMs: 100, endMs: 2500 }]);
		const limited = webcamView({ webcam, onWebcamChange });
		control(limited, Button, (p) => p.children === "Reset webcam end").onPress?.({} as never);
		expect(onWebcamChange.mock.calls[1][0]).toEqual({ ...webcam, hideAfterMs: undefined });
	});
	it("keeps geometry sliders in Advanced without changing the selected shape", () => {
		for (const shape of ["circle", "squircle", "rectangle"] as const) {
			const webcam = {
				...DEFAULT_EDITOR_PREFERENCES.webcam,
				enabled: true,
				sourcePath: "/camera.mp4",
				shape,
				roundness: 69,
			};
			const basic = webcamView({ advanced: false, webcam });
			const labels = elements(basic)
				.filter((element) => element.type === SliderControl)
				.map((element) => (element.props as { label?: string }).label);
			expect(labels).not.toContain("Webcam Width");
			expect(labels).not.toContain("Webcam Height");
			expect(labels).not.toContain("effects.webcamRoundness");
			const advanced = webcamView({ advanced: true, webcam });
			expect(
				control(advanced, SliderControl, (props) => props.label === "Webcam Width").value,
			).toBe(webcam.width);
			if (shape !== "circle")
				expect(
					control(
						advanced,
						SliderControl,
						(props) => props.label === "effects.webcamRoundness",
					).value,
				).toBe(69);
		}
	});

	it.each([
		["rectangle", 35, 16 / 9],
		["squircle", DEFAULT_WEBCAM_SIZE, 1],
	] as const)("applies %s preset dimensions and roundness while keeping footage and timing", (shape, height, aspect) => {
		const onWebcamChange = vi.fn();
		const tree = webcamView({
			onWebcamChange,
			webcam: {
				...DEFAULT_EDITOR_PREFERENCES.webcam,
				enabled: true,
				shape: shape === "rectangle" ? "squircle" : "rectangle",
				roundness: 100,
				sourcePath: "/recordings/camera.mp4",
				timeOffsetMs: 75,
				visibleRanges: [{ startMs: 100, endMs: 2500 }],
			},
		});
		control(tree, ChoiceGroup, (props) => props["aria-label"] === "Shape").onValueChange?.(
			shape,
		);
		expect(onWebcamChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				shape,
				roundness: DEFAULT_WEBCAM_ROUNDNESS,
				sourcePath: "/recordings/camera.mp4",
				width: expect.closeTo(height * aspect, 4),
				height,
				timeOffsetMs: 75,
				visibleRanges: [{ startMs: 100, endMs: 2500 }],
			}),
		);
	});

	it("changes width and legacy size together while preserving footage and timing", () => {
		const onWebcamChange = vi.fn();
		const tree = webcamView({ onWebcamChange });
		control(tree, SliderControl, (props) => props.label === "Webcam Width").onChange(55);
		expect(onWebcamChange).toHaveBeenCalledWith(
			expect.objectContaining({
				width: 55,
				size: 55,
				height: 55,
				sourcePath: "/recordings/camera.mp4",
				timeOffsetMs: 75,
				visibleRanges: [{ startMs: 100, endMs: 2500 }],
			}),
		);
	});

	it("applies named positions and switches to custom when adjusting coordinates", () => {
		const onWebcamChange = vi.fn();
		const tree = webcamView({ onWebcamChange });
		control(tree, ChoiceGroup, (props) => props["aria-label"] === "Position").onValueChange?.(
			"top-left",
		);
		expect(onWebcamChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				positionPreset: "top-left",
				positionX: 0,
				positionY: 0,
				corner: "top-left",
			}),
		);
		control(tree, SliderControl, (props) => props.label === "Horizontal").onChange(35);
		expect(onWebcamChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				positionPreset: "custom",
				positionX: 0.35,
				positionY: DEFAULT_EDITOR_PREFERENCES.webcam.positionY,
				sourcePath: "/recordings/camera.mp4",
				timeOffsetMs: 75,
			}),
		);
	});

	it("forwards preview synchronization and adjusts crop height only with frame dimensions", () => {
		const onWebcamChange = vi.fn();
		const crop = control(webcamView({ onWebcamChange }), WebcamCropControl);
		expect(crop).toMatchObject({
			previewSrc: "preview.mp4",
			previewCurrentTime: 2,
			previewPlaying: true,
			previewTimeOffsetMs: 75,
		});
		const region: CropRegion = { x: 0, y: 0, width: 0.5, height: 1 };
		crop.onCropChange(region, { src: null, width: 100, height: 100 });
		expect(onWebcamChange).toHaveBeenLastCalledWith(
			expect.objectContaining({ cropRegion: region, width: 40, height: 40 }),
		);
		crop.onCropChange(region);
		expect(onWebcamChange).toHaveBeenLastCalledWith(
			expect.objectContaining({ cropRegion: region, width: 40, height: 40 }),
		);
	});

	it("shows only the import action when no webcam video is linked", () => {
		const onUploadWebcam = vi.fn();
		const tree = webcamView({ webcam: undefined, onUploadWebcam });
		control(tree, Button).onClick?.();
		expect(onUploadWebcam).toHaveBeenCalledOnce();
		expect(elements(tree).some((node) => node.type === SliderControl)).toBe(false);
	});
});

describe("caption generation settings controls", () => {
	it("automatically detects language and merges style edits into saved caption settings", () => {
		const onAutoCaptionSettingsChange = vi.fn();
		const tree = captionView({ onAutoCaptionSettingsChange });
		control(tree, SliderControl, (props) => props.label === "Rows").onChange(2.6);
		expect(onAutoCaptionSettingsChange).toHaveBeenLastCalledWith({
			...DEFAULT_AUTO_CAPTION_SETTINGS,
			fontFamily: "Saved font",
			maxRows: 3,
		});
	});

	it.each([
		{
			whisperModelPath: null,
			isGeneratingCaptions: false,
			disabled: false,
			label: "Download {{size}} MB & generate captions",
		},
		{
			whisperModelPath: "/models/small.bin",
			isGeneratingCaptions: true,
			disabled: true,
			label: "Generating...",
		},
		{
			whisperModelPath: "/models/small.bin",
			isGeneratingCaptions: false,
			disabled: false,
			label: "Regenerate Captions",
		},
	])("guards generation for model availability and progress: %j", ({
		disabled,
		label,
		...state
	}) => {
		const tree = captionView(state);
		expect(control(tree, Button, (props) => props.children === label).disabled).toBe(disabled);
	});

	it("disables clearing an empty timeline and retains model download progress", () => {
		const tree = captionView({
			captionCueCount: 0,
			whisperModelPath: null,
			whisperModelDownloadStatus: "downloading",
			whisperModelDownloadProgress: 42.7,
		});
		expect(
			control(tree, Button, (props) => props["aria-label"] === "Clear Captions").disabled,
		).toBe(true);
		expect(control(tree, Button, (props) => props.disabled === true).disabled).toBe(true);
		expect(control(tree, ProgressBar).value).toBe(42.7);
		expect(control(tree, Button, (props) => props.children === "Delete Model").disabled).toBe(
			true,
		);
	});

	it("routes the primary action to generation even before the model is ready", () => {
		const onGenerateAutoCaptions = vi.fn();
		const tree = captionView({
			whisperModelPath: null,
			whisperModelDownloadStatus: "idle",
			onGenerateAutoCaptions,
		});
		control(
			tree,
			Button,
			(props) => props.children === "Download {{size}} MB & generate captions",
		).onClick?.({} as never);
		expect(onGenerateAutoCaptions).toHaveBeenCalledOnce();
	});

	it("changes animation without resetting visibility or transcription preferences", () => {
		const onAutoCaptionSettingsChange = vi.fn();
		const autoCaptionSettings = {
			...DEFAULT_AUTO_CAPTION_SETTINGS,
			enabled: true,
			language: "fr",
			timelineQuickAdd: false,
			fontSize: 52,
		};
		const tree = captionView({ autoCaptionSettings, onAutoCaptionSettingsChange });
		control(tree, Select, (props) => props["aria-label"] === "Animation").onValueChange?.(
			"rise",
		);
		expect(onAutoCaptionSettingsChange).toHaveBeenCalledWith({
			...autoCaptionSettings,
			animationStyle: "rise",
		});
	});

	it("keeps the selected locale for fractional caption styling values", () => {
		language.locale = "fr";
		const radius = control(
			captionView(),
			SliderControl,
			(props) => props.label === "Box radius",
		);
		expect(radius.formatValue(17.5)).toBe("17,5px");
	});
});

it("clears a click-effect choice to none and forwards a selected effect", () => {
	const onApply = vi.fn();
	const group = vi.spyOn(choicesModule, "ChoiceGroup").mockImplementation(() => <div />);
	const prefs = DEFAULT_EDITOR_PREFERENCES;
	try {
		renderToStaticMarkup(
			<CursorClickEffectCards
				title="Click Effects"
				onApply={onApply}
				tSettings={(key, fallback) => fallback ?? key}
				preview={{
					size: 28,
					settings: {
						effect: "none",
						color: prefs.cursorClickEffectColor,
						scale: prefs.cursorClickEffectScale,
						opacity: prefs.cursorClickEffectOpacity,
						durationMs: prefs.cursorClickEffectDurationMs,
					},
				}}
			/>,
		);
		const choices = group.mock.calls[0][0];
		expect(
			Children.map(choices.children, (child) =>
				isValidElement<{ value: string }>(child) ? child.props.value : null,
			),
		).toEqual(["none", "ripple", "water-ripple", "burst"]);
		expect(choices.value).toBe("none");
		choices.onValueChange?.("none");
		expect(onApply).toHaveBeenCalledWith("none");
		onApply.mockClear();
		expect(choices.allowDeselect).toBe(true);
		choices.onValueChange?.("");
		expect(onApply).toHaveBeenCalledWith("none");
		choices.onValueChange?.("burst");
		expect(onApply).toHaveBeenCalledWith("burst");
	} finally {
		group.mockRestore();
	}
});

it("shows Web search only when the editor has both a signed-in user and a session", () => {
	const render = (accountId?: string, token?: string) =>
		renderToStaticMarkup(
			<BackgroundSettings
				accountId={accountId}
				wallpaperAccess={{ token, onSignIn: vi.fn() }}
				background={
					{
						backgroundTab: "web",
						feedTopics: [],
					} as unknown as ComponentProps<typeof BackgroundSettings>["background"]
				}
			/>,
		);
	for (const guest of [render(), render("expired"), render(undefined, "unbound")]) {
		expect(guest).toContain("Sign in to search for backgrounds");
		expect(guest).toContain("This feature is in beta; uninterrupted access not guaranteed.");
		expect(guest).not.toContain("Search Unsplash");
	}
	const free = render("free-account", "private-session");
	expect(free).toContain("Search Unsplash");
	expect(free).not.toContain("This feature is in beta");
	expect(free).not.toContain("private-session");
});
