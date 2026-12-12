import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { ColorControl, ColorPalette } from "@/components/ui/color-picker";
import { Cursor } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { SliderControl } from "@/components/video-editor/SliderControl";
import {
	CursorClickEffectCards,
	CursorStylePreview,
} from "@/components/video-editor/settings/CursorAppearancePreviews";
import {
	type CursorStyle,
	DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
} from "@/components/video-editor/types";
import {
	fromCursorSwaySliderValue,
	toCursorSwaySliderValue,
} from "@/components/video-editor/videoPlayback/cursorSway";
import { cn } from "@/lib/utils";
import styles from "./CursorAppearancePreviews.module.css";
import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import type { useCursorSettings } from "./useCursorSettings";
import { useSettingsTranslations } from "./useSettingsTranslations";

const CLICK_EFFECT_COLOR_OPTIONS = [
	DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	"#FFFFFF",
	"#2563EB",
	"#EF4444",
	"#F59E0B",
	"#22C55E",
	"#A855F7",
	"#EC4899",
	"#14B8A6",
	"#F97316",
] as const;

export const cursorSettingsKeys = [
	"advanced",
	"showCursor",
	"onShowCursorChange",
	"loopCursor",
	"onLoopCursorChange",
	"alwaysUsePointerCursor",
	"onAlwaysUsePointerCursorChange",
	"cursorStyle",
	"onCursorStyleChange",
	"cursorSize",
	"onCursorSizeChange",
	"cursorClickEffect",
	"onCursorClickEffectChange",
	"cursorClickEffectColor",
	"onCursorClickEffectColorChange",
	"cursorClickEffectScale",
	"onCursorClickEffectScaleChange",
	"cursorClickEffectOpacity",
	"onCursorClickEffectOpacityChange",
	"cursorClickEffectDurationMs",
	"onCursorClickEffectDurationMsChange",
	"cursorClickBounce",
	"onCursorClickBounceChange",
	"cursorClickBounceDuration",
	"onCursorClickBounceDurationChange",
	"cursorSway",
	"cursorIdleHide",
	"onCursorIdleHideChange",
	"onCursorSwayChange",
	"cursorZoomScaling",
	"onCursorZoomScalingChange",
] as const;
type Props = Pick<ResolvedSettingsPanelProps, (typeof cursorSettingsKeys)[number]> & {
	cursor: ReturnType<typeof useCursorSettings>;
};
export function CursorSettings(props: Props) {
	const {
		advanced,
		showCursor,
		onShowCursorChange,
		loopCursor,
		onLoopCursorChange,
		alwaysUsePointerCursor,
		onAlwaysUsePointerCursorChange,
		cursorStyle,
		onCursorStyleChange,
		cursorSize,
		onCursorSizeChange,
		cursorClickEffect,
		onCursorClickEffectChange,
		cursorClickEffectColor,
		onCursorClickEffectColorChange,
		cursorClickEffectScale,
		onCursorClickEffectScaleChange,
		cursorClickEffectOpacity,
		onCursorClickEffectOpacityChange,
		cursorClickEffectDurationMs,
		onCursorClickEffectDurationMsChange,
		cursorClickBounce,
		onCursorClickBounceChange,
		cursorClickBounceDuration,
		onCursorClickBounceDurationChange,
		cursorSway,
		cursorIdleHide,
		onCursorIdleHideChange,
		onCursorSwayChange,
		cursorZoomScaling,
		onCursorZoomScalingChange,
	} = props;
	const { te, tSettings, formatNumber } = useSettingsTranslations();
	const pointerCursorLabel = tSettings("effects.alwaysUsePointerCursor", "Always use pointer");
	const { lastCursorBounceStrength, cursorPreviewUrls, cursorStyleOptions } = props.cursor;
	const renderCursorChoice = (option: (typeof cursorStyleOptions)[number]) => (
		<ChoiceItem
			key={option.value}
			value={option.value}
			title={te(`cursorStyle${option.value}`, option.label)}
			aria-label={te(`cursorStyle${option.value}`, option.label)}
			className={cn("group aspect-square h-auto min-w-0 p-3 text-left")}
		>
			<div className="flex h-full flex-col items-center justify-between gap-3">
				<div className="flex min-h-0 flex-1 items-center justify-center rounded-lg px-2 py-1.5">
					<CursorStylePreview style={option.value} previewUrls={cursorPreviewUrls} />
				</div>
			</div>
		</ChoiceItem>
	);
	const selectCursorStyle = (value: string) => {
		if (value) onCursorStyleChange?.(value as CursorStyle);
	};
	return (
		<section className="flex flex-col gap-4">
			{advanced && (
				<div className="flex flex-col gap-3">
					<label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
						<span>{tSettings("effects.showCursor")}</span>
						<Switch
							aria-label={tSettings("effects.showCursor")}
							checked={showCursor}
							onCheckedChange={onShowCursorChange}
						/>
					</label>
					<label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
						<span>{tSettings("effects.loopCursor")}</span>
						<Switch
							aria-label={tSettings("effects.loopCursor")}
							checked={loopCursor}
							onCheckedChange={onLoopCursorChange}
						/>
					</label>
				</div>
			)}
			<div className="flex flex-col gap-3">
				<label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
					<span>{pointerCursorLabel}</span>
					<Switch
						aria-label={pointerCursorLabel}
						checked={alwaysUsePointerCursor}
						onCheckedChange={onAlwaysUsePointerCursorChange}
					/>
				</label>
				<div className="space-y-3">
					<ChoiceGroup
						type="single"
						value={cursorStyle}
						onValueChange={selectCursorStyle}
						className={cn("grid grid-cols-4 gap-2", styles.cursorStyleGrid)}
						aria-label={tSettings("effects.cursorStyle", "Cursor Style")}
					>
						{cursorStyleOptions.map(renderCursorChoice)}
					</ChoiceGroup>
				</div>
				<SliderControl
					label={tSettings("effects.cursorSize")}
					hideLabel
					startContent={<Cursor size={14} weight="fill" />}
					endContent={<Cursor size={26} weight="fill" />}
					value={cursorSize}
					min={0.5}
					max={10}
					step={0.05}
					onChange={(v) => onCursorSizeChange?.(v)}
					formatValue={(v) => `${formatNumber(v, 2)}×`}
				/>
				<div className="grid gap-1">
					<SliderControl
						label={tSettings("effects.cursorZoomScaling", "Grow with zoom")}
						value={cursorZoomScaling}
						min={0}
						max={1}
						step={0.05}
						onChange={(v) => onCursorZoomScalingChange?.(v)}
						formatValue={(v) =>
							v <= 0 ? tSettings("effects.off") : `${Math.round(v * 100)}%`
						}
					/>
					<p className="text-xs text-muted-foreground">
						{tSettings(
							"effects.cursorZoomScalingDescription",
							"Off keeps the cursor the same size in every zoom. At 100%, it is magnified with the video, as in earlier versions.",
						)}
					</p>
				</div>
				<CursorClickEffectCards
					title={tSettings("effects.cursorClickEffects.title", "Click Effects")}
					activeEffectId={cursorClickEffect}
					onApply={(effectId) => {
						if (effectId !== "none" && effectId !== cursorClickEffect) {
							onCursorClickEffectColorChange?.(DEFAULT_CURSOR_CLICK_EFFECT_COLOR);
						}
						onCursorClickEffectChange?.(effectId);
					}}
					tSettings={tSettings}
				/>
				{advanced ? (
					<div className="grid gap-3">
						<div className="grid gap-1">
							<div className="text-xs text-muted-foreground">
								{tSettings("effects.cursorClickEffects.color", "Effect Color")}
							</div>
							<div className="flex flex-col gap-3">
								<ColorPalette
									color={cursorClickEffectColor}
									colors={CLICK_EFFECT_COLOR_OPTIONS}
									onChange={({ hex }) => onCursorClickEffectColorChange?.(hex)}
								/>
								<ColorControl
									label={te("customEffectColor", "Custom effect color")}
									value={cursorClickEffectColor}
									onChange={(color) => onCursorClickEffectColorChange?.(color)}
								/>
							</div>
						</div>
						<SliderControl
							label={tSettings("effects.cursorClickEffects.size", "Effect Size")}
							value={cursorClickEffectScale}
							min={0.5}
							max={2}
							step={0.05}
							onChange={(v) => onCursorClickEffectScaleChange?.(v)}
							formatValue={(v) => `${formatNumber(v, 2)}×`}
						/>
						<SliderControl
							label={tSettings(
								"effects.cursorClickEffects.opacity",
								"Effect Opacity",
							)}
							value={cursorClickEffectOpacity}
							min={0}
							max={1}
							step={0.01}
							onChange={(v) => onCursorClickEffectOpacityChange?.(v)}
							formatValue={(v) => `${Math.round(v * 100)}%`}
						/>
						<SliderControl
							label={tSettings(
								"effects.cursorClickEffects.duration",
								"Effect Duration",
							)}
							value={cursorClickEffectDurationMs}
							min={120}
							max={1200}
							step={10}
							onChange={(v) => onCursorClickEffectDurationMsChange?.(v)}
							formatValue={(v) => `${Math.round(v)} ms`}
						/>
					</div>
				) : null}
				<div className="flex flex-col gap-1">
					<div className="flex min-h-7 items-center justify-between">
						<span className="text-xs text-muted-foreground">
							{tSettings("effects.cursorClickBounce", "Scale on click")}
						</span>
						<Switch
							aria-label={tSettings("effects.cursorClickBounce", "Scale on click")}
							checked={cursorClickBounce > 0}
							onCheckedChange={(enabled) =>
								onCursorClickBounceChange?.(
									enabled ? lastCursorBounceStrength.current : 0,
								)
							}
						/>
					</div>
					<label className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground">
						<span>{tSettings("effects.cursorIdleHide", "Hide when idle")}</span>
						<Switch
							aria-label={tSettings("effects.cursorIdleHide", "Hide when idle")}
							checked={cursorIdleHide.enabled}
							onCheckedChange={(enabled) =>
								onCursorIdleHideChange?.({ ...cursorIdleHide, enabled })
							}
						/>
					</label>
				</div>
				{advanced && (
					<SliderControl
						label={tSettings(
							"effects.cursorClickBounceStrength",
							"Scale on click strength",
						)}
						value={cursorClickBounce}
						min={0}
						max={5}
						step={0.05}
						onChange={(v) => onCursorClickBounceChange?.(v)}
						formatValue={(v) => `${formatNumber(v, 2)}×`}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("effects.cursorClickBounceDuration", "Bounce Speed")}
						value={cursorClickBounceDuration}
						min={60}
						max={500}
						step={5}
						onChange={(v) => onCursorClickBounceDurationChange?.(v)}
						formatValue={(v) => `${Math.round(v)} ms`}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("effects.cursorSway")}
						value={toCursorSwaySliderValue(cursorSway)}
						min={0}
						max={toCursorSwaySliderValue(2)}
						step={toCursorSwaySliderValue(0.05)}
						onChange={(v) => onCursorSwayChange?.(fromCursorSwaySliderValue(v))}
						formatValue={(v) =>
							v <= 0 ? tSettings("effects.off") : `${formatNumber(v, 2)}×`
						}
					/>
				)}
			</div>
		</section>
	);
}
