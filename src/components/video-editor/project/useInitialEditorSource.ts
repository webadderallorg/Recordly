/* biome-ignore-all lint/correctness/useExhaustiveDependencies: editor state setters are stable and initial source loading intentionally runs once per launch configuration. */
import { applyFreshDeviceDefaults, matchingRecordingSession } from "./recordingCapture";
import { type MutableRefObject, useEffect, useLayoutEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { translate as t } from "@/i18n/runtime";
import { beginAppOperation, setDiagnosticView } from "@/lib/feedback/diagnostics";
import { getPaddingPreference, loadEditorPreferences } from "../editorPreferences";
import { fromFileUrl, resolveVideoUrl } from "../projectPersistence";
import { isWindowsWindowRecording } from "../projectPersistenceUtils";
import type { getDevOpenRecordingConfig, getSmokeExportConfig } from "../smokeExportConfig";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useProjectState } from "../state/useProjectState";
import type { useTimelineState } from "../state/useTimelineState";
import { type CaptureSourceKind, DEFAULT_WEBCAM_TIME_OFFSET_MS } from "../types";
import { shouldLoopWebcamSource } from "../videoPlayback/webcamSync";

type SessionPresentation = {
	hideOverlayCursorByDefault?: boolean;
	captureSourceKind?: CaptureSourceKind;
	nativeCaptureUnavailable?: boolean;
};

export type PreparedProject = { project: unknown; path?: string; recovered?: boolean };

type Input = {
	preparedProject?: PreparedProject;
	importedMediaPath?: string;
	project: ReturnType<typeof useProjectState>;
	appearance: ReturnType<typeof useAppearanceState>;
	timeline: ReturnType<typeof useTimelineState>;
	smokeConfig: ReturnType<typeof getSmokeExportConfig>;
	devConfig: ReturnType<typeof getDevOpenRecordingConfig>;
	videoSourcePath: string | null;
	applyLoadedProject: (candidate: unknown, path?: string | null) => Promise<boolean>;
	resetSourceScopedEditorState: () => void;
	applySessionPresentation: (session: SessionPresentation | null | undefined) => void;
	restoringPreferencesRef: MutableRefObject<boolean>;
};

export function useInitialEditorSource({
	preparedProject,
	importedMediaPath,
	project,
	appearance,
	timeline,
	smokeConfig,
	devConfig,
	videoSourcePath,
	applyLoadedProject,
	resetSourceScopedEditorState,
	applySessionPresentation,
	restoringPreferencesRef,
}: Input) {
	const initialLoadStartedRef = useRef(false);
	const activeSourceRef = useRef(videoSourcePath);
	const pendingDeviceUpdates = useRef<Map<string, RendererRecordingSessionData> | null>(null);
	useLayoutEffect(() => {
		activeSourceRef.current = videoSourcePath;
	}, [videoSourcePath]);

	useEffect(() => {
		// This effect owns launch-time hydration. Several of the callbacks it uses
		// intentionally close over live editor state, so their identities may change
		// after hydration updates that state. Never interpret that as a request to
		// reload the source and reset the editor again.
		if (initialLoadStartedRef.current) return;
		initialLoadStartedRef.current = true;

		async function loadInitialData() {
			const operation = beginAppOperation("editor.open");
			try {
				operation.step("recording-handoff");
				const recording = await window.electronAPI.waitForRecordingEditor?.();
				if (recording?.error) throw new Error(recording.error);
				if (smokeConfig.enabled && smokeConfig.projectPath) {
					operation.step("smoke-project");
					const result = await window.electronAPI.openProjectFileAtPath(
						smokeConfig.projectPath,
					);
					if (!result.success || !result.project) {
						operation.finish("failed");
						project.setError(
							`Smoke export failed to load project ${smokeConfig.projectPath}: ${result.error || result.message || "unknown error"}`,
						);
						return;
					}
					if (
						!(await applyLoadedProject(
							result.project,
							result.path ?? smokeConfig.projectPath,
						))
					) {
						operation.finish("failed");
						project.setError(
							`Smoke export could not apply project ${smokeConfig.projectPath}`,
						);
						return;
					}
					project.setError(null);
					if (result.recovered)
						toast.warning(
							t("editor.projectRecovered", "Recovered the previous saved version"),
						);
					operation.finish("succeeded");
					return;
				}

				if (!smokeConfig.enabled && devConfig.inputPath) {
					operation.step("development-media");
					const sourcePath = fromFileUrl(devConfig.inputPath);
					const webcamPath = devConfig.webcamInputPath
						? fromFileUrl(devConfig.webcamInputPath)
						: null;
					if (webcamPath) {
						await window.electronAPI.setCurrentRecordingSession?.({
							videoPath: sourcePath,
							webcamPath,
							timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
						});
					} else {
						await window.electronAPI.setCurrentVideoPath(sourcePath);
					}
					const sourceUrl = await resolveVideoUrl(sourcePath);
					project.setVideoSourcePath(sourcePath);
					project.setCaptureMetadata(undefined);
					project.setVideoPath(sourceUrl);
					project.setCurrentProjectPath(null);
					project.setLastSavedSnapshot(null);
					resetSourceScopedEditorState();
					appearance.setWebcam((previous) => ({
						...previous,
						hideAfterMs: undefined,
						visibleRanges: undefined,
						enabled: Boolean(webcamPath),
						sourcePath: webcamPath,
						loop: Boolean(webcamPath),
						timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
					}));
					project.setError(null);
					operation.finish("succeeded");
					return;
				}

				if (smokeConfig.enabled) {
					operation.step("smoke-media");
					if (!smokeConfig.inputPath) {
						operation.finish("failed");
						project.setError("Smoke export input path is missing.");
						return;
					}
					const sourcePath = fromFileUrl(smokeConfig.inputPath);
					const webcamPath = smokeConfig.webcamInputPath
						? fromFileUrl(smokeConfig.webcamInputPath)
						: null;
					if (webcamPath) {
						await window.electronAPI.setCurrentRecordingSession?.({
							videoPath: sourcePath,
							webcamPath,
							timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
						});
					} else {
						await window.electronAPI.setCurrentVideoPath(sourcePath);
					}
					const sourceUrl = await resolveVideoUrl(sourcePath);
					project.setVideoSourcePath(sourcePath);
					project.setCaptureMetadata(undefined);
					project.setVideoPath(sourceUrl);
					project.setCurrentProjectPath(null);
					project.setLastSavedSnapshot(null);
					resetSourceScopedEditorState();
					appearance.setWebcam((previous) => ({
						...previous,
						hideAfterMs: undefined,
						visibleRanges: undefined,
						enabled: Boolean(webcamPath),
						sourcePath: webcamPath,
						loop: Boolean(webcamPath),
						timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
						shadow: smokeConfig.webcamShadow ?? previous.shadow,
						size: smokeConfig.webcamSize ?? previous.size,
						width: smokeConfig.webcamSize ?? previous.width ?? previous.size,
						height: smokeConfig.webcamSize ?? previous.height ?? previous.size,
					}));
					project.setError(null);
					operation.finish("succeeded");
					return;
				}

				operation.step("restore-project");
				const currentProject = preparedProject
					? {
							success: true,
							...preparedProject,
							missingRecordingPath: undefined,
							error: undefined,
							message: undefined,
						}
					: await window.electronAPI.loadCurrentProjectFile();
				if (
					currentProject.success &&
					currentProject.project &&
					(await applyLoadedProject(currentProject.project, currentProject.path ?? null))
				) {
					if (currentProject.recovered)
						toast.warning(
							t("editor.projectRecovered", "Recovered the previous saved version"),
						);
					operation.finish("succeeded");
					return;
				}

				if (
					!currentProject.success &&
					currentProject.path &&
					currentProject.missingRecordingPath
				) {
					operation.step("missing-recording");
					operation.finish("failed");
					project.setCurrentProjectPath(currentProject.path);
					project.setError(
						currentProject.error ||
							currentProject.message ||
							"Project video file not found",
					);
					return;
				}
				operation.step("restore-recording-session");
				// Webcam finalization can publish a newer session before either IPC read resolves.
				if (!importedMediaPath) pendingDeviceUpdates.current = new Map();
				const sessionResult = importedMediaPath
					? null
					: await window.electronAPI.getCurrentRecordingSession?.();
				if (sessionResult?.success && sessionResult.session?.videoPath) {
					const sourcePath = fromFileUrl(sessionResult.session.videoPath);
					const sourceUrl = await resolveVideoUrl(sourcePath);
					const device =
						sessionResult.session.captureMetadata?.sourceKind === "ios-device";
					const latest = device
						? pendingDeviceUpdates.current?.get(sourcePath)
						: undefined;
					const session = latest ?? sessionResult.session;
					// Receive further updates immediately, even before React commits the new path.
					if (device) activeSourceRef.current = sourcePath;
					project.setVideoSourcePath(sourcePath);
					project.setCaptureMetadata(undefined);
					project.setVideoPath(sourceUrl);
					project.setCurrentProjectPath(null);
					project.setLastSavedSnapshot(null);
					resetSourceScopedEditorState();
					applySessionPresentation(session);
					const preferences = loadEditorPreferences();
					const captureSourceKind = session.captureSourceKind ?? null;
					appearance.setPadding(getPaddingPreference(preferences, captureSourceKind));
					if (isWindowsWindowRecording(captureSourceKind)) {
						restoringPreferencesRef.current = true;
						appearance.setBorderRadius(preferences.windowBorderRadius);
					}
					applyFreshDeviceDefaults(session.captureMetadata, {
						project,
						appearance,
						timeline,
						restoringPreferencesRef,
					});
					appearance.setWebcam((previous) => ({
						...previous,
						hideAfterMs: undefined,
						visibleRanges: undefined,
						enabled: Boolean(session.webcamPath),
						sourcePath: session.webcamPath ?? null,
						loop: shouldLoopWebcamSource(
							sourcePath,
							session.webcamPath ?? null,
							session.timeOffsetMs,
						),
						timeOffsetMs: session.timeOffsetMs ?? DEFAULT_WEBCAM_TIME_OFFSET_MS,
					}));
					operation.finish("succeeded");
					return;
				}

				operation.step("restore-media");
				const currentVideo = importedMediaPath
					? { success: true, path: importedMediaPath }
					: await window.electronAPI.getCurrentVideoPath();
				if (!currentVideo.success || !currentVideo.path) {
					// An empty session is the normal dashboard launch, not a load failure.
					operation.step("open-home");
					setDiagnosticView("home");
					const home = beginAppOperation("home.open", operation.id);
					home.step("empty-session");
					project.setProjectBrowserOpen(true);
					home.finish("succeeded");
					operation.finish("succeeded");
					return;
				}
				const sourcePath = fromFileUrl(currentVideo.path);
				const importedSession = importedMediaPath
					? await matchingRecordingSession(sourcePath)
					: null;
				project.setVideoSourcePath(sourcePath);
				project.setCaptureMetadata(undefined);
				project.setVideoPath(await resolveVideoUrl(sourcePath));
				project.setCurrentProjectPath(null);
				project.setLastSavedSnapshot(null);
				resetSourceScopedEditorState();
				applyFreshDeviceDefaults(importedSession?.captureMetadata, {
					project,
					appearance,
					timeline,
					restoringPreferencesRef,
				});
				applySessionPresentation(importedSession?.captureMetadata ? importedSession : null);
				appearance.setWebcam((previous) => ({
					...previous,
					hideAfterMs: undefined,
					visibleRanges: undefined,
					enabled: false,
					sourcePath: null,
					loop: false,
					timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
				}));
				operation.finish("succeeded");
			} catch (error) {
				operation.finish("failed");
				project.setError(`Error loading video: ${String(error)}`);
			} finally {
				pendingDeviceUpdates.current = null;
				project.setLoading(false);
			}
		}
		void loadInitialData();
	}, [
		applyLoadedProject,
		applySessionPresentation,
		devConfig,
		importedMediaPath,
		preparedProject,
		resetSourceScopedEditorState,
		smokeConfig,
	]);

	useEffect(() => {
		if (!window.electronAPI.onRecordingSessionChanged) return;
		return window.electronAPI.onRecordingSessionChanged((session) => {
			const sessionSourcePath = session?.videoPath ? fromFileUrl(session.videoPath) : null;
			const webcamPath = session?.webcamPath ? fromFileUrl(session.webcamPath) : null;
			if (!session || !sessionSourcePath) return;
			if (session.captureMetadata?.sourceKind === "ios-device") {
				pendingDeviceUpdates.current?.set(sessionSourcePath, session);
			}
			if (sessionSourcePath !== activeSourceRef.current) return;
			appearance.setWebcam((previous) => {
				// Recording finalization republishes the same webcam when audio sidecars finish.
				const sameWebcam = webcamPath !== null && webcamPath === previous.sourcePath;
				return {
					...previous,
					hideAfterMs: sameWebcam ? previous.hideAfterMs : undefined,
					visibleRanges: sameWebcam ? previous.visibleRanges : undefined,
					enabled: sameWebcam ? previous.enabled : Boolean(webcamPath),
					sourcePath: webcamPath,
					loop:
						sameWebcam && previous.loop !== undefined
							? previous.loop
							: shouldLoopWebcamSource(
									sessionSourcePath,
									webcamPath,
									session.timeOffsetMs,
								),
					timeOffsetMs: webcamPath
						? (session.timeOffsetMs ?? previous.timeOffsetMs)
						: DEFAULT_WEBCAM_TIME_OFFSET_MS,
				};
			});
			timeline.setSourceAudioFallbackRefreshKey((key) => key + 1);
		});
	}, [appearance.setWebcam, timeline.setSourceAudioFallbackRefreshKey]);

	useEffect(() => {
		let cancelled = false;
		if (!appearance.webcam.sourcePath) {
			appearance.setResolvedWebcamVideoUrl(null);
			return;
		}
		void resolveVideoUrl(appearance.webcam.sourcePath).then((url) => {
			if (!cancelled) appearance.setResolvedWebcamVideoUrl(url);
		});
		return () => {
			cancelled = true;
		};
	}, [appearance.webcam.sourcePath, appearance.setResolvedWebcamVideoUrl]);
}
