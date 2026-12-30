import { normalizeCaptureMetadata as normalizeProjectCaptureMetadata } from "@/shared/iosCapture";
export { normalizeProjectCaptureMetadata };
import { DEFAULT_WALLPAPER_PATH } from "@/lib/wallpapers";
import { ASPECT_RATIOS, type AspectRatio, isCustomAspectRatio } from "@/utils/aspectRatioUtils";
import {
	EXTENDED_PROJECT_VERSION,
	isProjectVersion,
	TRACKED_MASK_PROJECT_VERSION,
} from "../../shared/projectVersion";
import { rippleRegionAnchors, rippleRegions } from "./clipSequence";
import { normalizeProjectCaptions } from "./projectCaptionsNormalization";
import { normalizeProjectCrop } from "./projectCropNormalization";
import { normalizeProjectCursorMotion } from "./projectCursorMotionNormalization";
import { normalizeProjectEffects } from "./projectEffectsNormalization";
import { normalizeProjectOverlayRegions } from "./projectOverlayRegionsNormalization";
import type { EditorProjectData, ProjectEditorState } from "./projectPersistenceTypes";
import {
	clamp,
	getDefaultBorderRadiusPercent,
	isFiniteNumber,
	migrateLegacyBorderRadius,
	normalizeZoomTransitionEasing,
	PROJECT_VERSION,
} from "./projectPersistenceUtils";
import { normalizeProjectTimeline } from "./projectTimelineNormalization";
import { normalizeProjectWebcam } from "./projectWebcamNormalization";
import {
	ADVANCED_VERTICAL_PADDING_MAX,
	DEFAULT_CONNECTED_ZOOM_EASING,
	DEFAULT_CURSOR_CLICK_EFFECT,
	DEFAULT_CURSOR_MOTION_BLUR,
	DEFAULT_CURSOR_SWAY,
	DEFAULT_CURSOR_ZOOM_SCALING,
	DEFAULT_PADDING,
	DEFAULT_SHADOW_INTENSITY,
	DEFAULT_ZOOM_IN_EASING,
	DEFAULT_ZOOM_OUT_EASING,
	DEFAULT_ZOOM_SMOOTHNESS,
	normalizeCursorClickEffectStyle,
	type Padding,
} from "./types";
import { normalizeCursorIdleHideSettings } from "./videoPlayback/cursorIdleVisibility";

export { fromFileUrl, resolveVideoUrl, toFileUrl } from "./projectMediaPaths";
export { type EditorProjectData, type ProjectEditorState } from "./projectPersistenceTypes";
export {
	getDefaultBorderRadiusPercent,
	legacyBorderRadiusPixelsToPercent,
	MACOS_DEFAULT_BORDER_RADIUS_PERCENT,
	PROJECT_VERSION,
	stripPersistedDevMotionBlurSettings,
} from "./projectPersistenceUtils";

export function deriveNextId(prefix: string, ids: string[]): number {
	const max = ids.reduce((acc, id) => {
		const match = id.match(new RegExp(`^${prefix}-(\\d+)$`));
		if (!match) return acc;
		const value = Number(match[1]);
		return Number.isFinite(value) ? Math.max(acc, value) : acc;
	}, 0);
	return max + 1;
}

export function validateProjectData(candidate: unknown): candidate is EditorProjectData {
	if (!candidate || typeof candidate !== "object") return false;
	const project = candidate as Partial<EditorProjectData>;
	if (!isProjectVersion(project.version)) return false;
	if (project.projectId !== undefined && typeof project.projectId !== "string") return false;
	if (typeof project.videoPath !== "string" || !project.videoPath) return false;
	if (!project.editor || typeof project.editor !== "object") return false;
	return true;
}
export function normalizePadding(value: unknown, fallback: Padding = DEFAULT_PADDING): Padding {
	if (value && typeof value === "object") {
		const p = value as Partial<Padding>;
		const linked = typeof p.linked === "boolean" ? p.linked : true;
		const verticalMax = linked ? 100 : ADVANCED_VERTICAL_PADDING_MAX;
		const top = clamp(isFiniteNumber(p.top) ? p.top : fallback.top, 0, verticalMax);
		if (linked) {
			return { top, bottom: top, left: top, right: top, linked: true };
		}
		return {
			top,
			bottom: clamp(isFiniteNumber(p.bottom) ? p.bottom : fallback.bottom, 0, verticalMax),
			left: clamp(isFiniteNumber(p.left) ? p.left : fallback.left, 0, 100),
			right: clamp(isFiniteNumber(p.right) ? p.right : fallback.right, 0, 100),
			linked: false,
		};
	}
	if (typeof value === "number" && isFiniteNumber(value)) {
		const val = clamp(value, 0, 100);
		return { top: val, bottom: val, left: val, right: val, linked: true };
	}
	return { ...fallback };
}

export function normalizeSavedProjectEditor(
	editor: Partial<ProjectEditorState>,
	version: EditorProjectData["version"],
): ProjectEditorState {
	const savedRadius = editor.borderRadius;
	// Saved projects without a radius keep the platform default from before Windows adopted 1%.
	const borderRadius =
		typeof savedRadius === "number" && version === 1
			? migrateLegacyBorderRadius(savedRadius)
			: (savedRadius ?? migrateLegacyBorderRadius(0));
	// Saved projects without zoom scaling keep the cursor growing with zoom, as it did before.
	const cursorZoomScaling = editor.cursorZoomScaling ?? 1;
	return normalizeProjectEditor({ ...editor, borderRadius, cursorZoomScaling });
}

export function normalizeProjectEditor(editor: Partial<ProjectEditorState>): ProjectEditorState {
	const validAspectRatios = new Set<AspectRatio>(ASPECT_RATIOS);
	const {
		normalizedZoomMotionBlur,
		normalizedZoomMotionBlurTuning,
		normalizedBackgroundBlur,
		normalizedZoomInDurationMs,
		normalizedZoomInOverlapMs,
		normalizedZoomOutDurationMs,
		normalizedConnectedZoomGapMs,
		normalizedConnectedZoomDurationMs,
	} = normalizeProjectEffects(editor);
	const {
		normalizedZoomRegions,
		normalizedTrimRegions,
		normalizedClipRegions,
		sequenceClips,
		sequenceChanged,
		normalizedAutoFullTrackClipId,
		normalizedAutoFullTrackClipEndMs,
		normalizedSpeedRegions,
	} = normalizeProjectTimeline(editor);
	const { normalizedAnnotationRegions, normalizedAudioRegions } =
		normalizeProjectOverlayRegions(editor);
	const { normalizedAutoCaptions, normalizedAutoCaptionSettings } =
		normalizeProjectCaptions(editor);
	const { cropX, cropY, cropWidth, cropHeight } = normalizeProjectCrop(editor);
	const {
		normalizedCursorStyle,
		normalizedCursorClickEffectScale,
		normalizedCursorClickEffectOpacity,
		normalizedCursorClickEffectDurationMs,
		normalizedCursorClickEffectColor,
		normalizedCursorPerButtonClickEffects,
		normalizedMotionPreset,
	} = normalizeProjectCursorMotion(
		editor,
		normalizedZoomInDurationMs,
		normalizedZoomOutDurationMs,
	);
	const clipIds = new Set(sequenceClips.map(({ id }) => id));

	return {
		wallpaper: typeof editor.wallpaper === "string" ? editor.wallpaper : DEFAULT_WALLPAPER_PATH,
		shadowIntensity:
			typeof editor.shadowIntensity === "number"
				? editor.shadowIntensity
				: DEFAULT_SHADOW_INTENSITY,
		backgroundBlur: normalizedBackgroundBlur,
		zoomMotionBlur: normalizedZoomMotionBlur,
		zoomMotionBlurTuning: normalizedZoomMotionBlurTuning,
		connectZooms: typeof editor.connectZooms === "boolean" ? editor.connectZooms : true,
		zoomInDurationMs: normalizedMotionPreset.zoomInDurationMs,
		zoomInOverlapMs: normalizedZoomInOverlapMs,
		zoomOutDurationMs: normalizedMotionPreset.zoomOutDurationMs,
		connectedZoomGapMs: normalizedConnectedZoomGapMs,
		connectedZoomDurationMs: normalizedConnectedZoomDurationMs,
		zoomInEasing: normalizeZoomTransitionEasing(editor.zoomInEasing, DEFAULT_ZOOM_IN_EASING),
		zoomOutEasing: normalizeZoomTransitionEasing(editor.zoomOutEasing, DEFAULT_ZOOM_OUT_EASING),
		connectedZoomEasing: normalizeZoomTransitionEasing(
			editor.connectedZoomEasing,
			DEFAULT_CONNECTED_ZOOM_EASING,
		),
		showCursor: typeof editor.showCursor === "boolean" ? editor.showCursor : true,
		loopCursor: typeof editor.loopCursor === "boolean" ? editor.loopCursor : false,
		alwaysUsePointerCursor: editor.alwaysUsePointerCursor === true,
		cursorStyle: normalizedCursorStyle,
		cursorClickEffect: normalizeCursorClickEffectStyle(
			(editor as Partial<ProjectEditorState>).cursorClickEffect,
			DEFAULT_CURSOR_CLICK_EFFECT,
		),
		cursorClickEffectColor: normalizedCursorClickEffectColor,
		cursorPerButtonClickEffects: normalizedCursorPerButtonClickEffects,
		cursorClickEffectScale: normalizedCursorClickEffectScale,
		cursorClickEffectOpacity: normalizedCursorClickEffectOpacity,
		cursorClickEffectDurationMs: normalizedCursorClickEffectDurationMs,
		cursorSize: normalizedMotionPreset.cursorSize,
		cursorSmoothing: normalizedMotionPreset.cursorSmoothing,
		cursorSpringStiffnessMultiplier: normalizedMotionPreset.cursorSpringStiffnessMultiplier,
		cursorSpringDampingMultiplier: normalizedMotionPreset.cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier: normalizedMotionPreset.cursorSpringMassMultiplier,
		cameraSpringStiffnessMultiplier: isFiniteNumber(editor.cameraSpringStiffnessMultiplier)
			? clamp(editor.cameraSpringStiffnessMultiplier, 0.25, 3)
			: 1,
		cameraSpringDampingMultiplier: isFiniteNumber(editor.cameraSpringDampingMultiplier)
			? clamp(editor.cameraSpringDampingMultiplier, 0.25, 3)
			: 1.13,
		cameraSpringMassMultiplier: isFiniteNumber(editor.cameraSpringMassMultiplier)
			? clamp(editor.cameraSpringMassMultiplier, 0.25, 3)
			: 1.12,
		zoomSmoothness: DEFAULT_ZOOM_SMOOTHNESS,
		zoomClassicMode:
			typeof editor.zoomClassicMode === "boolean" ? editor.zoomClassicMode : false,
		cursorIdleHide: normalizeCursorIdleHideSettings(editor.cursorIdleHide),
		cursorMotionBlur: DEFAULT_CURSOR_MOTION_BLUR,
		cursorClickBounce: normalizedMotionPreset.cursorClickBounce,
		cursorClickBounceDuration: normalizedMotionPreset.cursorClickBounceDuration,
		cursorSway: isFiniteNumber((editor as Partial<ProjectEditorState>).cursorSway)
			? clamp((editor as Partial<ProjectEditorState>).cursorSway as number, 0, 2)
			: DEFAULT_CURSOR_SWAY,
		cursorZoomScaling: isFiniteNumber((editor as Partial<ProjectEditorState>).cursorZoomScaling)
			? clamp((editor as Partial<ProjectEditorState>).cursorZoomScaling as number, 0, 1)
			: DEFAULT_CURSOR_ZOOM_SCALING,
		deviceFrame:
			editor.deviceFrame === "iphone-black" || editor.deviceFrame === "iphone-silver"
				? editor.deviceFrame
				: "none",
		borderRadius: isFiniteNumber(editor.borderRadius)
			? clamp(editor.borderRadius, 0, 50)
			: getDefaultBorderRadiusPercent(),
		padding: normalizePadding(editor.padding),
		cropRegion: {
			x: cropX,
			y: cropY,
			width: cropWidth,
			height: cropHeight,
		},
		zoomRegions: sequenceChanged
			? rippleRegions(normalizedZoomRegions, normalizedClipRegions, sequenceClips)
			: normalizedZoomRegions,
		trimRegions: normalizedTrimRegions,
		clipRegions: sequenceClips,
		autoFullTrackClipId: normalizedAutoFullTrackClipId,
		autoFullTrackClipEndMs: normalizedAutoFullTrackClipEndMs,
		speedRegions: normalizedSpeedRegions,
		annotationRegions: sequenceChanged
			? rippleRegions(normalizedAnnotationRegions, normalizedClipRegions, sequenceClips)
			: normalizedAnnotationRegions,
		audioRegions: sequenceChanged
			? rippleRegionAnchors(normalizedAudioRegions, normalizedClipRegions, sequenceClips)
			: normalizedAudioRegions,
		autoCaptions: normalizedAutoCaptions,
		autoCaptionSettings: normalizedAutoCaptionSettings,
		webcam: normalizeProjectWebcam(editor),
		sourceAudioTrackSettingsByClip:
			editor.sourceAudioTrackSettingsByClip &&
			typeof editor.sourceAudioTrackSettingsByClip === "object"
				? Object.fromEntries(
						Object.entries(editor.sourceAudioTrackSettingsByClip).filter(([id]) =>
							clipIds.has(id),
						),
					)
				: {},
		defaultSourceAudioTrackSettings:
			editor.defaultSourceAudioTrackSettings &&
			typeof editor.defaultSourceAudioTrackSettings === "object"
				? editor.defaultSourceAudioTrackSettings
				: {},
		aspectRatio:
			typeof editor.aspectRatio === "string" &&
			(validAspectRatios.has(editor.aspectRatio as AspectRatio) ||
				isCustomAspectRatio(editor.aspectRatio))
				? (editor.aspectRatio as AspectRatio)
				: "native",
	};
}

function needsExtendedFormat(value: unknown) {
	return (
		!!value &&
		typeof value === "object" &&
		(("sourceEndMs" in value && Number.isSafeInteger(value.sourceEndMs)) ||
			("motion" in value && value.motion != null) ||
			("language" in value && value.language != null) ||
			("alternates" in value &&
				Array.isArray(value.alternates) &&
				value.alternates.length > 0))
	);
}

function hasTrackedMasks(value: unknown) {
	return (
		!!value &&
		typeof value === "object" &&
		(("maskGroup" in value && value.maskGroup != null) ||
			("maskTrack" in value && value.maskTrack != null))
	);
}

export function createProjectData(
	videoPath: string,
	editor: Partial<ProjectEditorState>,
	projectId?: string | null,
	history?: EditorProjectData["history"],
	captureMetadata?: unknown,
): EditorProjectData {
	return {
		version:
			editor.annotationRegions?.some(hasTrackedMasks) || history?.values.some(hasTrackedMasks)
				? TRACKED_MASK_PROJECT_VERSION
				: editor.clipRegions?.some(needsExtendedFormat) ||
						editor.autoCaptions?.some(needsExtendedFormat) ||
						editor.annotationRegions?.some(needsExtendedFormat) ||
						history?.values.some(needsExtendedFormat)
					? EXTENDED_PROJECT_VERSION
					: PROJECT_VERSION,
		...(typeof projectId === "string" && projectId.trim().length > 0 ? { projectId } : {}),
		videoPath,
		editor: stripProjectUserPreferences(editor),
		...(history ? { history } : {}),
		...(normalizeProjectCaptureMetadata(captureMetadata)
			? { captureMetadata: normalizeProjectCaptureMetadata(captureMetadata) }
			: {}),
	};
}

// Older project files may contain app preferences. Never write or compare them as edits.
export function stripProjectUserPreferences<T extends object>(editor: T): T {
	const result = { ...editor };
	for (const key of [
		"exportEncodingMode",
		"exportBackendPreference",
		"exportPipelineModel",
		"exportQuality",
		"advancedExportSettings",
		"customExportResolution",
		"mp4FrameRate",
		"exportFormat",
		"gifFrameRate",
		"gifLoop",
		"gifSizePreset",
		"publishDestination",
		"includeCaptionSidecar",
		"loudnessNormalization",
		"whisperExecutablePath",
		"whisperModelPath",
	]) {
		delete (result as Record<string, unknown>)[key];
	}
	return result;
}
