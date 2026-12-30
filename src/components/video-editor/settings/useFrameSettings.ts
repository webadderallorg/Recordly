import { useRef } from "react";
import {
	DEFAULT_EDITOR_PREFERENCES,
	loadEditorPreferences,
} from "@/components/video-editor/editorPreferences";
import type { Padding } from "@/components/video-editor/types";
import { DEFAULT_WINDOW_PADDING } from "@/components/video-editor/types";
import { isZeroPadding } from "@/components/video-editor/videoPlayback/layoutUtils";
import { type AspectRatio } from "@/utils/aspectRatioUtils";

import type { DeviceFrame } from "../deviceFrame";
import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";

export const frameSettingsKeys = [
	"onBackgroundBlurChange",
	"onShadowChange",
	"deviceFrame",
	"onDeviceFrameChange",
	"onBorderRadiusChange",
	"defaultBorderRadius",
	"padding",
	"onPaddingChange",
	"defaultPadding",
	"aspectRatio",
	"onAspectRatioChange",
] as const;
export function useFrameSettings(
	props: Pick<ResolvedSettingsPanelProps, (typeof frameSettingsKeys)[number]>,
	initialEditorPreferences: ReturnType<typeof loadEditorPreferences>,
) {
	const {
		onBackgroundBlurChange,
		onShadowChange,
		deviceFrame = "none",
		onDeviceFrameChange,
		onBorderRadiusChange,
		defaultBorderRadius,
		padding,
		onPaddingChange,
		defaultPadding,
		aspectRatio,
		onAspectRatioChange,
	} = props;
	const removeBackgroundStateRef = useRef<{
		aspectRatio: AspectRatio;
		padding: Padding;
		deviceFrame: DeviceFrame;
	} | null>(null);
	const handleRemoveBackgroundToggle = (checked: boolean) => {
		if (checked) {
			removeBackgroundStateRef.current = {
				aspectRatio,
				padding,
				deviceFrame,
			};
			onDeviceFrameChange?.("none");
			onAspectRatioChange?.("native");
			onPaddingChange?.({ top: 0, bottom: 0, left: 0, right: 0, linked: padding.linked });
			return;
		}

		const previousState = removeBackgroundStateRef.current;
		if (previousState) {
			onDeviceFrameChange?.(previousState.deviceFrame);
			onAspectRatioChange?.(previousState.aspectRatio);
			onPaddingChange?.(previousState.padding);
			removeBackgroundStateRef.current = null;
			return;
		}

		// Fallback if the project loaded in a "background removed" state already
		onAspectRatioChange?.(initialEditorPreferences.aspectRatio);
		// Zero padding would leave the background removed.
		onPaddingChange?.({ ...DEFAULT_WINDOW_PADDING });
	};

	const togglePaddingLink = () => {
		const isLinked = padding.linked !== false;
		const nextLinked = !isLinked;
		if (nextLinked) {
			// Compute average for relinking to avoid sudden shifts
			const avg = Math.round(
				(padding.top + padding.bottom + padding.left + padding.right) / 4,
			);
			onPaddingChange?.({
				top: avg,
				bottom: avg,
				left: avg,
				right: avg,
				linked: true,
			});
		} else {
			onPaddingChange?.({
				...padding,
				linked: false,
			});
		}
	};

	const handlePaddingSideChange = (side: keyof Padding, value: number) => {
		if (padding.linked !== false) {
			onPaddingChange?.({
				top: value,
				bottom: value,
				left: value,
				right: value,
				linked: true,
			});
		} else {
			onPaddingChange?.({
				...padding,
				[side]: value,
			});
		}
	};
	const resetFrameSection = () => {
		onBackgroundBlurChange?.(DEFAULT_EDITOR_PREFERENCES.backgroundBlur);
		onShadowChange?.(DEFAULT_EDITOR_PREFERENCES.shadowIntensity);
		onDeviceFrameChange?.("none");
		onBorderRadiusChange?.(defaultBorderRadius);
		onAspectRatioChange?.(DEFAULT_EDITOR_PREFERENCES.aspectRatio);
		onPaddingChange?.({ ...defaultPadding });
		removeBackgroundStateRef.current = null;
	};

	const removeBackgroundEnabled =
		deviceFrame === "none" && aspectRatio === "native" && isZeroPadding(padding);

	return {
		resetFrameSection,
		removeBackgroundEnabled,
		handleRemoveBackgroundToggle,
		togglePaddingLink,
		handlePaddingSideChange,
	};
}
