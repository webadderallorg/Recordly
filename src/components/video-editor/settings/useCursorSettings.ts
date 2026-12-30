import { useEffect, useRef, useState } from "react";
import { DEFAULT_EDITOR_PREFERENCES } from "@/components/video-editor/editorPreferences";
import { type CursorStyle, DEFAULT_CURSOR_CLICK_BOUNCE } from "@/components/video-editor/types";
import {
	type CursorStylePreviewAsset,
	getCursorStylePreview,
} from "@/components/video-editor/videoPlayback/cursorRenderer";

import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";

type CursorStyleOption = { value: CursorStyle; label: string };

const BUILTIN_CURSOR_STYLE_OPTIONS: CursorStyleOption[] = [
	{ value: "macos", label: "macOS" },
	{ value: "tahoe", label: "Golden Gate" },
	{ value: "bold-outline", label: "Bold Outline" },
	{ value: "dot", label: "Touch" },
	{ value: "windows11", label: "Windows 11" },
	{ value: "figma", label: "Minimal" },
	{ value: "pixel-hand", label: "Pixel Glove" },
	{ value: "breezex", label: "Linux (BreezeX)" },
];

export const cursorSettingsKeys = [
	"onShowCursorChange",
	"onLoopCursorChange",
	"onAlwaysUsePointerCursorChange",
	"onCursorStyleChange",
	"onCursorSizeChange",
	"onCursorSmoothingChange",
	"onCursorSpringStiffnessMultiplierChange",
	"onCursorSpringDampingMultiplierChange",
	"onCursorSpringMassMultiplierChange",
	"onCursorClickEffectChange",
	"onCursorClickEffectColorChange",
	"onCursorPerButtonClickEffectsChange",
	"onCursorClickEffectScaleChange",
	"onCursorClickEffectOpacityChange",
	"onCursorClickEffectDurationMsChange",
	"cursorClickBounce",
	"onCursorClickBounceChange",
	"onCursorClickBounceDurationChange",
	"onCursorSwayChange",
	"onCursorZoomScalingChange",
	"onCursorIdleHideChange",
] as const;
export function useCursorSettings(
	props: Pick<ResolvedSettingsPanelProps, (typeof cursorSettingsKeys)[number]>,
	previewsVisible = true,
) {
	const {
		onShowCursorChange,
		onLoopCursorChange,
		onAlwaysUsePointerCursorChange,
		onCursorStyleChange,
		onCursorSizeChange,
		onCursorSmoothingChange,
		onCursorSpringStiffnessMultiplierChange,
		onCursorSpringDampingMultiplierChange,
		onCursorSpringMassMultiplierChange,
		onCursorClickEffectChange,
		onCursorClickEffectColorChange,
		onCursorPerButtonClickEffectsChange,
		onCursorClickEffectScaleChange,
		onCursorClickEffectOpacityChange,
		onCursorClickEffectDurationMsChange,
		cursorClickBounce,
		onCursorClickBounceChange,
		onCursorClickBounceDurationChange,
		onCursorSwayChange,
		onCursorZoomScalingChange,
		onCursorIdleHideChange,
	} = props;
	const lastCursorBounceStrength = useRef(
		cursorClickBounce > 0 ? cursorClickBounce : DEFAULT_CURSOR_CLICK_BOUNCE,
	);
	useEffect(() => {
		if (cursorClickBounce > 0) lastCursorBounceStrength.current = cursorClickBounce;
	}, [cursorClickBounce]);
	const [builtInCursorPreviewUrls, setBuiltInCursorPreviewUrls] = useState<
		Partial<Record<string, CursorStylePreviewAsset>>
	>({});

	const cursorPreviewUrls = builtInCursorPreviewUrls;
	const showDevMotionControls = import.meta.env.DEV;
	const cursorStyleOptions = BUILTIN_CURSOR_STYLE_OPTIONS;

	useEffect(() => {
		// Preview images require decoding and rasterizing the built-in cursor sets.
		if (!previewsVisible || Object.keys(builtInCursorPreviewUrls).length > 0) return;
		let cancelled = false;
		void Promise.all(
			BUILTIN_CURSOR_STYLE_OPTIONS.flatMap(({ value }) => [
				getCursorStylePreview(value).then((asset) => [value, asset] as const),
				getCursorStylePreview(value, "pointer")
					.then((asset) => [`${value}:pointer`, asset] as const)
					.catch(() => null),
			]),
		)
			.then((entries) => {
				if (!cancelled)
					setBuiltInCursorPreviewUrls(
						Object.fromEntries(
							entries.filter(
								(entry): entry is NonNullable<typeof entry> => entry !== null,
							),
						),
					);
			})
			.catch((error) => console.warn("Failed to load cursor previews", error));
		return () => {
			cancelled = true;
		};
	}, [previewsVisible, builtInCursorPreviewUrls]);
	const resetCursorSection = () => {
		onShowCursorChange?.(DEFAULT_EDITOR_PREFERENCES.showCursor);
		onLoopCursorChange?.(DEFAULT_EDITOR_PREFERENCES.loopCursor);
		onAlwaysUsePointerCursorChange?.(DEFAULT_EDITOR_PREFERENCES.alwaysUsePointerCursor);
		onCursorStyleChange?.(DEFAULT_EDITOR_PREFERENCES.cursorStyle);
		onCursorSizeChange?.(DEFAULT_EDITOR_PREFERENCES.cursorSize);
		onCursorSmoothingChange?.(DEFAULT_EDITOR_PREFERENCES.cursorSmoothing);
		onCursorSpringStiffnessMultiplierChange?.(
			DEFAULT_EDITOR_PREFERENCES.cursorSpringStiffnessMultiplier,
		);
		onCursorSpringDampingMultiplierChange?.(
			DEFAULT_EDITOR_PREFERENCES.cursorSpringDampingMultiplier,
		);
		onCursorSpringMassMultiplierChange?.(DEFAULT_EDITOR_PREFERENCES.cursorSpringMassMultiplier);
		onCursorClickEffectChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickEffect);
		onCursorClickEffectColorChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickEffectColor);
		onCursorPerButtonClickEffectsChange?.(
			DEFAULT_EDITOR_PREFERENCES.cursorPerButtonClickEffects,
		);
		onCursorClickEffectScaleChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickEffectScale);
		onCursorClickEffectOpacityChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickEffectOpacity);
		onCursorClickEffectDurationMsChange?.(
			DEFAULT_EDITOR_PREFERENCES.cursorClickEffectDurationMs,
		);
		onCursorClickBounceChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickBounce);
		onCursorClickBounceDurationChange?.(DEFAULT_EDITOR_PREFERENCES.cursorClickBounceDuration);
		onCursorSwayChange?.(DEFAULT_EDITOR_PREFERENCES.cursorSway);
		onCursorZoomScalingChange?.(DEFAULT_EDITOR_PREFERENCES.cursorZoomScaling);
		onCursorIdleHideChange?.({ ...DEFAULT_EDITOR_PREFERENCES.cursorIdleHide });
	};

	return {
		lastCursorBounceStrength,
		cursorPreviewUrls,
		showDevMotionControls,
		cursorStyleOptions,
		resetCursorSection,
	};
}
