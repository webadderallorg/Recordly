import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { Switch } from "@/components/ui/switch";
import { CURSOR_MOTION_PRESETS } from "@/components/video-editor/cursorMotionPresets";
import { DEFAULT_EDITOR_PREFERENCES } from "@/components/video-editor/editorPreferences";
import type { Camera3DPreset, ZoomDepth, ZoomMode } from "@/components/video-editor/types";
import { SectionLabel } from "./SettingsSectionLabel";
import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import { useSettingsTranslations } from "./useSettingsTranslations";

const ZOOM_DEPTH_OPTIONS: Array<{ depth: ZoomDepth; factor: number }> = [
	{ depth: 1, factor: 1.25 },
	{ depth: 2, factor: 1.5 },
	{ depth: 3, factor: 1.8 },
	{ depth: 4, factor: 2.2 },
	{ depth: 5, factor: 3.5 },
	{ depth: 6, factor: 5 },
];

export const zoomSettingsKeys = [
	"advanced",
	"selectedZoomDepth",
	"onZoomDepthChange",
	"selectedZoomId",
	"selectedZoomMode",
	"onZoomModeChange",
	"selectedCameraMove",
	"onCameraMoveChange",
	"zoomInDurationMs",
	"onZoomInDurationMsChange",
	"zoomOutDurationMs",
	"onZoomOutDurationMsChange",
	"onCameraSpringStiffnessMultiplierChange",
	"onCameraSpringDampingMultiplierChange",
	"onCameraSpringMassMultiplierChange",
	"zoomClassicMode",
	"zoom3DEnabled",
	"onZoomClassicModeChange",
	"onZoom3DEnabledChange",
] as const;
type Props = Pick<ResolvedSettingsPanelProps, (typeof zoomSettingsKeys)[number]>;
export function ZoomSettings(props: Props) {
	const {
		advanced,
		selectedZoomDepth,
		onZoomDepthChange,
		selectedZoomId,
		selectedZoomMode,
		onZoomModeChange,
		selectedCameraMove,
		onCameraMoveChange,
		zoomInDurationMs,
		onZoomInDurationMsChange,
		zoomOutDurationMs,
		onZoomOutDurationMsChange,
		onCameraSpringStiffnessMultiplierChange,
		onCameraSpringDampingMultiplierChange,
		onCameraSpringMassMultiplierChange,
		zoomClassicMode,
		zoom3DEnabled,
		onZoomClassicModeChange,
		onZoom3DEnabledChange,
	} = props;
	const { te, tSettings, t, formatNumber } = useSettingsTranslations();
	const activePreset = Object.values(CURSOR_MOTION_PRESETS).find(
		(preset) =>
			!zoomClassicMode &&
			preset.zoomInDurationMs === zoomInDurationMs &&
			preset.zoomOutDurationMs === zoomOutDurationMs,
	);
	const resetZoomSection = () => {
		onCameraSpringStiffnessMultiplierChange?.(
			DEFAULT_EDITOR_PREFERENCES.cameraSpringStiffnessMultiplier,
		);
		onCameraSpringDampingMultiplierChange?.(
			DEFAULT_EDITOR_PREFERENCES.cameraSpringDampingMultiplier,
		);
		onCameraSpringMassMultiplierChange?.(DEFAULT_EDITOR_PREFERENCES.cameraSpringMassMultiplier);
		onZoomInDurationMsChange?.(DEFAULT_EDITOR_PREFERENCES.zoomInDurationMs);
		onZoomOutDurationMsChange?.(DEFAULT_EDITOR_PREFERENCES.zoomOutDurationMs);
		onZoomClassicModeChange?.(false);
		onZoom3DEnabledChange?.(true);
	};

	return (
		<section className="flex flex-col gap-4">
			{selectedZoomId && (
				<>
					<SectionLabel>{tSettings("zoom.mode", "Mode")}</SectionLabel>
					<div className="mb-1">
						<ChoiceGroup
							aria-label={te("zoomMode", "Zoom mode")}
							value={selectedZoomMode ?? "auto"}
							onValueChange={(value) => onZoomModeChange?.(value as ZoomMode)}
							className="grid grid-cols-2 gap-2"
						>
							<ChoiceItem value="auto">
								{tSettings("zoom.modeAuto", "Auto")}
							</ChoiceItem>
							<ChoiceItem value="manual">
								{tSettings("zoom.modeManual", "Manual")}
							</ChoiceItem>
						</ChoiceGroup>
						{selectedZoomMode === "manual" && (
							<p className="mt-1.5 text-xs text-muted-foreground/70">
								{tSettings(
									"zoom.modeManualDescription",
									"Set a fixed focus point for this zoom",
								)}
							</p>
						)}
					</div>
					<SectionLabel>{tSettings("zoom.amount", "Amount")}</SectionLabel>
					<ChoiceGroup
						aria-label={te("zoomLevel", "Zoom level")}
						value={String(selectedZoomDepth)}
						onValueChange={(value) => onZoomDepthChange?.(Number(value) as ZoomDepth)}
						className="grid grid-cols-3 gap-2"
					>
						{ZOOM_DEPTH_OPTIONS.map((option) => (
							<ChoiceItem key={option.depth} value={String(option.depth)}>
								{formatNumber(option.factor)}×
							</ChoiceItem>
						))}
					</ChoiceGroup>
					{zoom3DEnabled && (
						<>
							<SectionLabel>
								{tSettings("effects.camera3d", "3D Camera Moves")}
							</SectionLabel>
							<ChoiceGroup
								aria-label={tSettings("effects.camera3d", "3D Camera Moves")}
								value={selectedCameraMove ?? "none"}
								onValueChange={(value) =>
									onCameraMoveChange?.(value as Camera3DPreset)
								}
								className="grid grid-cols-3 gap-2"
							>
								{(
									[
										"none",
										"tilt-left",
										"tilt-right",
										"tilt-up",
										"tilt-down",
										"dolly",
									] as const
								).map((preset) => (
									<ChoiceItem key={preset} value={preset}>
										{tSettings("effects.cameraMove." + preset, preset)}
									</ChoiceItem>
								))}
							</ChoiceGroup>
						</>
					)}
				</>
			)}
			<TypingActivityPreference />
			<div className="flex flex-col gap-3">
				<SectionLabel>{tSettings("effects.motionPresetsTitle", "Presets")}</SectionLabel>
				<ChoiceGroup
					aria-label={tSettings("effects.motionPresetsTitle", "Presets")}
					value={activePreset?.id ?? ""}
					onValueChange={(value) => {
						const preset = Object.values(CURSOR_MOTION_PRESETS).find(
							(item) => item.id === value,
						);
						if (!preset) return;
						onZoomInDurationMsChange?.(preset.zoomInDurationMs);
						onZoomOutDurationMsChange?.(preset.zoomOutDurationMs);
						onZoomClassicModeChange?.(false);
					}}
					className="grid grid-cols-2 gap-2"
				>
					{Object.values(CURSOR_MOTION_PRESETS).map((preset) => (
						<ChoiceItem key={preset.id} value={preset.id}>
							{tSettings(`effects.motionPresets.${preset.id}.label`, preset.label)}
						</ChoiceItem>
					))}
				</ChoiceGroup>
			</div>
			{advanced && (
				<>
					<div className="flex items-center justify-between gap-3">
						<SectionLabel>{tSettings("zoom.globalSettings", "Animation")}</SectionLabel>
						<Button
							variant="ghost"
							size="sm"
							className="text-xs text-muted"
							type="button"
							onClick={resetZoomSection}
						>
							{t("common.actions.reset", "Reset")}
						</Button>
					</div>
					<div className="flex items-center justify-between py-2">
						<span className="text-xs text-muted-foreground">
							{tSettings("effects.classicZoom", "Classic Animation")}
						</span>
						<Switch
							aria-label={tSettings("effects.classicZoom", "Classic Animation")}
							checked={zoomClassicMode}
							onCheckedChange={(v) => onZoomClassicModeChange?.(v)}
						/>
					</div>
					<div className="flex items-center justify-between py-2">
						<span className="text-xs text-muted-foreground">
							{tSettings("effects.camera3d", "3D Camera Moves")}
						</span>
						<Switch
							aria-label={tSettings("effects.camera3d", "3D Camera Moves")}
							checked={zoom3DEnabled}
							onCheckedChange={(v) => onZoom3DEnabledChange?.(v)}
						/>
					</div>
				</>
			)}
		</section>
	);
}

function TypingActivityPreference() {
	const { tSettings } = useSettingsTranslations();
	const [enabled, setEnabled] = useState<boolean | null>(null);
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let live = true;
		const api = window.electronAPI;
		if (!api?.getRecordingPreferences || !api?.getPlatform) return;
		void Promise.all([api.getPlatform(), api.getRecordingPreferences()])
			.then(([platform, prefs]) => {
				if (live && prefs.success && (platform === "win32" || platform === "linux"))
					setEnabled(prefs.typingActivityEnabled === true);
			})
			.catch(() => {
				if (live) setFailed(true);
			});
		return () => {
			live = false;
		};
	}, []);
	const label = tSettings("effects.typingActivity", "Typing activity for future recordings");
	if (enabled === null && !failed) return null;
	return (
		<div className="flex flex-col gap-1">
			{enabled !== null && (
				<>
					<div className="flex items-center justify-between gap-3">
						<span className="text-xs text-muted-foreground">{label}</span>
						<Switch
							aria-label={label}
							checked={enabled}
							disabled={saving}
							onCheckedChange={async (value) => {
								setSaving(true);
								setFailed(false);
								try {
									const result = await window.electronAPI.setRecordingPreferences(
										{ typingActivityEnabled: value },
									);
									if (result.success) setEnabled(value);
									else setFailed(true);
								} catch {
									setFailed(true);
								} finally {
									setSaving(false);
								}
							}}
						/>
					</div>
					<p className="text-xs text-muted-foreground">
						{tSettings(
							"effects.typingPrivacy",
							"Save active seconds and approximate pointer positions across apps for zoom suggestions. No keys are saved. Windows and Linux X11 only.",
						)}
					</p>
				</>
			)}
			{failed && (
				<p role="alert">
					{tSettings(
						"effects.typingError",
						"Could not access the typing activity setting.",
					)}
				</p>
			)}
		</div>
	);
}
