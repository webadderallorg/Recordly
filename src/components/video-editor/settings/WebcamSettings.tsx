import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { FolderSimple, UploadSimple as Upload, VideoCamera } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
	invalidateEditorBlurRetry,
	saveEditorBlurPreference,
} from "@/components/webcam/webcamBlurPreference";
import { useScopedT } from "@/contexts/I18nContext";
import { useWebcamBackgroundBlurStatus } from "@/hooks/useWebcamBackgroundBlurStatus";
import { DEFAULT_WEBCAM_BACKGROUND_BLUR } from "@/lib/webcamBackgroundBlur";
import { SliderControl } from "../SliderControl";
import {
	DEFAULT_WEBCAM_MARGIN,
	DEFAULT_WEBCAM_POSITION_PRESET,
	DEFAULT_WEBCAM_POSITION_X,
	DEFAULT_WEBCAM_POSITION_Y,
	DEFAULT_WEBCAM_REACT_TO_ZOOM,
	DEFAULT_WEBCAM_ROUNDNESS,
	DEFAULT_WEBCAM_SHADOW,
	DEFAULT_WEBCAM_SIZE,
	type WebcamOverlaySettings,
	type WebcamPositionPreset,
	type WebcamShape,
} from "../types";
import { WebcamCropControl } from "../WebcamCropControl";
import {
	getCropMatchedWebcamHeightPercent,
	getWebcamPositionForPreset,
	normalizeWebcamCropRegion,
	resolveWebcamCorner,
} from "../webcamOverlay";

interface WebcamSettingsProps {
	advanced: boolean;
	webcam?: WebcamOverlaySettings;
	webcamPreviewSrc: string | null;
	webcamPreviewCurrentTime: number;
	webcamPlayheadMs: number;
	webcamPreviewPlaying: boolean;
	onWebcamChange?: (webcam: WebcamOverlaySettings) => void;
	onUploadWebcam?: () => void;
}

const RECTANGLE_WEBCAM_HEIGHT = 35;

const WEBCAM_POSITION_PRESETS: Array<{
	preset: Exclude<WebcamPositionPreset, "custom">;
	label: string;
}> = [
	{ preset: "top-left", label: "Top left" },
	{ preset: "top-center", label: "Top center" },
	{ preset: "top-right", label: "Top right" },
	{ preset: "center-left", label: "Center left" },
	{ preset: "center", label: "Center" },
	{ preset: "center-right", label: "Center right" },
	{ preset: "bottom-left", label: "Bottom left" },
	{ preset: "bottom-center", label: "Bottom center" },
	{ preset: "bottom-right", label: "Bottom right" },
];

function WebcamShapePreview({ shape, soft = false }: { shape: WebcamShape; soft?: boolean }) {
	const clipId = useId();
	const frame =
		shape === "circle" ? (
			<circle cx="32" cy="24" r="15" />
		) : shape === "squircle" ? (
			<rect x="17" y="9" width="30" height="30" rx="6" />
		) : (
			<rect x="8" y="10.5" width="48" height="27" rx="5.4" />
		);
	return (
		<svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden="true">
			<defs>
				<clipPath id={clipId}>{frame}</clipPath>
				{soft && (
					<>
						<filter id={`${clipId}-blur`}>
							<feGaussianBlur stdDeviation="1.4" />
						</filter>
						<mask id={`${clipId}-fade`} style={{ maskType: "alpha" }}>
							<g fill="white" filter={`url(#${clipId}-blur)`}>
								<g transform="translate(3.2 2.4) scale(.9)">{frame}</g>
							</g>
						</mask>
					</>
				)}
			</defs>
			<g mask={soft ? `url(#${clipId}-fade)` : undefined}>
				<g fill="currentColor" fillOpacity="0.1">
					{frame}
				</g>
				<g clipPath={`url(#${clipId})`} fill="currentColor" opacity="0.55">
					<circle cx="32" cy="20" r="5.8" />
					<path d="M17 43v-4c0-7.8 6.7-12 15-12s15 4.2 15 12v4Z" />
				</g>
			</g>
		</svg>
	);
}

function WebcamSourceButton({
	sourcePath,
	onChangeSource,
}: {
	sourcePath: string;
	onChangeSource?: () => void;
}) {
	const tSettings = useScopedT("settings");
	const [sourceOpen, setSourceOpen] = useState(false);
	const webcamFileName = sourcePath.split(/[\\/]/).pop();
	return (
		<Popover open={sourceOpen} onOpenChange={setSourceOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="secondary"
					size="icon"
					className="size-9 shrink-0 rounded-xl"
					aria-label={tSettings("effects.webcamSource", "Webcam source")}
					title={tSettings("effects.webcamSource", "Webcam source")}
				>
					<FolderSimple weight="fill" className="size-4" aria-hidden="true" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				className="w-72 space-y-3"
				aria-label={tSettings("effects.webcamSource", "Webcam source")}
			>
				<div className="space-y-1.5">
					<p className="break-all text-xs font-medium">{webcamFileName}</p>
					<p className="select-text break-all text-xs leading-relaxed text-muted-foreground">
						{sourcePath}
					</p>
				</div>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					className="w-full gap-2"
					disabled={!onChangeSource}
					onPress={() => {
						setSourceOpen(false);
						onChangeSource?.();
					}}
				>
					<Upload className="size-3.5" aria-hidden="true" />
					{tSettings("effects.changeWebcamSource", "Change source")}
				</Button>
			</PopoverContent>
		</Popover>
	);
}

export function WebcamSettings({
	advanced,
	webcam,
	webcamPreviewSrc,
	webcamPreviewCurrentTime,
	webcamPlayheadMs,
	webcamPreviewPlaying,
	onWebcamChange,
	onUploadWebcam,
}: WebcamSettingsProps) {
	const tSettings = useScopedT("settings");
	const webcamBlurStatus = useWebcamBackgroundBlurStatus();
	const webcamFileName = webcam?.sourcePath?.split(/[\\/]/).pop() ?? null;
	const webcamPositionPreset = webcam?.positionPreset ?? DEFAULT_WEBCAM_POSITION_PRESET;
	const webcamPositionX = webcam?.positionX ?? DEFAULT_WEBCAM_POSITION_X;
	const webcamPositionY = webcam?.positionY ?? DEFAULT_WEBCAM_POSITION_Y;
	const webcamWidth = webcam?.width ?? webcam?.size ?? DEFAULT_WEBCAM_SIZE;
	const webcamHeight = webcam?.height ?? webcam?.size ?? DEFAULT_WEBCAM_SIZE;
	const webcamCrop = normalizeWebcamCropRegion(webcam?.cropRegion);

	const saveBlurPreference = (webcamBackgroundBlur: WebcamOverlaySettings["backgroundBlur"]) => {
		if (!webcam || !onWebcamChange) return;
		void saveEditorBlurPreference(webcamBackgroundBlur);
	};

	const updateWebcam = (patch: Partial<WebcamOverlaySettings>) => {
		if (!webcam || !onWebcamChange) return;
		if (patch.backgroundBlur) invalidateEditorBlurRetry();
		onWebcamChange({ ...webcam, ...patch });
	};

	const applyWebcamPositionPreset = (preset: WebcamPositionPreset) => {
		if (!webcam) return;

		if (preset === "custom") {
			updateWebcam({ positionPreset: "custom" });
			return;
		}

		const position = getWebcamPositionForPreset(preset);
		updateWebcam({
			positionPreset: preset,
			positionX: position.x,
			positionY: position.y,
			corner: resolveWebcamCorner(preset, webcam.corner),
		});
	};

	if (!webcam?.sourcePath) {
		return (
			<section className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-default/40 px-5 py-6 text-center">
				<div className="flex size-10 items-center justify-center rounded-xl bg-default text-muted-foreground">
					<VideoCamera className="size-5" aria-hidden="true" />
				</div>
				<p className="text-sm font-medium">
					{tSettings("effects.addWebcamVideo", "Add a webcam video")}
				</p>
				<p className="text-xs leading-relaxed text-muted-foreground">
					{tSettings(
						"effects.webcamVideoHint",
						"Use your recorded camera or add a video to appear alongside your screen.",
					)}
				</p>
				<Button
					type="button"
					variant="outline"
					onClick={onUploadWebcam}
					disabled={!onUploadWebcam}
					className="w-full gap-2"
				>
					<Upload className="size-4" aria-hidden="true" />
					{tSettings("effects.uploadWebcamFootage")}
				</Button>
			</section>
		);
	}

	return (
		<section className="flex flex-col gap-4" data-webcam-settings>
			<div className="rounded-lg bg-foreground/[0.03] px-2.5 py-2">
				<div className="flex items-center justify-between gap-3">
					<span className="text-[10px] text-muted-foreground">
						{tSettings("effects.webcamBackgroundBlur")}
					</span>
					<Switch
						aria-label={tSettings("effects.webcamBackgroundBlur")}
						checked={
							webcam?.backgroundBlur.enabled ?? DEFAULT_WEBCAM_BACKGROUND_BLUR.enabled
						}
						onCheckedChange={(enabled) => {
							const backgroundBlur = {
								...(webcam?.backgroundBlur ?? DEFAULT_WEBCAM_BACKGROUND_BLUR),
								enabled,
							};
							updateWebcam({ backgroundBlur });
							saveBlurPreference(backgroundBlur);
						}}
						className="data-[state=checked]:bg-[#2563EB] scale-75"
					/>
				</div>
				{webcam?.backgroundBlur.enabled ? (
					<div className="mt-2 flex flex-col gap-1.5">
						<SliderControl
							label={tSettings("effects.webcamBackgroundBlurStrength")}
							value={webcam.backgroundBlur.amount}
							min={1}
							max={20}
							step={1}
							onChange={(amount) =>
								updateWebcam({
									backgroundBlur: {
										...webcam.backgroundBlur,
										amount,
									},
								})
							}
							onCommit={(amount) =>
								saveBlurPreference({ ...webcam.backgroundBlur, amount })
							}
							formatValue={(amount) => `${Math.round(amount)}`}
						/>
						{webcamBlurStatus.status === "loading" ? (
							<p className="px-1 text-[10px] text-muted-foreground">
								{tSettings("effects.webcamBackgroundBlurLoading")}
							</p>
						) : null}
						{webcamBlurStatus.status === "error" ? (
							<div className="flex items-center justify-between gap-2 px-1 text-[10px] text-amber-500">
								<span>{tSettings("effects.webcamBackgroundBlurUnavailable")}</span>
								<button
									type="button"
									className="underline"
									onClick={webcamBlurStatus.retry}
								>
									{tSettings("effects.webcamBackgroundBlurRetry")}
								</button>
							</div>
						) : null}
					</div>
				) : null}
			</div>
			<ChoiceGroup
				type="single"
				aria-label={tSettings("effects.webcamPreviewFrame", "Frame")}
				value={webcam.enabled ? (webcam.previewFrame ?? "soft-blur") : "hide"}
				className="grid grid-cols-3 gap-2"
				onValueChange={(frame) => {
					if (frame === "hide") updateWebcam({ enabled: false });
					else if (frame === "standard" || frame === "soft-blur")
						updateWebcam({ enabled: true, previewFrame: frame });
				}}
			>
				{(
					[
						["standard", "webcamFrameStandard", "Standard"],
						["soft-blur", "webcamFrameSoftBlur", "Soft blur"],
						["hide", "webcamFrameHide", "Hide"],
					] as const
				).map(([value, key, label]) => (
					<ChoiceItem
						key={value}
						value={value}
						aria-label={tSettings(`effects.${key}`, label)}
						className="!h-auto min-w-0 flex-col !justify-start gap-1 !rounded-xl !px-2 !py-2 text-center text-xs whitespace-normal"
					>
						{value === "hide" ? (
							<span className="h-12" aria-hidden="true" />
						) : (
							<WebcamShapePreview
								shape={webcam.shape ?? "squircle"}
								soft={value === "soft-blur"}
							/>
						)}
						<span>{tSettings(`effects.${key}`, label)}</span>
					</ChoiceItem>
				))}
			</ChoiceGroup>
			{webcam.enabled && (
				<Button
					type="button"
					variant="outline"
					disabled={
						!onWebcamChange ||
						(webcam.hideAfterMs === undefined && !(webcamPlayheadMs > 0))
					}
					onPress={() =>
						updateWebcam({
							hideAfterMs:
								webcam.hideAfterMs === undefined ? webcamPlayheadMs : undefined,
						})
					}
				>
					{webcam.hideAfterMs === undefined
						? tSettings("effects.webcamEndHere", "End webcam at playhead")
						: tSettings("effects.webcamRestore", "Reset webcam end")}
				</Button>
			)}
			{advanced && (
				<div className="flex min-w-0 items-center gap-2.5" data-webcam-source>
					<WebcamSourceButton
						sourcePath={webcam.sourcePath}
						onChangeSource={onUploadWebcam}
					/>
					<p
						className="min-w-0 flex-1 truncate text-xs font-medium"
						title={webcamFileName ?? undefined}
					>
						{webcamFileName}
					</p>
				</div>
			)}
			<div className="flex flex-col gap-4">
				{advanced && (
					<>
						<div className="flex items-center justify-between py-2">
							<span className="text-xs text-muted-foreground">
								{tSettings("effects.webcamReactToZoom")}
							</span>
							<Switch
								aria-label={tSettings("effects.webcamReactToZoom")}
								checked={webcam?.reactToZoom ?? DEFAULT_WEBCAM_REACT_TO_ZOOM}
								onCheckedChange={(reactToZoom) => updateWebcam({ reactToZoom })}
							/>
						</div>
						<div className="flex items-center justify-between py-2">
							<span className="text-xs text-muted-foreground">
								{tSettings("effects.webcamMirror", "Mirror webcam")}
							</span>
							<Switch
								aria-label={tSettings("effects.webcamMirror", "Mirror webcam")}
								checked={webcam?.mirror ?? true}
								onCheckedChange={(mirror) => updateWebcam({ mirror })}
							/>
						</div>
					</>
				)}
				<div className="w-full">
					<ChoiceGroup
						aria-label={tSettings("effects.webcamPosition", "Position")}
						value={webcamPositionPreset}
						onValueChange={(value) =>
							applyWebcamPositionPreset(value as WebcamPositionPreset)
						}
						className="grid w-full grid-cols-3 gap-1 rounded-xl border border-border bg-default/50 p-1.5"
					>
						{WEBCAM_POSITION_PRESETS.map((option) => (
							<ChoiceItem
								key={option.preset}
								value={option.preset}
								aria-label={tSettings(
									`effects.webcamPositions.${option.preset}`,
									option.label,
								)}
								textValue={tSettings(
									`effects.webcamPositions.${option.preset}`,
									option.label,
								)}
								className="!h-6 !min-h-0 !rounded-md !border-0 !p-0"
							>
								<span
									aria-hidden="true"
									className={`size-2 rounded-full ${webcamPositionPreset === option.preset ? "bg-accent" : "bg-foreground/25"}`}
								/>
							</ChoiceItem>
						))}
					</ChoiceGroup>
				</div>

				{advanced ? (
					<>
						<SliderControl
							label={tSettings("effects.webcamHorizontal", "Horizontal")}
							value={webcamPositionX * 100}
							min={0}
							max={100}
							step={1}
							onChange={(v) =>
								updateWebcam({
									positionPreset: "custom",
									positionX: v / 100,
								})
							}
							formatValue={(v) => `${Math.round(v)}%`}
						/>
						<SliderControl
							label={tSettings("effects.webcamVertical", "Vertical")}
							value={webcamPositionY * 100}
							min={0}
							max={100}
							step={1}
							onChange={(v) =>
								updateWebcam({
									positionPreset: "custom",
									positionY: v / 100,
								})
							}
							formatValue={(v) => `${Math.round(v)}%`}
						/>
					</>
				) : null}
				<div className="flex flex-col gap-2">
					<ChoiceGroup
						type="single"
						aria-label={tSettings("effects.webcamShape", "Shape")}
						value={webcam?.shape ?? "squircle"}
						className="grid grid-cols-3 gap-2"
						onValueChange={(shape) => {
							if (
								shape === "circle" ||
								shape === "squircle" ||
								shape === "rectangle"
							) {
								const height =
									shape === "rectangle"
										? RECTANGLE_WEBCAM_HEIGHT
										: DEFAULT_WEBCAM_SIZE;
								const width =
									shape === "rectangle" ? height * (16 / 9) : DEFAULT_WEBCAM_SIZE;
								updateWebcam({
									shape,
									roundness: DEFAULT_WEBCAM_ROUNDNESS,
									width,
									size: width,
									height,
								});
							}
						}}
					>
						{(
							[
								["circle", "webcamCircle", "Circle"],
								["squircle", "webcamSquircle", "Square"],
								["rectangle", "webcamRectangle", "Rectangle"],
							] as const
						).map(([shape, key, label]) => (
							<ChoiceItem
								key={shape}
								value={shape}
								aria-label={tSettings(`effects.${key}`, label)}
								title={tSettings(`effects.${key}`, label)}
								className="!h-16 !p-0 !rounded-xl"
							>
								<WebcamShapePreview shape={shape} />
							</ChoiceItem>
						))}
					</ChoiceGroup>
				</div>
				{advanced && (
					<SliderControl
						label={tSettings("effects.webcamWidth", "Webcam Width")}
						value={webcamWidth}
						min={10}
						max={100}
						step={1}
						onChange={(v) =>
							updateWebcam({
								width: v,
								size: v,
								...(webcam?.shape === "squircle" ? { height: v } : {}),
							})
						}
						formatValue={(v) => `${Math.round(v)}%`}
					/>
				)}
				{advanced && webcam?.shape !== "circle" && (
					<SliderControl
						label={tSettings("effects.webcamHeight", "Webcam Height")}
						value={webcamHeight}
						min={10}
						max={100}
						step={1}
						onChange={(v) => updateWebcam({ height: v })}
						formatValue={(v) => `${Math.round(v)}%`}
					/>
				)}
				<WebcamCropControl
					cropRegion={webcamCrop}
					mirrored={webcam?.mirror ?? true}
					previewSrc={webcamPreviewSrc}
					previewCurrentTime={webcamPreviewCurrentTime}
					previewPlaying={webcamPreviewPlaying}
					previewTimeOffsetMs={webcam?.timeOffsetMs}
					onCropChange={(cropRegion, previewFrame) =>
						updateWebcam({
							cropRegion,
							height: previewFrame
								? getCropMatchedWebcamHeightPercent(
										webcamWidth,
										webcamHeight,
										previewFrame.width,
										previewFrame.height,
										cropRegion,
										webcam?.shape,
									)
								: webcamHeight,
						})
					}
				/>
				{advanced && (
					<SliderControl
						label={tSettings("effects.webcamMargin", "Margin")}
						value={webcam?.margin ?? DEFAULT_WEBCAM_MARGIN}
						min={0}
						max={96}
						step={1}
						onChange={(v) => updateWebcam({ margin: v })}
						formatValue={(v) => `${Math.round(v)}px`}
					/>
				)}
				{advanced && webcam?.shape !== "circle" && (
					<SliderControl
						label={tSettings("effects.webcamRoundness")}
						value={webcam?.roundness ?? DEFAULT_WEBCAM_ROUNDNESS}
						min={0}
						max={100}
						step={1}
						onChange={(v) => updateWebcam({ roundness: v })}
						formatValue={(v) => `${Math.round(v)}%`}
					/>
				)}
				{advanced && (
					<SliderControl
						label={tSettings("effects.webcamShadow")}
						value={webcam?.shadow ?? DEFAULT_WEBCAM_SHADOW}
						min={0}
						max={1}
						step={0.01}
						onChange={(v) => updateWebcam({ shadow: v })}
						formatValue={(v) => `${Math.round(v * 100)}%`}
					/>
				)}
			</div>
		</section>
	);
}
