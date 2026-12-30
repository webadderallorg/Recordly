import { ProgressBar } from "@heroui/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ColorControl } from "@/components/ui/color-picker";
import { ClosedCaptioning, Trash } from "@/components/ui/icons";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import {
	CAPTION_MODELS,
	type CaptionModelId,
	getCaptionModel,
	isCaptionModelId,
} from "@/shared/captionModels";
import { applyCaptionPreset } from "../captionPresets";
import {
	DEFAULT_REMOVAL_OPTIONS,
	FILLER_LANGUAGES,
	fillerLanguage,
	findRemovalRanges,
	type SourceRemovalRange,
	summarizeRemovalRanges,
} from "../fillerSilenceRemoval";
import { SliderControl } from "../SliderControl";
import {
	type AutoCaptionAnimation,
	type AutoCaptionSettings,
	type CaptionCue,
	type ClipRegion,
} from "../types";
import { CaptionStylePicker } from "./CaptionStylePicker";

interface CaptionGenerationSettingsProps {
	advanced: boolean;
	captionCueCount: number;
	captionCues?: CaptionCue[];
	clipRegions?: ClipRegion[];
	onRemoveFillersAndSilences?: (ranges: SourceRemovalRange[]) => void;
	autoCaptionSettings: AutoCaptionSettings;
	captionModelId?: CaptionModelId;
	captionModelLoading?: boolean;
	onCaptionModelChange?: (modelId: CaptionModelId) => void;
	whisperModelPath?: string | null;
	whisperModelDownloadStatus: "idle" | "downloading" | "downloaded" | "error";
	whisperModelDownloadProgress: number;
	isGeneratingCaptions: boolean;
	onAutoCaptionSettingsChange?: (settings: AutoCaptionSettings) => void;
	onPickWhisperModel?: () => void;
	onGenerateAutoCaptions?: () => void;
	onClearAutoCaptions?: () => void;
	onDeleteWhisperSmallModel?: () => void;
}

const CAPTION_ANIMATION_OPTIONS: Array<{ value: AutoCaptionAnimation; label: string }> = [
	{ value: "none", label: "Off" },
	{ value: "fade", label: "Fade" },
	{ value: "rise", label: "Rise" },
	{ value: "pop", label: "Pop" },
];

export function CaptionGenerationSettings({
	advanced,
	captionCueCount,
	captionCues = [],
	clipRegions,
	onRemoveFillersAndSilences,
	autoCaptionSettings,
	captionModelId = "parakeet-v3",
	captionModelLoading = false,
	onCaptionModelChange,
	whisperModelPath,
	whisperModelDownloadStatus,
	whisperModelDownloadProgress,
	isGeneratingCaptions,
	onAutoCaptionSettingsChange,
	onGenerateAutoCaptions,
	onClearAutoCaptions,
	onDeleteWhisperSmallModel,
}: CaptionGenerationSettingsProps) {
	const te = useScopedT("editing");
	const tSettings = useScopedT("settings");
	const { locale, t } = useI18n();
	const formatNumber = (value: number, fractionDigits?: number) =>
		new Intl.NumberFormat(locale, {
			useGrouping: false,
			minimumFractionDigits: fractionDigits,
			maximumFractionDigits: fractionDigits ?? 20,
		}).format(value);
	const updateAutoCaptionSettings = (partial: Partial<AutoCaptionSettings>) => {
		onAutoCaptionSettingsChange?.({
			...autoCaptionSettings,
			...partial,
		});
	};

	const isDownloading = whisperModelDownloadStatus === "downloading";
	const modelReady = Boolean(whisperModelPath) && whisperModelDownloadStatus === "downloaded";
	const isBusy = isGeneratingCaptions || isDownloading || captionModelLoading;
	const model = getCaptionModel(captionModelId);
	return (
		<section className="flex flex-col gap-5">
			<div className="space-y-3 rounded-xl border border-border p-3">
				<div className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2 text-xs font-medium">
						<ClosedCaptioning
							className="size-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>
						<span>
							{captionCueCount === 1
								? tSettings("captions.oneCaption", "1 caption")
								: captionCueCount > 0
									? tSettings("captions.cueCount", "{{count}} captions", {
											count: captionCueCount,
										})
									: tSettings("captions.empty", "No captions yet")}
						</span>
					</div>
					<Switch
						aria-label={tSettings("captions.enabled", "Show")}
						checked={autoCaptionSettings.enabled}
						onCheckedChange={(enabled) => updateAutoCaptionSettings({ enabled })}
					/>
				</div>
				<Select
					aria-label={tSettings("captions.speechModel", "Speech model")}
					value={captionModelId}
					disabled={isBusy || !onCaptionModelChange}
					onValueChange={(id) => {
						if (isCaptionModelId(id)) onCaptionModelChange?.(id);
					}}
				>
					<SelectTrigger className="h-9 w-full min-w-0 text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{CAPTION_MODELS.map((option) => (
							<SelectItem
								key={option.id}
								value={option.id}
								textValue={option.label}
								aria-label={option.label}
								aria-description={`${option.languageDescription} · ${Math.round(option.downloadBytes / 1_000_000)} MB`}
							>
								<div className="flex flex-col gap-0.5 py-1">
									<span className="text-xs font-medium">{option.label}</span>
									<span className="text-[11px] text-muted-foreground">
										{tSettings(
											`captions.modelLanguages.${option.id}`,
											option.languageDescription,
										)}{" "}
										·{" "}
										{formatNumber(Math.round(option.downloadBytes / 1_000_000))}{" "}
										MB
									</span>
								</div>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<p className="text-[11px] leading-relaxed text-muted-foreground">
					{tSettings(`captions.modelLanguages.${model.id}`, model.languageDescription)}
					{" · "}
					{tSettings("captions.wordTiming", "Word timing")}
				</p>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						onClick={onGenerateAutoCaptions}
						disabled={isBusy}
						className="h-auto min-h-9 min-w-0 flex-1 whitespace-normal px-3 py-2 text-sm"
					>
						{isDownloading ? (
							<>
								{tSettings("captions.downloading", "Downloading...")}{" "}
								{Math.round(whisperModelDownloadProgress)}%
							</>
						) : isGeneratingCaptions ? (
							tSettings("captions.generating", "Generating...")
						) : !modelReady ? (
							tSettings(
								"captions.downloadAndGenerate",
								"Download {{size}} MB & generate captions",
								{ size: formatNumber(Math.round(model.downloadBytes / 1_000_000)) },
							)
						) : captionCueCount > 0 ? (
							tSettings("captions.regenerateFull", "Regenerate Captions")
						) : (
							tSettings("captions.generateFull", "Generate Captions")
						)}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="size-9 min-w-9 shrink-0 text-muted-foreground"
						aria-label={tSettings("captions.clearFull", "Clear Captions")}
						disabled={captionCueCount === 0 || isGeneratingCaptions}
						onClick={onClearAutoCaptions}
					>
						<Trash className="size-5" aria-hidden="true" />
					</Button>
				</div>
				{captionCueCount > 0 && (
					<SpeechRemovalSettings
						key={JSON.stringify([captionCues[0]?.id, autoCaptionSettings.language])}
						captionCues={captionCues}
						clipRegions={clipRegions}
						isBusy={isBusy}
						language={autoCaptionSettings.language}
						onRemoveFillersAndSilences={onRemoveFillersAndSilences}
					/>
				)}
				{advanced && (
					<Button
						type="button"
						variant="ghost"
						disabled={!modelReady || isBusy}
						onClick={onDeleteWhisperSmallModel}
						className="h-7 self-start px-2 text-xs text-muted-foreground"
					>
						{tSettings("captions.deleteModel", "Delete Model")}
					</Button>
				)}
				{(isDownloading || isGeneratingCaptions) && (
					<ProgressBar
						aria-label={
							isDownloading
								? tSettings("captions.downloading", "Downloading...")
								: te("generatingCaptionProgress", "Generating captions")
						}
						isIndeterminate={!isDownloading}
						value={isDownloading ? whisperModelDownloadProgress : undefined}
					>
						<ProgressBar.Track>
							<ProgressBar.Fill />
						</ProgressBar.Track>
					</ProgressBar>
				)}
			</div>

			<div className="flex flex-col gap-3">
				<CaptionStylePicker
					value={autoCaptionSettings.style}
					onChange={(style) =>
						onAutoCaptionSettingsChange?.(
							applyCaptionPreset(autoCaptionSettings, style),
						)
					}
				/>
				<SliderControl
					label={t("editor.annotations.size", "Size")}
					hideLabel
					startContent={<span className="text-[11px] leading-none">Aa</span>}
					endContent={<span className="text-xl leading-none">Aa</span>}
					value={autoCaptionSettings.fontSize}
					min={16}
					max={72}
					step={1}
					onChange={(value) => updateAutoCaptionSettings({ fontSize: value })}
					formatValue={(value) => `${Math.round(value)}px`}
				/>
				{advanced && (
					<>
						<div className="flex items-center justify-between gap-3">
							<div className="text-xs text-muted-foreground">
								{tSettings("captions.animation", "Animation")}
							</div>
							<Select
								aria-label={tSettings("captions.animation", "Animation")}
								value={autoCaptionSettings.animationStyle}
								onValueChange={(value) =>
									updateAutoCaptionSettings({
										animationStyle: value as AutoCaptionAnimation,
									})
								}
							>
								<SelectTrigger className="h-8 w-32 min-w-0 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{CAPTION_ANIMATION_OPTIONS.map((option) => (
										<SelectItem key={option.value} value={option.value}>
											{te(`captionAnimation${option.value}`, option.label)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex items-center justify-between py-2">
							<span className="text-xs text-muted-foreground">
								{tSettings("captions.textColor", "Text color")}
							</span>
							<ColorControl
								compact
								label={tSettings("captions.textColor", "Text color")}
								value={autoCaptionSettings.textColor}
								onChange={(color) =>
									updateAutoCaptionSettings({ textColor: color })
								}
							/>
						</div>
					</>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("captions.rowCount", "Rows")}
						value={autoCaptionSettings.maxRows}
						min={1}
						max={4}
						step={1}
						onChange={(value) =>
							updateAutoCaptionSettings({ maxRows: Math.round(value) })
						}
						formatValue={(value) => `${Math.round(value)}`}
					/>
				)}
				{advanced && (
					<>
						<SliderControl
							label={tSettings("captions.horizontalPosition", "Horizontal position")}
							value={autoCaptionSettings.horizontalPosition}
							min={0}
							max={100}
							step={1}
							onChange={(value) =>
								updateAutoCaptionSettings({ horizontalPosition: value })
							}
							formatValue={(value) => `${Math.round(value)}%`}
						/>
						<SliderControl
							label={tSettings("captions.verticalPosition", "Vertical position")}
							value={100 - autoCaptionSettings.bottomOffset}
							min={0}
							max={100}
							step={1}
							onChange={(value) =>
								updateAutoCaptionSettings({ bottomOffset: 100 - value })
							}
							formatValue={(value) => `${Math.round(value)}%`}
						/>
					</>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("captions.maxWidth", "Max width")}
						value={autoCaptionSettings.maxWidth}
						min={40}
						max={95}
						step={1}
						onChange={(value) => updateAutoCaptionSettings({ maxWidth: value })}
						formatValue={(value) => `${Math.round(value)}%`}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("captions.boxRadius", "Box radius")}
						value={autoCaptionSettings.boxRadius}
						min={0}
						max={40}
						step={0.5}
						onChange={(value) => updateAutoCaptionSettings({ boxRadius: value })}
						formatValue={(value) =>
							`${formatNumber(value, Number.isInteger(value) ? 0 : 1)}px`
						}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("captions.backgroundOpacity", "Background opacity")}
						value={autoCaptionSettings.backgroundOpacity}
						min={0}
						max={1}
						step={0.01}
						onChange={(value) =>
							updateAutoCaptionSettings({ backgroundOpacity: value })
						}
						formatValue={(value) => `${Math.round(value * 100)}%`}
					/>
				)}
				{advanced && (
					<div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
						<span className="text-xs text-muted-foreground">
							{tSettings("captions.timelineQuickAdd", "Hover to add on timeline")}
						</span>
						<Switch
							aria-label={tSettings(
								"captions.timelineQuickAdd",
								"Hover to add on timeline",
							)}
							checked={autoCaptionSettings.timelineQuickAdd}
							onCheckedChange={(timelineQuickAdd) =>
								updateAutoCaptionSettings({ timelineQuickAdd })
							}
						/>
					</div>
				)}
			</div>
		</section>
	);
}

export function SpeechRemovalSettings({
	captionCues = [],
	clipRegions = [],
	onRemoveFillersAndSilences,
	language,
	isBusy,
}: Pick<
	CaptionGenerationSettingsProps,
	"captionCues" | "clipRegions" | "onRemoveFillersAndSilences"
> & {
	language: string;
	isBusy: boolean;
}) {
	const tSettings = useScopedT("settings");
	const { locale } = useI18n();
	const names = new Intl.DisplayNames(locale, { type: "language" });
	const formatSeconds = new Intl.NumberFormat(locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	}).format;
	const languageLabel = tSettings("captions.fillerLanguage", "Filler word language");
	const [selectedLanguage, setSelectedLanguage] = useState(() => fillerLanguage(language));
	const [minimumPause, setMinimumPause] = useState(DEFAULT_REMOVAL_OPTIONS.minSilenceMs / 1000);
	const pausesOnly = selectedLanguage === "off";
	const removalRanges = findRemovalRanges(captionCues, {
		...DEFAULT_REMOVAL_OPTIONS,
		language: selectedLanguage,
		removeFillers: !pausesOnly,
		minSilenceMs: Math.round(minimumPause * 1000),
	});
	const removalSummary = summarizeRemovalRanges(removalRanges, clipRegions);
	const nothingToRemove = removalSummary.fillerCount + removalSummary.silenceCount === 0;
	return (
		<div className="space-y-3">
			<div className="space-y-1">
				<div className="text-xs">{languageLabel}</div>
				<Select
					aria-label={languageLabel}
					value={selectedLanguage}
					onValueChange={setSelectedLanguage}
					disabled={isBusy}
				>
					<SelectTrigger className="h-9 w-full min-w-0 text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="off">
							{tSettings("captions.pausesOnly", "Pauses only")}
						</SelectItem>
						{FILLER_LANGUAGES.map((code) => (
							<SelectItem key={code} value={code}>
								{names.of(code) ?? code}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<SliderControl
				label={tSettings("captions.minimumPause", "Minimum pause (seconds)")}
				value={minimumPause}
				min={0.5}
				max={5}
				step={0.1}
				onChange={setMinimumPause}
				formatValue={formatSeconds}
				endContent={
					<span className="text-xs tabular-nums">{formatSeconds(minimumPause)}</span>
				}
			/>
			<Button
				type="button"
				variant="outline"
				disabled={nothingToRemove || isBusy || !onRemoveFillersAndSilences}
				onClick={() => onRemoveFillersAndSilences?.(removalRanges)}
				className="h-auto min-h-9 w-full whitespace-normal px-3 py-2 text-sm"
			>
				{pausesOnly
					? tSettings("captions.shortenPauses", "Shorten pauses")
					: tSettings("captions.removeFillersSilences", "Remove fillers and silences")}
			</Button>
			<p aria-live="polite" className="text-[11px] leading-relaxed text-muted-foreground">
				{nothingToRemove
					? pausesOnly
						? tSettings("captions.noLongPauses", "No long pauses found")
						: tSettings(
								"captions.removeFillersSilencesNone",
								"No filler words or long pauses found",
							)
					: tSettings(
							"captions.removeFillersSilencesPreview",
							"Filler words: {{fillers}}, long pauses: {{silences}}, {{seconds}}s",
							{
								fillers: removalSummary.fillerCount,
								silences: removalSummary.silenceCount,
								seconds: formatSeconds(removalSummary.removedMs / 1000),
							},
						)}
			</p>
		</div>
	);
}
