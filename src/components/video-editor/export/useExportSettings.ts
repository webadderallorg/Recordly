import { useEffect, useMemo, useState } from "react";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import type {
	ExportBackendPreference,
	ExportEncodingMode,
	ExportFormat,
	ExportLoudnessNormalization,
	ExportMp4FrameRate,
	ExportPipelineModel,
	ExportQuality,
	GifFrameRate,
	GifSizePreset,
} from "@/lib/exporter";
import { projectCaptionCues } from "../captionTimeline";
import { type EditorPreferences, saveEditorPreferences } from "../editorPreferences";
import { DEFAULT_MP4_EXPORT_FRAME_RATE } from "../exportPreferences";
import type { CaptionCue, ClipRegion } from "../types";

const METAL_SETTING = "recordly.export.nativeMetal";

export function useExportSettings(
	preferences: EditorPreferences,
	autoCaptions: CaptionCue[],
	clips: ClipRegion[],
) {
	const [includeCaptionSidecar, setIncludeCaptionSidecar] = useState(
		preferences.includeCaptionSidecar,
	);
	const [publishDestination, setPublishDestination] = useState(preferences.publishDestination);
	const [advancedExportSettings, setAdvancedExportSettings] = useState(
		preferences.advancedExportSettings,
	);
	const [customExportResolution, setCustomExportResolution] = useState(
		preferences.customExportResolution,
	);
	const [exportQuality, setExportQuality] = useState<ExportQuality>(preferences.exportQuality);
	const [exportEncodingMode, setExportEncodingMode] = useState<ExportEncodingMode>(
		preferences.exportEncodingMode,
	);
	const [exportBackendPreference, setExportBackendPreference] = useState<ExportBackendPreference>(
		preferences.exportBackendPreference,
	);
	const [exportPipelineModel, setExportPipelineModel] = useState<ExportPipelineModel>(
		preferences.exportPipelineModel,
	);
	const [mp4FrameRate, setMp4FrameRate] = useState<ExportMp4FrameRate>(
		preferences.mp4FrameRate ?? DEFAULT_MP4_EXPORT_FRAME_RATE,
	);
	const [exportFormat, setExportFormat] = useState<ExportFormat>(preferences.exportFormat);
	const [gifFrameRate, setGifFrameRate] = useState<GifFrameRate>(preferences.gifFrameRate);
	const metalAvailable =
		typeof window !== "undefined" && window.electronAPI?.metalExportEnabled === true;
	const [nativeMetalExport, setMetal] = useState(
		() => metalAvailable && loadAppSetting<boolean>(METAL_SETTING) !== false,
	);
	const setNativeMetalExport = (enabled: boolean) => {
		setMetal(enabled);
		if (!saveAppSetting(METAL_SETTING, enabled))
			console.warn("[export] Could not persist Metal preference");
	};
	const [gifOptimizeSize, setGifOptimizeSize] = useState(false);
	const [gifLoop, setGifLoop] = useState(preferences.gifLoop);
	const [gifSizePreset, setGifSizePreset] = useState<GifSizePreset>(preferences.gifSizePreset);
	const [loudnessNormalization, setLoudnessNormalization] = useState<ExportLoudnessNormalization>(
		preferences.loudnessNormalization,
	);
	useEffect(() => {
		saveEditorPreferences({
			advancedExportSettings,
			customExportResolution,
			publishDestination,
			includeCaptionSidecar,
			exportQuality,
			exportEncodingMode,
			exportBackendPreference,
			exportPipelineModel,
			mp4FrameRate,
			exportFormat,
			gifFrameRate,
			gifLoop,
			gifSizePreset,
			loudnessNormalization,
		});
	}, [
		advancedExportSettings,
		customExportResolution,
		publishDestination,
		includeCaptionSidecar,
		exportQuality,
		exportEncodingMode,
		exportBackendPreference,
		exportPipelineModel,
		mp4FrameRate,
		exportFormat,
		gifFrameRate,
		gifLoop,
		gifSizePreset,
		loudnessNormalization,
	]);

	const captionSidecarCues = useMemo(
		() =>
			projectCaptionCues(autoCaptions, clips)
				.filter(
					(cue) =>
						Number.isFinite(cue.startMs) &&
						Number.isFinite(cue.endMs) &&
						cue.endMs > cue.startMs &&
						typeof cue.text === "string" &&
						cue.text.trim().length > 0,
				)
				.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
		[autoCaptions, clips],
	);

	return {
		metalAvailable,
		nativeMetalExport,
		setNativeMetalExport,
		publishDestination,
		setPublishDestination,
		includeCaptionSidecar,
		setIncludeCaptionSidecar,
		exportQuality,
		setExportQuality,
		advancedExportSettings,
		setAdvancedExportSettings,
		customExportResolution,
		setCustomExportResolution,
		exportEncodingMode: advancedExportSettings ? exportEncodingMode : ("balanced" as const),
		setExportEncodingMode,
		exportBackendPreference,
		setExportBackendPreference,
		exportPipelineModel,
		setExportPipelineModel,
		mp4FrameRate,
		setMp4FrameRate,
		exportFormat,
		setExportFormat,
		gifFrameRate,
		setGifFrameRate,
		gifLoop,
		setGifLoop,
		gifOptimizeSize,
		setGifOptimizeSize,
		gifSizePreset,
		setGifSizePreset,
		loudnessNormalization: advancedExportSettings ? loudnessNormalization : ("off" as const),
		setLoudnessNormalization,
		captionSidecarCues,
	};
}
