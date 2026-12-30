/* biome-ignore-all lint/correctness/useExhaustiveDependencies: setters returned by the editor's domain-state hooks are stable React dispatchers. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BillingProvider } from "@/components/billing/BillingProvider";
import { useI18n } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { getAspectRatioValue } from "@/utils/aspectRatioUtils";
import { loadEditorPreferences } from "./editorPreferences";
import { useEditorExportController } from "./export/useEditorExportController";
import { useExportDimensions } from "./export/useExportDimensions";
import { useExportSession } from "./export/useExportSession";
import { useExportSettings } from "./export/useExportSettings";
import { useEditorAgent } from "./hooks/useEditorAgent";
import { useTimelineEditingController } from "./hooks/useTimelineEditingController";
import { EditorShell } from "./layout/EditorShell";
import { useEditorSettingsPanelProps } from "./layout/useEditorSettingsPanelProps";
import { useRecordingLibrary } from "./library/useRecordingLibrary";
import { useVideoEditorPresets } from "./presets/useVideoEditorPresets";
import { useEditorProjectController } from "./project/useEditorProjectController";
import type { PreparedProject } from "./project/useInitialEditorSource";
import { useProjectLibraryController } from "./project/useProjectLibraryController";
import { getDevOpenRecordingConfig, getSmokeExportConfig } from "./smokeExportConfig";
import { useAppearanceState } from "./state/useAppearanceState";
import { useEditorUiState } from "./state/useEditorUiState";
import { useProjectState } from "./state/useProjectState";
import { useTimelineState } from "./state/useTimelineState";
import { useNvidiaCudaExportOptIn } from "./useNvidiaCudaExportOptIn";
import { getEffectiveNativeAspectRatio } from "./videoPlayback/playbackTypes";
import { getSourceVideoDimensions } from "./videoPlayback/sourceVideoDimensions";

type Startup = {
	preparedProject?: PreparedProject;
	shareAfterOpen?: string;
	importedMediaPath?: string;
	onProjectReady?: (error: string | null) => void;
};
export default function VideoEditor(startup: Startup) {
	return (
		<BillingProvider>
			<VideoEditorContent {...startup} />
		</BillingProvider>
	);
}

function VideoEditorContent({
	preparedProject,
	shareAfterOpen,
	importedMediaPath,
	onProjectReady,
}: Startup) {
	const { t } = useI18n();
	const smokeExportConfig = useMemo(
		() => getSmokeExportConfig(typeof window === "undefined" ? "" : window.location.search),
		[],
	);
	const devOpenRecordingConfig = useMemo(
		() =>
			getDevOpenRecordingConfig(typeof window === "undefined" ? "" : window.location.search),
		[],
	);
	const initialEditorPreferences = useMemo(() => loadEditorPreferences(), []);
	const timeline = useTimelineState();
	const project = useProjectState();
	const { videoPath, setVideoPath, videoSourcePath, setVideoSourcePath, loading, error } =
		project;
	const appearance = useAppearanceState(initialEditorPreferences);
	const { showCursor, setShowCursor, cropRegion, setCropRegion } = appearance;
	const ui = useEditorUiState(initialEditorPreferences, cropRegion, setCropRegion);
	const {
		isPlaying,
		setIsPlaying,
		currentTime,
		setCurrentTime,
		duration,
		setDuration,
		sessionShowCursorOverride,
		setSessionShowCursorOverride,
		sessionNativeCaptureUnavailable,
		sessionCaptureSourceKind,
		setNativeCaptureUnavailableModalOpen,
		whisperExecutablePath,
		setWhisperExecutablePath,
		whisperModelPath,
		setWhisperModelPath,
		downloadedWhisperModelPath,
		setDownloadedWhisperModelPath,
		whisperModelDownloadStatus,
		setWhisperModelDownloadStatus,
		whisperModelDownloadProgress,
		setWhisperModelDownloadProgress,
		isGeneratingCaptions,
		setIsGeneratingCaptions,
		previewVolume,
		aspectRatio,
		setAspectRatio,
		activeEffectSection,
		setActiveEffectSection,
		setPreviewVersion,
		isPreviewReady,
		setIsPreviewReady,
		videoPlaybackRef,
		projectNameInputRef,
		projectSaveDialogInputRef,
		nextZoomIdRef,
		nextClipIdRef,
		clipInitializedRef,
		autoFullTrackClipIdRef,
		autoFullTrackClipEndMsRef,
		nextAudioIdRef,
		nextAnnotationIdRef,
		nextAnnotationZIndexRef,
		timelineRef,
		applySessionPresentation,
	} = ui;
	const effectiveShowCursor = sessionShowCursorOverride ?? showCursor;
	const [trafficLightsVisible, setTrafficLightsVisible] = useState(false);
	useEffect(() => {
		let active = true;
		let receivedEvent = false;
		const unsubscribe = window.electronAPI.onWindowChromeChanged?.((chrome) => {
			receivedEvent = true;
			if (active) setTrafficLightsVisible(chrome.trafficLightsVisible);
		});
		void window.electronAPI
			.getWindowChrome?.()
			.then((chrome) => {
				if (active && !receivedEvent) setTrafficLightsVisible(chrome.trafficLightsVisible);
			})
			.catch(() => {
				/* Window controls are absent in renderer-only previews. */
			});
		return () => {
			active = false;
			unsubscribe?.();
		};
	}, []);
	const headerLeftControlsPaddingClass = trafficLightsVisible ? "pl-[76px]" : "";
	const { cursorTelemetrySourcePath, autoCaptions, autoCaptionSettings } = timeline;
	const exportSettings = useExportSettings(
		initialEditorPreferences,
		autoCaptions,
		timeline.clipRegions,
	);
	const {
		includeCaptionSidecar,
		mp4FrameRate,
		gifSizePreset,
		captionSidecarCues,
		setExportPipelineModel,
	} = exportSettings;
	const exportSession = useExportSession();
	const { exporterRef, exportRunIdRef, pendingExportSaveRef } = exportSession;
	const enableModernExportPipeline = useCallback(() => {
		setExportPipelineModel("modern");
	}, []);
	const {
		nvidiaCudaExportAvailable,
		experimentalNvidiaCudaExport,
		setExperimentalNvidiaCudaExport,
	} = useNvidiaCudaExportOptIn({
		onEnabled: enableModernExportPipeline,
	});
	const hasCaptionsForSidecar = autoCaptionSettings.enabled && autoCaptions.length > 0;
	const captionSidecarPayload =
		hasCaptionsForSidecar && captionSidecarCues.length > 0 && includeCaptionSidecar
			? {
					format: "both" as const,
					cues: captionSidecarCues,
				}
			: undefined;
	const { shortcuts, isMac } = useShortcuts();

	const presets = useVideoEditorPresets({
		t,
		appearance,
		timeline,
		aspectRatio,
		setAspectRatio,
		captureSourceKind: sessionCaptureSourceKind,
	});
	const { refreshProjectLibrary, captureProjectThumbnail } = useProjectLibraryController({
		project,
		appearance,
		timeline,
		videoPlaybackRef,
		currentTime,
		effectiveShowCursor,
	});
	const handleShowCursorChange = useCallback((nextShowCursor: boolean) => {
		setSessionShowCursorOverride(null);
		setShowCursor(nextShowCursor);
	}, []);

	const remountPreview = useCallback(() => {
		setIsPreviewReady(false);
		setPreviewVersion((version) => version + 1);
	}, []);

	useEffect(() => {
		return () => {
			exportRunIdRef.current += 1;
			exporterRef.current?.cancel();
			exporterRef.current = null;
			const pending = pendingExportSaveRef.current;
			pendingExportSaveRef.current = null;
			if (pending?.tempFilePath && typeof window !== "undefined") {
				void window.electronAPI.discardExportedTemp?.(pending.tempFilePath);
			}
		};
	}, []);

	const initialLibraryRequested = useRef(false);
	useEffect(() => {
		if (initialLibraryRequested.current) return;
		initialLibraryRequested.current = true;
		// When launched from the HUD, useProjectOpenActions already refreshes
		// the library as it consumes the Home request.
		if (!localStorage.getItem("recordly.open-dashboard")) void refreshProjectLibrary();
	}, [refreshProjectLibrary]);

	const exportDimensions = useExportDimensions({
		customExportResolution: exportSettings.customExportResolution,
		onCustomExportResolutionChange: exportSettings.setCustomExportResolution,
		videoPlaybackRef,
		isPreviewReady,
		aspectRatio,
		cropRegion,
		mp4FrameRate,
		gifSizePreset,
	});

	const projectController = useEditorProjectController({
		t,
		preparedProject,
		importedMediaPath,
		project,
		appearance,
		timeline,
		initialPreferences: initialEditorPreferences,
		captureSourceKind: sessionCaptureSourceKind,
		smokeConfig: smokeExportConfig,
		devConfig: devOpenRecordingConfig,
		aspectRatio,
		setAspectRatio,
		videoPath,
		setVideoPath,
		videoSourcePath,
		setVideoSourcePath,
		currentTime,
		setCurrentTime,
		setIsPlaying,
		setDuration,
		whisperExecutablePath,
		setWhisperExecutablePath,
		whisperModelPath,
		setWhisperModelPath,
		downloadedWhisperModelPath,
		setDownloadedWhisperModelPath,
		whisperModelDownloadStatus,
		setWhisperModelDownloadStatus,
		setWhisperModelDownloadProgress,
		isGeneratingCaptions,
		setIsGeneratingCaptions,
		videoPlaybackRef,
		projectNameInputRef,
		projectSaveDialogInputRef,
		nextZoomIdRef,
		nextClipIdRef,
		nextAudioIdRef,
		nextAnnotationIdRef,
		nextAnnotationZIndexRef,
		clipInitializedRef,
		autoFullTrackClipIdRef,
		autoFullTrackClipEndMsRef,
		applySessionPresentation,
		refreshProjectLibrary,
		captureProjectThumbnail,
		remountPreview,
	});
	const {
		snapshot: { currentSourcePath },
		history: { handleUndo, handleRedo },
		lifecycle: { handleUploadWebcam, handleClearWebcam },
		autoCaption: autoCaptionController,
	} = projectController;

	const editing = useTimelineEditingController({
		suppressCursorTelemetry: project.captureMetadata?.sourceKind === "ios-device",
		t,
		shortcuts,
		isMac,
		timeline,
		appearance,
		videoPath,
		videoSourcePath,
		currentSourcePath,
		duration,
		currentTime,
		isPlaying,
		previewVolume,
		setActiveEffectSection,
		videoPlaybackRef,
		timelineRef,
		nextZoomIdRef,
		nextClipIdRef,
		nextAudioIdRef,
		nextAnnotationIdRef,
		nextAnnotationZIndexRef,
		clipInitializedRef,
		autoFullTrackClipIdRef,
		autoFullTrackClipEndMsRef,
		handleUndo,
		handleRedo,
	});
	const {
		cursor: { effectiveCursorTelemetry },
		projection,
		audio,
		captionCommands,
		zoomCommands,
		clipCommands,
		audioCommands,
		annotationCommands,
	} = editing;
	const { effectiveSpeedRegions, effectiveZoomRegions } = projection;

	const exportController = useEditorExportController({
		t,
		projectName: projectController.snapshot.projectDisplayName,
		aspectRatio,
		exportIdentity: {
			projectId: project.lastSavedSnapshot?.projectId,
			projectPath: project.currentProjectPath ?? undefined,
			sourcePath: project.videoSourcePath ?? undefined,
		},
		videoPath,
		videoSourcePath,
		videoPlaybackRef,
		duration,
		error,
		loading,
		isPreviewReady,
		appearance,
		timeline,
		settings: exportSettings,
		session: exportSession,
		dimensions: exportDimensions,
		audio,
		smokeConfig: smokeExportConfig,
		effectiveSpeedRegions,
		effectiveZoomRegions,
		effectiveCursorTelemetry,
		effectiveShowCursor,
		cursorTelemetrySourcePath,
		hasCaptionsForSidecar,
		captionSidecarPayload,
		experimentalNvidiaCudaExport,
		nvidiaCudaExportAvailable,
	});
	const library = useRecordingLibrary(project, timeline, ui, appearance);
	useEditorAgent({
		addVideo: library.addToTimeline,
		importing: Boolean(library.importing),
		controller: projectController,
		presets,
		playing: isPlaying,
		open: (path) => projectController.openActions.handleOpenProjectFromLibrary(path, "agent"),
		showPanel: (panel) => {
			if (panel === "export") exportController.dialogActions.handleOpenExportDropdown();
			else if (panel === "close_export") exportSession.setShowExportDropdown(false);
			else {
				timeline.setSelectedClipId(null);
				timeline.setSelectedZoomId(null);
				timeline.setSelectedAnnotationId(null);
				setActiveEffectSection(panel);
			}
		},
		path: project.currentProjectPath,
		snapshot: projectController.snapshot.currentPersistedEditorState,
		ready: isPreviewReady && !loading && !error,
		busy: exportSession.isExporting || exportSession.hasPendingExportSave,
		timeline,
		editing,
		motion: appearance,
		agentExport: exportController.agentExport,
		agentPreview: exportController.agentPreview,
		nextLayer: nextAnnotationZIndexRef,
	});
	const previewAspectRatioValue = getAspectRatioValue(
		aspectRatio,
		getEffectiveNativeAspectRatio(
			getSourceVideoDimensions(videoPlaybackRef.current),
			cropRegion,
		),
	);
	const settingsPanelProps = useEditorSettingsPanelProps({
		activeEffectSection,
		appearance,
		timeline,
		zoomCommands,
		clipCommands,
		audioCommands,
		captionCommands,
		annotationCommands,
		autoCaptionController,
		effectiveShowCursor,
		handleShowCursorChange,
		currentTime,
		isPlaying,
		aspectRatio,
		setAspectRatio,
		whisperExecutablePath,
		whisperModelPath,
		whisperModelDownloadStatus,
		whisperModelDownloadProgress,
		isGeneratingCaptions,
		sessionNativeCaptureUnavailable,
		sessionCaptureSourceKind,
		setNativeCaptureUnavailableModalOpen,
		handleUploadWebcam,
		handleClearWebcam,
	});
	return (
		<EditorShell
			launchingSavedProject={Boolean(preparedProject)}
			onProjectReady={onProjectReady}
			shareAfterOpen={shareAfterOpen}
			library={library}
			t={t}
			project={project}
			appearance={appearance}
			timeline={timeline}
			ui={ui}
			presets={presets}
			projectController={projectController}
			editing={editing}
			exportController={exportController}
			exportSettings={exportSettings}
			exportSession={exportSession}
			exportDimensions={exportDimensions}
			settingsPanelProps={settingsPanelProps}
			headerLeftControlsPaddingClass={headerLeftControlsPaddingClass}
			hasCaptionsForSidecar={hasCaptionsForSidecar}
			nvidiaCudaExportAvailable={nvidiaCudaExportAvailable}
			experimentalNvidiaCudaExport={experimentalNvidiaCudaExport}
			setExperimentalNvidiaCudaExport={setExperimentalNvidiaCudaExport}
			effectiveShowCursor={effectiveShowCursor}
			previewAspectRatioValue={previewAspectRatioValue}
		/>
	);
}
