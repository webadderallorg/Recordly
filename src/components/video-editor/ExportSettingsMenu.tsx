import { Card, Checkbox, Description, Input, Label, Tag, TagGroup } from "@heroui/react";
import { useOptionalBilling } from "@/components/billing/BillingProvider";
import { Button } from "@/components/ui/button";
import { DownloadSimple as Download, FilmSlate as Film, Image } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { useScopedT } from "@/contexts/I18nContext";
import type {
	ExportEncodingMode,
	ExportFormat,
	ExportMp4FrameRate,
	ExportPipelineModel,
	ExportQuality,
	GifFrameRate,
	GifSizePreset,
} from "@/lib/exporter";
import { GIF_FRAME_RATES, GIF_SIZE_PRESETS, MP4_FRAME_RATES } from "@/lib/exporter";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import { BATCH_EXPORT_ASPECT_RATIOS, buildAspectRatioBatchPlan } from "./export/aspectRatioBatch";
import type { GifSizeEstimateState } from "./export/useGifSizeEstimate";
import { isValidCustomExportResolution } from "./exportDimensions";
import { GifOptimizeSizeCheckbox } from "./GifOptimizeSizeCheckbox";
import { ExportChoices } from "./settings/ExportChoices";

interface ExportSettingsMenuProps {
	advancedExportSettings?: boolean;
	onAdvancedExportSettingsChange?: (enabled: boolean) => void;
	customExportResolution?: { width: number; height: number };
	onCustomExportResolutionChange?: (resolution: { width: number; height: number }) => void;
	mp4SizeEstimate?: number | null;
	exportFormat: ExportFormat;
	onExportFormatChange?: (format: ExportFormat) => void;
	exportQuality: ExportQuality;
	onExportQualityChange?: (quality: ExportQuality) => void;
	exportEncodingMode: ExportEncodingMode;
	onExportEncodingModeChange?: (encodingMode: ExportEncodingMode) => void;
	mp4FrameRate: ExportMp4FrameRate;
	onMp4FrameRateChange?: (frameRate: ExportMp4FrameRate) => void;
	exportPipelineModel?: ExportPipelineModel;
	nativeMetalExport?: boolean;
	onNativeMetalExportChange?: (enabled: boolean) => void;
	experimentalNvidiaCudaExport?: boolean;
	onExperimentalNvidiaCudaExportChange?: (enabled: boolean) => void;
	nvidiaCudaExportAvailable?: boolean;
	showCaptionSidecarOption?: boolean;
	includeCaptionSidecar?: boolean;
	onIncludeCaptionSidecarChange?: (enabled: boolean) => void;
	mp4OutputDimensions?: Record<ExportQuality, { width: number; height: number }>;
	gifFrameRate: GifFrameRate;
	onGifFrameRateChange?: (rate: GifFrameRate) => void;
	gifSizeEstimate?: GifSizeEstimateState | null;
	gifOptimizeSize?: boolean;
	onGifOptimizeSizeChange?: (enabled: boolean) => void;
	gifLoop: boolean;
	onGifLoopChange?: (loop: boolean) => void;
	gifSizePreset: GifSizePreset;
	onGifSizePresetChange?: (preset: GifSizePreset) => void;
	currentAspectRatio?: AspectRatio;
	extraAspectRatios?: AspectRatio[];
	onExtraAspectRatiosChange?: (aspectRatios: AspectRatio[]) => void;
	onExport?: () => void;
	className?: string;
	hideHeading?: boolean;
	hideAction?: boolean;
	linkMode?: boolean;
}

export function ExportSettingsMenu({
	advancedExportSettings = false,
	onAdvancedExportSettingsChange,
	customExportResolution = { width: 1920, height: 1080 },
	onCustomExportResolutionChange,
	exportFormat,
	onExportFormatChange,
	exportQuality,
	onExportQualityChange,
	exportEncodingMode,
	onExportEncodingModeChange,
	mp4FrameRate,
	onMp4FrameRateChange,
	exportPipelineModel = "modern",
	nativeMetalExport,
	onNativeMetalExportChange,
	experimentalNvidiaCudaExport = false,
	onExperimentalNvidiaCudaExportChange,
	nvidiaCudaExportAvailable = false,
	showCaptionSidecarOption = false,
	includeCaptionSidecar = false,
	onIncludeCaptionSidecarChange,
	mp4OutputDimensions,
	gifFrameRate,
	onGifFrameRateChange,
	gifOptimizeSize = false,
	onGifOptimizeSizeChange,
	gifLoop,
	onGifLoopChange,
	gifSizePreset,
	onGifSizePresetChange,
	currentAspectRatio = "native",
	extraAspectRatios = [],
	onExtraAspectRatiosChange,
	onExport,
	className,
	hideHeading = false,
	hideAction = false,
	linkMode = false,
}: ExportSettingsMenuProps) {
	const tSettings = useScopedT("settings");
	const tBilling = useScopedT("billing");
	const billing = useOptionalBilling();
	const isLegacyModel = exportPipelineModel === "legacy";
	const invalidCustom =
		exportFormat === "mp4" &&
		exportQuality === "custom" &&
		!isValidCustomExportResolution(customExportResolution);
	const toggleAdvanced = (enabled: boolean) => {
		if (!enabled && (exportQuality === "source" || exportQuality === "custom"))
			onExportQualityChange?.("medium");
		onAdvancedExportSettingsChange?.(enabled);
	};
	const resizeCustom = (axis: "width" | "height", value: number) => {
		const source = mp4OutputDimensions?.source ?? { width: 1920, height: 1080 };
		const ratio = source.width / source.height;
		const other = axis === "width" ? value / ratio : value * ratio;
		onCustomExportResolutionChange?.({
			...customExportResolution,
			[axis]: value,
			[axis === "width" ? "height" : "width"]: Math.max(0, Math.round(other / 2) * 2),
		});
	};

	const showAspectRatioBatch = exportFormat === "mp4" && !linkMode && !!onExtraAspectRatiosChange;
	const aspectRatioOptions: AspectRatio[] = [
		currentAspectRatio,
		...BATCH_EXPORT_ASPECT_RATIOS.filter((ratio) => ratio !== currentAspectRatio),
	];
	const batchFileCount = showAspectRatioBatch
		? buildAspectRatioBatchPlan(currentAspectRatio, extraAspectRatios).length
		: 1;
	const aspectRatioLabel = (ratio: AspectRatio) =>
		ratio === "native" ? tSettings("export.aspectRatios.auto", "Auto") : ratio;

	const advancedToggle = (
		<Switch checked={advancedExportSettings} onCheckedChange={toggleAdvanced} size="sm">
			<Label>{tSettings("export.advanced", "Advanced")}</Label>
		</Switch>
	);

	return (
		<Card className={className}>
			{!hideHeading && (
				<Card.Header>
					<Card.Title>{tSettings("export.title", "Export")}</Card.Title>
				</Card.Header>
			)}
			<Card.Content className="gap-4">
				{!linkMode && (
					<ExportChoices
						label={tSettings("export.format", "Format")}
						value={exportFormat}
						onChange={onExportFormatChange}
						options={[
							{
								value: "mp4",
								textValue: tSettings("export.mp4"),
								label: (
									<span className="flex items-center gap-2">
										<Film />
										{tSettings("export.mp4")}
									</span>
								),
							},
							{
								value: "gif",
								textValue: tSettings("export.gif"),
								label: (
									<span className="flex items-center gap-2">
										<Image />
										{tSettings("export.gif")}
									</span>
								),
							},
						]}
					/>
				)}
				{exportFormat === "mp4" ? (
					<>
						<ExportChoices
							label={tSettings("export.resolutionTitle", "Resolution")}
							headingAction={advancedToggle}
							columns={2}
							value={exportQuality}
							onChange={onExportQualityChange}
							options={(["hd", "medium", "good", "high"] as const).map((value) => {
								const label = { hd: "HD", medium: "FHD", good: "QHD", high: "4K" }[
									value
								];
								const dimensions = mp4OutputDimensions?.[value];
								const description = dimensions
									? `${dimensions.width} × ${dimensions.height}`
									: { hd: "720p", medium: "1080p", good: "1440p", high: "2160p" }[
											value
										];
								return {
									value,
									label,
									description,
									textValue: `${label}, ${description}`,
								};
							})}
						/>
						<ExportChoices
							label={tSettings("export.fpsTitle", "FPS")}
							value={mp4FrameRate}
							onChange={onMp4FrameRateChange}
							options={MP4_FRAME_RATES.map((value) => ({
								value,
								label: String(value),
							}))}
						/>
						{!linkMode && !isLegacyModel && nativeMetalExport !== undefined && (
							<Checkbox
								isSelected={nativeMetalExport}
								onChange={onNativeMetalExportChange}
							>
								<Checkbox.Content>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Label className="text-xs">
										{tSettings(
											"export.nativeMetal",
											"Use Native Metal export (beta)",
										)}
									</Label>
								</Checkbox.Content>
							</Checkbox>
						)}
						{advancedExportSettings && (
							<>
								<ExportChoices<ExportQuality>
									label={tSettings(
										"export.advancedResolution",
										"Advanced resolution",
									)}
									value={exportQuality}
									onChange={onExportQualityChange}
									options={[
										{
											value: "source",
											label: tSettings("export.quality.original", "Original"),
											description: mp4OutputDimensions?.source
												? `${mp4OutputDimensions.source.width} × ${mp4OutputDimensions.source.height}`
												: undefined,
										},
										{
											value: "custom",
											label: tSettings("export.customResolution", "Custom"),
										},
									]}
								/>
								{exportQuality === "custom" && (
									<div className="flex flex-col gap-2">
										<div className="grid grid-cols-2 gap-2">
											{(["width", "height"] as const).map((axis) => (
												<label
													key={axis}
													className="flex flex-col gap-1 text-sm"
												>
													{tSettings(
														`export.custom${axis === "width" ? "Width" : "Height"}`,
														axis === "width"
															? "Width (px)"
															: "Height (px)",
													)}
													<Input
														type="number"
														min={2}
														max={8192}
														step={2}
														aria-label={tSettings(
															`export.custom${axis === "width" ? "Width" : "Height"}`,
														)}
														value={customExportResolution[axis] || ""}
														onChange={(event) =>
															resizeCustom(
																axis,
																Number(event.target.value),
															)
														}
													/>
												</label>
											))}
										</div>
										<Description>
											{tSettings(
												"export.customResolutionHint",
												"Width and height stay linked to the canvas aspect ratio. Use even dimensions from 2 to 8192 pixels.",
											)}
										</Description>
										{invalidCustom && (
											<p role="alert" className="text-xs text-danger">
												{tSettings(
													"export.invalidCustomResolution",
													"Enter even dimensions between 2 and 8192 pixels.",
												)}
											</p>
										)}
									</div>
								)}
								<ExportChoices
									label={tSettings("export.encodingTitle", "Encoding")}
									value={exportEncodingMode}
									onChange={onExportEncodingModeChange}
									options={(["fast", "balanced", "quality"] as const).map(
										(value) => ({
											value,
											label: tSettings(
												`export.encoding.${value}`,
												{
													fast: "Fast",
													balanced: "Balanced",
													quality: "Quality",
												}[value],
											),
										}),
									)}
								/>
								{!isLegacyModel && nvidiaCudaExportAvailable && (
									<Switch
										disabled={!nvidiaCudaExportAvailable}
										checked={experimentalNvidiaCudaExport}
										onCheckedChange={onExperimentalNvidiaCudaExportChange}
									>
										<Label>
											{tSettings("export.nvidiaCuda.title", "NVIDIA CUDA")}
										</Label>
									</Switch>
								)}
							</>
						)}
						{showAspectRatioBatch && (
							<div className="flex flex-col gap-2">
								<Label>
									{tSettings("export.aspectRatios.title", "Aspect ratios")}
								</Label>
								<TagGroup
									aria-label={tSettings(
										"export.aspectRatios.title",
										"Aspect ratios",
									)}
									selectionMode="multiple"
									selectedKeys={[
										currentAspectRatio,
										...extraAspectRatios.filter((ratio) =>
											aspectRatioOptions.includes(ratio),
										),
									]}
									onSelectionChange={(keys) => {
										const selected =
											keys === "all"
												? aspectRatioOptions
												: aspectRatioOptions.filter((ratio) =>
														keys.has(ratio),
													);
										onExtraAspectRatiosChange?.(
											selected.filter(
												(ratio) => ratio !== currentAspectRatio,
											),
										);
									}}
									size="lg"
								>
									<TagGroup.List
										className="grid w-full gap-2"
										style={{
											gridTemplateColumns: `repeat(${aspectRatioOptions.length}, minmax(0, 1fr))`,
										}}
									>
										{aspectRatioOptions.map((ratio) => (
											<Tag
												key={ratio}
												id={ratio}
												textValue={
													ratio === currentAspectRatio
														? tSettings(
																"export.aspectRatios.current",
																"{{ratio}} (current)",
																{ ratio: aspectRatioLabel(ratio) },
															)
														: ratio
												}
												className="h-auto min-h-10 w-full min-w-0 justify-center py-2 text-center"
											>
												{aspectRatioLabel(ratio)}
											</Tag>
										))}
									</TagGroup.List>
								</TagGroup>
								<Description>
									{tSettings(
										"export.aspectRatios.hint",
										"Each extra ratio is saved as its own file next to the first one, named with the ratio.",
									)}
								</Description>
							</div>
						)}
						{showCaptionSidecarOption && !linkMode && (
							<div>
								<Switch
									checked={includeCaptionSidecar}
									onCheckedChange={onIncludeCaptionSidecarChange}
								>
									<Label>
										{tSettings(
											"export.captionSidecar.title",
											"Export captions file",
										)}
									</Label>
								</Switch>
								<Description>
									{tSettings(
										"export.captionSidecar.hint",
										"Save .srt and .vtt files next to your exported video.",
									)}
								</Description>
							</div>
						)}
					</>
				) : (
					<>
						<ExportChoices
							label={tSettings("export.size", "Size")}
							value={gifSizePreset}
							onChange={onGifSizePresetChange}
							options={Object.entries(GIF_SIZE_PRESETS).map(([key, preset]) => ({
								value: key as GifSizePreset,
								label: Number.isFinite(preset.maxHeight)
									? tSettings("export.upToResolution", "Up to {{height}}p", {
											height: preset.maxHeight,
										})
									: tSettings("export.quality.original", "Original"),
							}))}
						/>
						<ExportChoices
							label={tSettings("export.fpsTitle", "FPS")}
							value={gifFrameRate}
							onChange={onGifFrameRateChange}
							options={GIF_FRAME_RATES.map((rate) => ({
								value: rate.value,
								label: String(rate.value),
							}))}
						/>
						<Switch checked={gifLoop} onCheckedChange={onGifLoopChange}>
							<Label>{tSettings("export.loop")}</Label>
						</Switch>
					</>
				)}
				{exportFormat === "gif" && (
					<div className="space-y-1 border-t border-foreground/10 pt-3">
						<GifOptimizeSizeCheckbox
							selected={gifOptimizeSize}
							onChange={onGifOptimizeSizeChange}
						/>
						{gifOptimizeSize && (
							<Description className="text-xs">
								<span className="block">
									{tSettings(
										"export.optimizeTargetHint",
										"Targets 90% smaller by reducing colors and resolution. Actual size may vary.",
									)}
								</span>
							</Description>
						)}
					</div>
				)}
				{billing?.officialRelease &&
					billing.desktopLicense?.result?.state !== "active" &&
					billing.status?.billing.plan !== "pro" && (
						<div className="space-y-1">
							<p className="text-xs text-muted">
								<Button
									variant="link"
									className="inline h-auto min-h-0 p-0 text-xs text-accent no-underline hover:underline"
									onClick={() => billing?.openPricing("commercial")}
								>
									{tBilling("upgradeShort", "Upgrade")}
								</Button>{" "}
								{tBilling("forCommercialUse", "for commercial use")}
							</p>
						</div>
					)}
			</Card.Content>
			{!hideAction && (
				<Card.Footer className="export-settings-footer">
					<Button
						size="lg"
						disabled={invalidCustom}
						onClick={onExport}
						className="w-full"
					>
						<Download />
						{batchFileCount > 1
							? tSettings("export.exportVideos", "Export {{count}} videos", {
									count: batchFileCount,
								})
							: tSettings("export.exportVideo", undefined, {
									format: exportFormat === "gif" ? "GIF" : "Video",
								})}
					</Button>
				</Card.Footer>
			)}
		</Card>
	);
}
