import { useEffect, useRef, useState } from "react";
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
	type CursorClickEffectOverride,
	type CursorStyle,
	DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
} from "@/components/video-editor/types";
import {
	fromCursorSwaySliderValue,
	toCursorSwaySliderValue,
} from "@/components/video-editor/videoPlayback/cursorSway";
import { cn } from "@/lib/utils";
import {
	type ClickEffectEditableButton,
	editButtonClickEffect,
	getButtonClickEffects,
	pausePerButtonClickEffects,
	resumePerButtonClickEffects,
	setPerButtonClickEffectsEnabled,
} from "../perButtonClickEffects";
import { getCursorStyleSizeMultiplier } from "../videoPlayback/uploadedCursorAssets";
import { ClickEffectMouseDiagram } from "./ClickEffectMouseDiagram";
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
	"cursorPerButtonClickEffects",
	"onCursorClickEffectColorChange",
	"onCursorPerButtonClickEffectsChange",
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
		cursorPerButtonClickEffects,
		onCursorClickEffectColorChange,
		onCursorPerButtonClickEffectsChange,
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
	const [selectedButton, setSelectedButton] = useState<ClickEffectEditableButton>("right");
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
	const perButtonLabel = tSettings("effects.cursorClickEffects.perButton", "Per-button effects");
	const perButton = cursorPerButtonClickEffects ?? DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS;
	const sharedClickEffect: CursorClickEffectOverride = {
		effect: cursorClickEffect,
		color: cursorClickEffectColor,
		scale: cursorClickEffectScale,
		opacity: cursorClickEffectOpacity,
		durationMs: cursorClickEffectDurationMs,
		bounce: cursorClickBounce,
		bounceDurationMs: cursorClickBounceDuration,
	};
	// The left button edits the shared settings, which also apply to every button while per-button effects are off.
	const sharedClickEffectSetters: {
		[Key in keyof CursorClickEffectOverride]?: (value: CursorClickEffectOverride[Key]) => void;
	} = {
		effect: onCursorClickEffectChange,
		color: onCursorClickEffectColorChange,
		scale: onCursorClickEffectScaleChange,
		opacity: onCursorClickEffectOpacityChange,
		durationMs: onCursorClickEffectDurationMsChange,
		bounce: onCursorClickBounceChange,
		bounceDurationMs: onCursorClickBounceDurationChange,
	};
	const buttonEffects = getButtonClickEffects(sharedClickEffect, perButton);
	// While per-button effects are off, every control edits the shared (left) effect.
	const editedButton = perButton.enabled && advanced ? selectedButton : "left";
	const editedClickEffect = buttonEffects[editedButton];
	const editClickEffect = (change: Partial<CursorClickEffectOverride>) => {
		if (editedButton === "left") {
			for (const key of Object.keys(change) as (keyof CursorClickEffectOverride)[]) {
				const setter = sharedClickEffectSetters[key] as
					| ((value: unknown) => void)
					| undefined;
				if (change[key] !== sharedClickEffect[key]) setter?.(change[key]);
			}
			return;
		}
		onCursorPerButtonClickEffectsChange?.(
			editButtonClickEffect(perButton, editedButton, sharedClickEffect, change),
		);
	};
	const setPerButtonEnabled = (enabled: boolean) =>
		onCursorPerButtonClickEffectsChange?.(
			setPerButtonClickEffectsEnabled(perButton, enabled, sharedClickEffect),
		);
	// Per-button controls live in Advanced, so switching Advanced off pauses per-button
	// effects and switching it back on resumes them. Opening the editor changes nothing.
	const previousAdvanced = useRef(advanced);
	// biome-ignore lint/correctness/useExhaustiveDependencies: react only to the Advanced switch.
	useEffect(() => {
		if (previousAdvanced.current === advanced) return;
		previousAdvanced.current = advanced;
		const next = advanced
			? resumePerButtonClickEffects(perButton)
			: pausePerButtonClickEffects(perButton);
		if (next !== perButton) onCursorPerButtonClickEffectsChange?.(next);
	}, [advanced]);
	const scaleOnClickLabel = tSettings("effects.cursorClickBounce", "Scale on click");
	const scaleOnClickToggle = (
		<Switch
			aria-label={scaleOnClickLabel}
			checked={editedClickEffect.bounce > 0}
			onCheckedChange={(enabled) =>
				editClickEffect({ bounce: enabled ? lastCursorBounceStrength.current : 0 })
			}
		/>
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
				{advanced && (
					<div className="grid gap-1">
						<SliderControl
							label={tSettings(
								"effects.cursorZoomScaling",
								"Keep cursor size constant",
							)}
							value={Math.round((1 - cursorZoomScaling) * 100)}
							min={0}
							max={100}
							step={5}
							onChange={(v) => onCursorZoomScalingChange?.((100 - v) / 100)}
							formatValue={(v) => `${v}%`}
						/>
						<p className="text-xs text-muted-foreground">
							{tSettings(
								"effects.cursorZoomScalingDescription",
								"At 100%, the cursor stays the same size. At 0%, it scales with the video.",
							)}
						</p>
					</div>
				)}
				<CursorClickEffectCards
					title={tSettings("effects.cursorClickEffects.title", "Click Effects")}
					preview={{
						settings: editedClickEffect,
						// Use a 28px preview cursor at the default 3× size.
						size: (28 / 3) * cursorSize * getCursorStyleSizeMultiplier(cursorStyle),
					}}
					onApply={(effect) => editClickEffect({ effect })}
					tSettings={tSettings}
				>
					{!advanced && perButton.enabled && (
						<p className="text-xs text-muted-foreground">
							{tSettings(
								"effects.cursorClickEffects.perButtonBasicNote",
								"Right and middle clicks use their own effects. Turn on Advanced to edit them.",
							)}
						</p>
					)}
					{advanced && (
						<>
							<label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
								<span>{perButtonLabel}</span>
								<Switch
									aria-label={perButtonLabel}
									checked={perButton.enabled}
									onCheckedChange={setPerButtonEnabled}
								/>
							</label>
							{perButton.enabled && (
								<ClickEffectMouseDiagram
									selected={editedButton}
									onSelect={setSelectedButton}
									effects={buttonEffects}
									labels={{
										left: tSettings(
											"effects.cursorClickEffects.buttons.left",
											"Left",
										),
										middle: tSettings(
											"effects.cursorClickEffects.buttons.middle",
											"Middle",
										),
										right: tSettings(
											"effects.cursorClickEffects.buttons.right",
											"Right",
										),
									}}
									pickerLabel={tSettings(
										"effects.cursorClickEffects.buttons.picker",
										"Mouse button to edit",
									)}
								/>
							)}
						</>
					)}
				</CursorClickEffectCards>
				{advanced && editedClickEffect.effect !== "none" ? (
					<div className="grid gap-3">
						{editedClickEffect.effect !== "water-ripple" && (
							<div className="grid gap-1">
								<div className="text-xs text-muted-foreground">
									{tSettings("effects.cursorClickEffects.color", "Effect Color")}
								</div>
								<div className="flex flex-col gap-3">
									<ColorPalette
										color={editedClickEffect.color}
										colors={CLICK_EFFECT_COLOR_OPTIONS}
										onChange={({ hex }) => editClickEffect({ color: hex })}
									/>
									<ColorControl
										label={te("customEffectColor", "Custom effect color")}
										value={editedClickEffect.color}
										onChange={(color) => editClickEffect({ color })}
									/>
								</div>
							</div>
						)}
						<SliderControl
							label={tSettings("effects.cursorClickEffects.size", "Effect Size")}
							value={editedClickEffect.scale}
							min={0.5}
							max={2}
							step={0.05}
							onChange={(scale) => editClickEffect({ scale })}
							formatValue={(v) => `${formatNumber(v, 2)}×`}
						/>
						<SliderControl
							label={
								editedClickEffect.effect === "water-ripple"
									? tSettings(
											"effects.cursorClickEffects.distortion",
											"Distortion",
										)
									: tSettings(
											"effects.cursorClickEffects.opacity",
											"Effect Opacity",
										)
							}
							value={editedClickEffect.opacity}
							min={0}
							max={1}
							step={0.01}
							onChange={(opacity) => editClickEffect({ opacity })}
							formatValue={(v) => `${Math.round(v * 100)}%`}
						/>
						<SliderControl
							label={tSettings(
								"effects.cursorClickEffects.duration",
								"Effect Duration",
							)}
							value={editedClickEffect.durationMs}
							min={120}
							max={1200}
							step={10}
							onChange={(durationMs) => editClickEffect({ durationMs })}
							formatValue={(v) => `${Math.round(v)} ms`}
						/>
					</div>
				) : null}
				{advanced && (
					<SliderControl
						label={tSettings(
							"effects.cursorClickBounceStrength",
							"Scale on click strength",
						)}
						value={editedClickEffect.bounce}
						min={0}
						max={5}
						step={0.05}
						onChange={(bounce) => editClickEffect({ bounce })}
						formatValue={(v) => `${formatNumber(v, 2)}×`}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("effects.cursorClickBounceDuration", "Bounce Speed")}
						value={editedClickEffect.bounceDurationMs}
						min={60}
						max={500}
						step={5}
						onChange={(bounceDurationMs) => editClickEffect({ bounceDurationMs })}
						formatValue={(v) => `${Math.round(v)} ms`}
					/>
				)}
				{(!advanced || !perButton.enabled) && (
					<div className="flex min-h-7 items-center justify-between">
						<span className="text-xs text-muted-foreground">{scaleOnClickLabel}</span>
						{scaleOnClickToggle}
					</div>
				)}
				{perButton.enabled && advanced ? (
					<div className="pt-1 text-sm font-medium text-muted-foreground">
						{tSettings("effects.cursorClickEffects.allButtons", "All buttons")}
					</div>
				) : null}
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
