import { Card, Input, ToggleButton } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { ColorControl, ColorPalette } from "@/components/ui/color-picker";
import { Info, Trash as Trash2, UploadSimple as Upload } from "@/components/ui/icons";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type { ShortcutStyle } from "@/components/video-editor/types";
import { type CustomFont, getCustomFonts } from "@/lib/customFonts";
import { useScopedT } from "../../contexts/I18nContext";
import { getArrowComponent } from "./ArrowSvgs";
import { isOpaqueHexColor } from "./annotations/mask";
import { ShortcutCaps } from "./annotations/ShortcutCaps";
import { annotationTools } from "./annotationTools";
import { AnnotationTextSettings } from "./settings/AnnotationTextSettings";
import { useScrollFade } from "./settings/useScrollFade";
import { DEFAULT_SPOTLIGHT_OPACITY } from "./types";
import type {
	AnnotationRegion,
	AnnotationType,
	ArrowDirection,
	BlurMode,
	FigureData,
} from "./types";

interface AnnotationSettingsPanelProps {
	annotation: AnnotationRegion;
	onContentChange: (content: string) => void;
	onShortcutStyleChange?: (style: ShortcutStyle) => void;
	onTypeChange: (type: AnnotationType) => void;
	onStyleChange: (style: Partial<AnnotationRegion["style"]>) => void;
	onFigureDataChange?: (figureData: FigureData) => void;
	onBlurIntensityChange?: (intensity: number) => void;
	onBlurModeChange?: (mode: BlurMode) => void;
	onBlurColorChange?: (color: string) => void;
	onSpotlightOpacityChange?: (opacity: number) => void;
	onApplySpotlightOpacityToAll?: (opacity: number) => void;
	onDisabledChange?: (disabled: boolean) => void;
	onFocusStart?: () => void;
	onDelete: () => void;
	onClearMasks?: () => void;
}

export const FONT_FAMILY_VALUES = [
	{ value: "system-ui, -apple-system, sans-serif", labelKey: "fontStyles.classic" },
	{ value: "Georgia, serif", labelKey: "fontStyles.editor" },
	{ value: "Impact, Arial Black, sans-serif", labelKey: "fontStyles.strong" },
	{ value: "Courier New, monospace", labelKey: "fontStyles.typewriter" },
	{ value: "Brush Script MT, cursive", labelKey: "fontStyles.deco" },
	{ value: "Arial, sans-serif", labelKey: "fontStyles.simple" },
	{ value: "Verdana, sans-serif", labelKey: "fontStyles.modern" },
	{ value: "Trebuchet MS, sans-serif", labelKey: "fontStyles.clean" },
];

export { FONT_SIZES } from "./settings/AnnotationTextSettings";

export function AnnotationSettingsPanel({
	annotation,
	onContentChange,
	onShortcutStyleChange,
	onTypeChange,
	onStyleChange,
	onFigureDataChange,
	onBlurIntensityChange,
	onBlurModeChange,
	onBlurColorChange,
	onSpotlightOpacityChange,
	onApplySpotlightOpacityToAll,
	onDisabledChange,
	onFocusStart,
	onDelete,
	onClearMasks,
}: AnnotationSettingsPanelProps) {
	const te = useScopedT("editing");
	const t = useScopedT("editor");
	const solid = isOpaqueHexColor(annotation.blurColor);
	const strengthLabelKey =
		annotation.blurMode === "pixelate" ? "annotations.pixelSize" : "annotations.blurStrength";
	const fileInputRef = useRef<HTMLInputElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const scrollFade = useScrollFade(scrollRef);
	const [customFonts, setCustomFonts] = useState<CustomFont[]>([]);

	const fontFamilies = useMemo(
		() => FONT_FAMILY_VALUES.map((f) => ({ value: f.value, label: t(f.labelKey) })),
		[t],
	);

	// Load custom fonts on mount
	useEffect(() => {
		setCustomFonts(getCustomFonts());
	}, []);

	const colorPalette = [
		"#FF0000", // Red
		"#FFD700", // Yellow/Gold
		"#00FF00", // Green
		"#FFFFFF", // White
		"#0000FF", // Blue
		"#FF6B00", // Orange
		"#9B59B6", // Purple
		"#E91E63", // Pink
		"#00BCD4", // Cyan
		"#FF5722", // Deep Orange
		"#8BC34A", // Light Green
		"#FFC107", // Amber
		"#2563EB", // Brand Blue
		"#000000", // Black
		"#607D8B", // Blue Grey
		"#795548", // Brown
	];

	const handleImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files;
		if (!files || files.length === 0) return;

		const file = files[0];

		// Validate file type
		const validTypes = ["image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp"];
		if (!validTypes.includes(file.type)) {
			toast.error(t("annotations.imageUploadError"), {
				description: t("annotations.imageUploadErrorDescription"),
			});
			event.target.value = "";
			return;
		}

		const reader = new FileReader();

		reader.onload = (e) => {
			const dataUrl = e.target?.result as string;
			if (dataUrl) {
				onContentChange(dataUrl);
				toast.success(t("annotations.imageUploadSuccess"));
			}
		};

		reader.onerror = () => {
			toast.error(t("annotations.imageUploadFailed"), {
				description: t("annotations.imageUploadFailedDescription"),
			});
		};

		reader.readAsDataURL(file);
		event.target.value = "";
	};

	return (
		<Card className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-none bg-transparent p-0 shadow-none">
			<div
				className="flex-1 min-h-0 px-5 pb-6 pt-1 overflow-y-auto custom-scrollbar scroll-shadow scroll-shadow--vertical scroll-shadow--fade scroll-shadow--hide-scrollbar [--scroll-shadow-size:16px]"
				ref={scrollRef}
				data-scroll-shadow-mode={scrollFade}
			>
				<div className="mb-6">
					{/* Type Selector */}
					<div className="space-y-4">
						{annotation.type === "shortcut" ? (
							<>
								<label className="flex flex-col gap-2 text-sm font-medium">
									{t("annotations.shortcut", "Shortcut")}
									<Input
										value={annotation.content}
										maxLength={80}
										placeholder="Ctrl+Shift+P"
										autoComplete="off"
										spellCheck={false}
										onChange={(event) => onContentChange(event.target.value)}
									/>
								</label>
								<ChoiceGroup
									aria-label={t("annotations.keycapStyle", "Keycap style")}
									value={annotation.shortcutStyle ?? "keyboard"}
									onValueChange={(value) =>
										onShortcutStyleChange?.(
											value === "raised" || value === "keyboard"
												? value
												: "flat",
										)
									}
									className="grid grid-cols-[1.3fr_1fr_1fr] gap-1.5"
								>
									{(
										[
											["keyboard", t("annotations.keyboard", "Keyboard")],
											["flat", t("annotations.flat", "Flat")],
											["raised", t("annotations.raised", "Raised")],
										] as const
									).map(([style, label]) => (
										<ChoiceItem
											key={style}
											value={style}
											textValue={label}
											className="flex-col gap-1.5 py-2"
										>
											<span
												aria-hidden="true"
												inert
												className="pointer-events-none h-8 w-16 max-w-full"
											>
												<ShortcutCaps content="Cmd+C" shortcutStyle={style} />
											</span>
											{label}
										</ChoiceItem>
									))}
								</ChoiceGroup>
							</>
						) : (
							!annotation.maskGroup && (
								<ChoiceGroup
									aria-label={te("annotationType", "Annotation type")}
									value={annotation.type}
									onValueChange={(value) => onTypeChange(value as AnnotationType)}
									className="grid grid-cols-2 gap-1.5"
								>
									{Object.entries(annotationTools).map(
										([type, { icon: Icon, label }]) => {
											const toolName =
												type === "blur" ? te("mask", "Mask") : t(label);
											return (
												<ChoiceItem
													key={type}
													value={type}
													aria-label={toolName}
													title={toolName}
													className="min-w-0 min-h-10 gap-2 rounded-xl px-2 text-xs font-medium motion-safe:active:scale-[0.97] motion-safe:transition-transform motion-safe:duration-100"
												>
													<Icon
														aria-hidden="true"
														className="size-4 shrink-0"
													/>
													<span className="truncate">{toolName}</span>
												</ChoiceItem>
											);
										},
									)}
								</ChoiceGroup>
							)
						)}

						{/* Text Content */}
						{annotation.type === "text" && (
							<AnnotationTextSettings
								annotation={annotation}
								onContentChange={onContentChange}
								onStyleChange={onStyleChange}
								customFonts={customFonts}
								fontFamilies={fontFamilies}
								colorPalette={colorPalette}
								onFontAdded={(font) => {
									setCustomFonts(getCustomFonts());
									onStyleChange({ fontFamily: font.fontFamily });
								}}
							/>
						)}

						{/* Image Upload */}
						{annotation.type === "image" && (
							<div className="space-y-4">
								<input
									type="file"
									ref={fileInputRef}
									onChange={handleImageUpload}
									accept=".jpg,.jpeg,.png,.gif,.webp,image/*"
									className="hidden"
								/>
								<Button
									onClick={() => fileInputRef.current?.click()}
									variant="outline"
									className="w-full gap-2 min-h-12 rounded-xl border-dashed"
								>
									<Upload className="w-5 h-5" />
									{t("annotations.uploadImage")}
								</Button>

								{annotation.content &&
									annotation.content.startsWith("data:image") && (
										<div className="rounded-lg border border-foreground/10 overflow-hidden bg-foreground/5 p-2">
											<img
												src={annotation.content}
												alt={te(
													"uploadedAnnotation",
													"Uploaded annotation",
												)}
												className="w-full max-h-40 object-contain rounded-md"
											/>
										</div>
									)}

								<p className="text-xs text-muted-foreground/70 text-center leading-relaxed">
									{t("annotations.supportedFormats")}
								</p>
							</div>
						)}

						{annotation.type === "figure" && (
							<div className="space-y-4">
								<div>
									<label className="text-sm font-medium text-foreground mb-3 block">
										{t("annotations.arrowDirection")}
									</label>
									<div className="grid grid-cols-4 gap-2">
										{(
											[
												"up",
												"down",
												"left",
												"right",
												"up-right",
												"up-left",
												"down-right",
												"down-left",
											] as ArrowDirection[]
										).map((direction) => {
											const ArrowComponent = getArrowComponent(direction);
											return (
												<ToggleButton
													isSelected={
														annotation.figureData?.arrowDirection ===
														direction
													}
													key={direction}
													onClick={() => {
														const newFigureData: FigureData = {
															...annotation.figureData!,
															arrowDirection: direction,
														};
														onFigureDataChange?.(newFigureData);
													}}
													aria-label={t(
														"annotations.arrowDirectionOption",
														"Arrow direction: {{direction}}",
														{ direction: te(`direction${direction}`) },
													)}
													className="flex h-11 items-center justify-center rounded-xl p-2 motion-safe:active:scale-95"
												>
													<ArrowComponent
														color={
															annotation.figureData
																?.arrowDirection === direction
																? "#ffffff"
																: "#94a3b8"
														}
														strokeWidth={3}
													/>
												</ToggleButton>
											);
										})}
									</div>
								</div>

								<div>
									<label className="text-sm font-medium text-foreground mb-2 block">
										{t("annotations.strokeWidth", undefined, {
											width: annotation.figureData?.strokeWidth || 4,
										})}
									</label>
									<Slider
										aria-label={t("annotations.strokeWidth", undefined, {
											width: annotation.figureData?.strokeWidth || 4,
										})}
										value={[annotation.figureData?.strokeWidth || 4]}
										onValueChange={([value]) => {
											const newFigureData: FigureData = {
												...annotation.figureData!,
												strokeWidth: value,
											};
											onFigureDataChange?.(newFigureData);
										}}
										min={1}
										max={6}
										step={1}
										className="my-3 w-full"
									/>
								</div>

								<div>
									<label className="text-sm font-medium text-foreground mb-2 block">
										{t("annotations.arrowColor")}
									</label>
									<ColorControl
										value={annotation.figureData?.color || "#2563EB"}
										label={t("annotations.arrowColor")}
										onChange={(color) =>
											onFigureDataChange?.({
												...annotation.figureData!,
												color,
											})
										}
										colors={colorPalette}
										compact
									/>
								</div>
							</div>
						)}

						{annotation.type === "spotlight" && (
							<div className="space-y-4">
								{onFocusStart && (
									<Button
										variant="outline"
										size="sm"
										onClick={onFocusStart}
										className="w-full bg-foreground/5 border-foreground/10 text-foreground hover:bg-foreground/10"
									>
										{t("annotations.focusSpotlightStart")}
									</Button>
								)}

								<div className="p-4 bg-foreground/5 rounded-xl border border-foreground/10 space-y-3">
									<div className="flex items-center justify-between gap-2">
										<span className="text-xs font-medium text-foreground">
											{t("annotations.spotlightOpacity", undefined, {
												opacity: Math.round(
													annotation.spotlightOpacity ??
														DEFAULT_SPOTLIGHT_OPACITY,
												),
											})}
										</span>
										<Button
											variant="ghost"
											size="sm"
											className="h-7 px-2 text-xs text-muted-foreground"
											disabled={
												(annotation.spotlightOpacity ??
													DEFAULT_SPOTLIGHT_OPACITY) ===
												DEFAULT_SPOTLIGHT_OPACITY
											}
											onClick={() =>
												onSpotlightOpacityChange?.(
													DEFAULT_SPOTLIGHT_OPACITY,
												)
											}
										>
											{t("annotations.resetSpotlightOpacity")}
										</Button>
									</div>
									<Slider
										aria-label={t("annotations.spotlight")}
										value={[
											annotation.spotlightOpacity ??
												DEFAULT_SPOTLIGHT_OPACITY,
										]}
										onValueChange={([value]) =>
											onSpotlightOpacityChange?.(value)
										}
										min={0}
										max={100}
										step={1}
										className="w-full"
									/>
									{onApplySpotlightOpacityToAll && (
										<Button
											variant="outline"
											size="sm"
											className="w-full bg-foreground/5 border-foreground/10 text-foreground hover:bg-foreground/10"
											onClick={() =>
												onApplySpotlightOpacityToAll(
													annotation.spotlightOpacity ??
														DEFAULT_SPOTLIGHT_OPACITY,
												)
											}
										>
											{t("annotations.applySpotlightOpacityToAll")}
										</Button>
									)}
								</div>

								{onDisabledChange && (
									<div className="p-4 bg-foreground/5 rounded-xl border border-foreground/10 flex items-start justify-between gap-3">
										<div className="space-y-1">
											<span className="text-xs font-medium text-foreground block">
												{t("annotations.disableSpotlight")}
											</span>
											<span className="text-xs text-muted-foreground block">
												{t("annotations.disableSpotlightDescription")}
											</span>
										</div>
										<Switch
											checked={annotation.disabled === true}
											onCheckedChange={onDisabledChange}
											aria-label={t("annotations.disableSpotlight")}
										/>
									</div>
								)}
							</div>
						)}
						{annotation.type === "blur" && (
							<div className="space-y-4">
								<div className="flex flex-col items-center">
									<ChoiceGroup
										aria-label={t("annotations.maskStyle")}
										value={solid ? "solid" : (annotation.blurMode ?? "blur")}
										onValueChange={(value) => {
											if (value === "solid") {
												onBlurColorChange?.("#000000");
												return;
											}
											if (solid) onBlurColorChange?.("");
											onBlurModeChange?.(value as BlurMode);
										}}
										className="grid w-full grid-cols-3 gap-1"
									>
										<ChoiceItem value="solid" className="min-w-0 px-1 text-xs">
											{te("solidMask", "Solid")}
										</ChoiceItem>
										<ChoiceItem value="blur" className="min-w-0 px-1 text-xs">
											{t("annotations.maskBlur")}
										</ChoiceItem>
										<ChoiceItem
											value="pixelate"
											className="min-w-0 px-1 text-xs"
										>
											{t("annotations.maskPixelate")}
										</ChoiceItem>
									</ChoiceGroup>
									{!solid && (
										<div className="mt-5 w-full space-y-5">
											<div className="flex items-center justify-between">
												<span className="text-sm font-medium text-foreground">
													{t(strengthLabelKey, undefined, {
														strength: annotation.blurIntensity ?? 20,
													})}
												</span>
											</div>
											<Slider
												aria-label={t(strengthLabelKey, undefined, {
													strength: annotation.blurIntensity ?? 20,
												})}
												value={[annotation.blurIntensity ?? 20]}
												onValueChange={([value]) =>
													onBlurIntensityChange?.(value)
												}
												min={1}
												max={100}
												step={1}
												className="w-full"
											/>
										</div>
									)}
									{(solid ||
										(annotation.blurColor &&
											annotation.blurColor !== "transparent")) && (
										<div className="w-full space-y-3 mt-4">
											<span className="text-sm font-medium text-foreground">
												{te("maskColor", "Mask color")}
											</span>
											<div className="flex flex-col gap-3">
												{!solid && (
													<Button
														variant="secondary"
														onClick={() => onBlurColorChange?.("")}
													>
														{t("annotations.none", "None")}
													</Button>
												)}
												<ColorPalette
													color={annotation.blurColor || "transparent"}
													colors={colorPalette}
													onChange={({ hex }) => onBlurColorChange?.(hex)}
												/>
												<ColorControl
													label={t(
														"annotations.customColor",
														"Custom color",
													)}
													value={annotation.blurColor || "#000000"}
													onChange={(color) => onBlurColorChange?.(color)}
												/>
											</div>
										</div>
									)}
								</div>
							</div>
						)}
					</div>

					<details className="mt-4 text-muted-foreground">
						<summary className="flex cursor-pointer items-center gap-2 py-2">
							<Info className="w-3.5 h-3.5" />
							<span className="text-xs font-medium">
								{t("annotations.shortcutsAndTips")}
							</span>
						</summary>
						<ul className="text-xs text-muted-foreground space-y-1.5 list-disc pl-3 leading-relaxed">
							<li>{t("annotations.tipSelectAnnotation")}</li>
							<li>{t("annotations.tipCycleForward")}</li>
							<li>{t("annotations.tipCycleBackward")}</li>
						</ul>
					</details>
				</div>
			</div>
			<div className="flex shrink-0 flex-col gap-2 border-t border-foreground/5 px-5 py-3">
				<Button
					onClick={onDelete}
					variant="destructive-soft"
					size="sm"
					className="w-full gap-2"
				>
					<Trash2 className="w-4 h-4" />
					{annotation.type === "shortcut"
						? t("annotations.deleteShortcut", "Delete shortcut")
						: annotation.type === "blur"
							? te("deleteMask", "Delete mask")
							: t("annotations.deleteAnnotation")}
				</Button>
				{annotation.type === "blur" && onClearMasks && (
					<Button
						onClick={onClearMasks}
						variant="destructive-soft"
						size="sm"
						className="w-full gap-2"
					>
						<Trash2 className="w-4 h-4" aria-hidden="true" />
						{te("clearAllMasks", "Clear all masks")}
					</Button>
				)}
			</div>
		</Card>
	);
}
