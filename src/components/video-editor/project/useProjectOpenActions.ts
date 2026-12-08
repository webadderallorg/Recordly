import {
	type Dispatch,
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
} from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import {
	beginAppOperation,
	recordAppDiagnostic,
	setDiagnosticView,
} from "@/lib/feedback/diagnostics";
import { fromFileUrl, resolveVideoUrl } from "../projectPersistence";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useProjectState } from "../state/useProjectState";
import { DEFAULT_WEBCAM_TIME_OFFSET_MS } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { discardOutcome, isTakeTrashed } from "./discardableTake";
import { errorSourceName, isMissingProjectRecording, projectLoadError } from "./projectLoadError";
import type { useProjectSaveActions } from "./useProjectSaveActions";

type Set<T> = Dispatch<SetStateAction<T>>;

type UseProjectOpenActionsInput = {
	project: ReturnType<typeof useProjectState>;
	appearance: ReturnType<typeof useAppearanceState>;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	hasUnsavedChanges: boolean;
	setIsPlaying: Set<boolean>;
	setCurrentTime: Set<number>;
	setDuration: Set<number>;
	applyLoadedProject: (
		candidate: unknown,
		path?: string | null,
		isCurrent?: () => boolean,
	) => Promise<boolean>;
	openUnsavedChangesDialog: (actionLabel: string) => Promise<"save" | "discard" | "cancel">;
	saveProject: ReturnType<typeof useProjectSaveActions>["saveProject"];
	refreshProjectLibrary: (parentOperationId?: string) => Promise<void>;
	resetSourceScopedEditorState: () => void;
	applySessionPresentation: (session: null) => void;
	handleSaveProject: () => Promise<unknown>;
	handleSaveProjectAs: () => Promise<unknown>;
};

export function useProjectOpenActions({
	project,
	appearance,
	videoPlaybackRef,
	hasUnsavedChanges,
	setIsPlaying,
	setCurrentTime,
	setDuration,
	applyLoadedProject,
	saveProject,
	refreshProjectLibrary,
	resetSourceScopedEditorState,
	applySessionPresentation,
	handleSaveProject,
	handleSaveProjectAs,
}: UseProjectOpenActionsInput) {
	const latestOpen = useRef<(path: string) => Promise<unknown>>(async () => undefined);
	const latestRelink = useRef<(path: string) => Promise<unknown>>(async () => undefined);
	const opening = useRef(false);
	const mounted = useRef(true);
	const projectPath = fromFileUrl(project.currentProjectPath || "").replace(/\\/g, "/");
	// A media-server capability/port refresh does not replace the underlying source.
	const sourcePath = fromFileUrl(project.videoSourcePath || project.videoPath || "").replace(
		/\\/g,
		"/",
	);
	const relinkContext = useRef({ projectPath, sourcePath, generation: 0 });
	// Invalidate only committed identity changes; a discarded React render must
	// not suppress an authorized relink for the project that is still displayed.
	useLayoutEffect(() => {
		if (
			relinkContext.current.projectPath !== projectPath ||
			relinkContext.current.sourcePath !== sourcePath
		) {
			relinkContext.current = {
				projectPath,
				sourcePath,
				generation: relinkContext.current.generation + 1,
			};
		}
	}, [projectPath, sourcePath]);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			relinkContext.current.generation++;
		};
	}, []);
	const reportOpenError = useCallback((error: unknown, path?: string) => {
		const { title, description } = projectLoadError(error);
		console.warn("Could not open file:", error);
		toast.error(path ? `${title}: ${errorSourceName(path)}` : title, {
			id: "project-open-error",
			description,
			action: path
				? {
						label: isMissingProjectRecording(error)
							? translate("notifications.locateRecording", "Locate recording")
							: translate("notifications.tryAgain", "Try again"),
						onClick: () =>
							void (
								isMissingProjectRecording(error) ? latestRelink : latestOpen
							).current(path),
					}
				: undefined,
		});
	}, []);
	const confirmReplaceSourceWithUnsavedChanges = useCallback(
		async (_actionLabel: string) => {
			if (!hasUnsavedChanges) return true;
			return saveProject(false, { remountPreviewAfterSave: false });
		},
		[hasUnsavedChanges, saveProject],
	);

	const handleRelinkProjectRecording = useCallback(
		async (projectPath: string) => {
			if (opening.current) return false;
			opening.current = true;
			const generation = relinkContext.current.generation;
			const isCurrent = () =>
				mounted.current && relinkContext.current.generation === generation;
			try {
				if (
					!(await confirmReplaceSourceWithUnsavedChanges("locate recording")) ||
					!isCurrent()
				)
					return false;
				const result = await window.electronAPI.relinkProjectRecording(projectPath);
				if (result.canceled || !isCurrent()) return false;
				if (!result.success)
					throw new Error(
						result.error || result.message || "Failed to reconnect recording",
					);
				if (
					!(await applyLoadedProject(
						result.project,
						result.path ?? projectPath,
						isCurrent,
					))
				) {
					if (!isCurrent()) return false;
					throw new Error("Invalid project file format");
				}
				project.setError(null);
				project.setProjectBrowserOpen(false);
				toast.dismiss("project-open-error");
				if (result.recovered)
					toast.warning(
						translate(
							"editor.projectRecovered",
							"Recovered the previous saved version",
						),
					);
				await refreshProjectLibrary();
				return true;
			} catch (error) {
				if (!isCurrent()) return false;
				toast.error(
					translate(
						"notifications.recordingRelinkFailed",
						"Could not reconnect the recording",
					),
					{
						id: "project-open-error",
						description: error instanceof Error ? error.message : String(error),
						action: {
							label: translate("notifications.locateRecording", "Locate recording"),
							onClick: () => void latestRelink.current(projectPath),
						},
					},
				);
				return false;
			} finally {
				opening.current = false;
			}
		},
		[
			applyLoadedProject,
			confirmReplaceSourceWithUnsavedChanges,
			project,
			refreshProjectLibrary,
		],
	);
	useLayoutEffect(() => {
		latestRelink.current = handleRelinkProjectRecording;
	}, [handleRelinkProjectRecording]);

	const handleOpenProjectFromLibrary = useCallback(
		async (projectPath: string) => {
			if (opening.current) return;
			const operation = beginAppOperation("project.open");
			opening.current = true;
			try {
				if (!(await confirmReplaceSourceWithUnsavedChanges("open another project"))) return;
				operation.step("read-project");
				const result = await window.electronAPI.openProjectFileAtPath(projectPath);
				if (result.canceled) return;
				if (!result.success) {
					operation.finish("failed");
					reportOpenError(
						result.error || result.message || "Failed to load project",
						projectPath,
					);
					return;
				}
				operation.step("apply-project");
				if (!(await applyLoadedProject(result.project, result.path ?? null))) {
					operation.finish("failed");
					reportOpenError("Invalid project file format", projectPath);
					return;
				}
				project.setProjectBrowserOpen(false);
				toast.dismiss("project-open-error");
				if (result.recovered)
					toast.warning(
						translate(
							"editor.projectRecovered",
							"Recovered the previous saved version",
						),
					);
				await refreshProjectLibrary();
				operation.finish("succeeded");
				return true;
			} catch (error) {
				operation.finish("failed");
				reportOpenError(error, projectPath);
			} finally {
				operation.finish("cancelled");
				opening.current = false;
			}
		},
		[
			applyLoadedProject,
			confirmReplaceSourceWithUnsavedChanges,
			project,
			refreshProjectLibrary,
			reportOpenError,
		],
	);
	useLayoutEffect(() => {
		latestOpen.current = handleOpenProjectFromLibrary;
	}, [handleOpenProjectFromLibrary]);

	const handleImportMediaOrProject = useCallback(async () => {
		if (opening.current) return;
		const operation = beginAppOperation("project.import");
		opening.current = true;
		try {
			if (!(await confirmReplaceSourceWithUnsavedChanges("import a file"))) return;
			operation.step("pick-file");
			const result = await window.electronAPI.openVideoFilePicker({ includeProjects: true });
			if (result.canceled) return;
			if (!result.success) {
				operation.finish("failed");
				reportOpenError(
					result.error || result.message || "Failed to import file",
					result.path,
				);
				return;
			}
			if (result.kind === "project" || result.project) {
				operation.step("apply-project");
				if (!(await applyLoadedProject(result.project, result.path ?? null))) {
					operation.finish("failed");
					reportOpenError("Invalid project file format");
					return;
				}
				project.setProjectBrowserOpen(false);
				toast.dismiss("project-open-error");
				if (result.recovered)
					toast.warning(
						translate(
							"editor.projectRecovered",
							"Recovered the previous saved version",
						),
					);
				await refreshProjectLibrary();
				if (!result.recovered)
					toast.success(
						result.path
							? translate(
									"notifications.projectLoadedFrom",
									"Project loaded from {{path}}",
									{ path: result.path },
								)
							: translate("notifications.projectLoaded", "Project loaded"),
					);
				operation.finish("succeeded");
				return;
			}
			if (!result.path) {
				operation.finish("failed");
				toast.error(translate("notifications.noMediaSelected", "No media file selected"));
				return;
			}

			operation.step("apply-media");
			const sourcePath = fromFileUrl(result.path);
			const setPathResult = await window.electronAPI.setCurrentVideoPath(sourcePath, {
				preserveProjectPath: false,
			});
			if (!setPathResult.success) throw new Error("Could not load media");
			const sourceVideoUrl = await resolveVideoUrl(sourcePath);
			try {
				videoPlaybackRef.current?.pause();
			} catch {
				// The preview may already be tearing down.
			}
			setIsPlaying(false);
			setCurrentTime(0);
			setDuration(0);
			project.setVideoSourcePath(sourcePath);
			project.setVideoPath(sourceVideoUrl);
			project.setCurrentProjectPath(null);
			project.setLastSavedSnapshot(null);
			resetSourceScopedEditorState();
			appearance.setWebcam((previous) => ({
				...previous,
				visibleRanges: undefined,
				enabled: false,
				sourcePath: null,
				loop: false,
				timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
			}));
			applySessionPresentation(null);
			project.setError(null);
			toast.dismiss("project-open-error");
			project.setProjectBrowserOpen(false);
			await refreshProjectLibrary();
			toast.success(translate("notifications.mediaImported", "Media imported"));
			operation.finish("succeeded");
		} catch (error) {
			operation.finish("failed");
			reportOpenError(error);
		} finally {
			operation.finish("cancelled");
			opening.current = false;
		}
	}, [
		confirmReplaceSourceWithUnsavedChanges,
		applyLoadedProject,
		project,
		appearance,
		videoPlaybackRef,
		setIsPlaying,
		setCurrentTime,
		setDuration,
		resetSourceScopedEditorState,
		applySessionPresentation,
		refreshProjectLibrary,
		reportOpenError,
	]);

	const handleOpenProjectBrowser = useCallback(async () => {
		if (project.projectBrowserOpen) {
			project.setProjectBrowserOpen(false);
			return;
		}
		setDiagnosticView("home");
		recordAppDiagnostic("Home open requested");
		const operation = beginAppOperation("home.open");
		try {
			operation.step("pause-preview");
			videoPlaybackRef.current?.pause();
			setIsPlaying(false);
			project.setProjectLibraryLoading(true);
			project.setProjectBrowserOpen(true);
			try {
				if (project.videoPath && !project.error) {
					operation.step("autosave-editor");
					const saved = await saveProject(false, {
						parentOperationId: operation.id,
						remountPreviewAfterSave: false,
						refreshLibraryAfterSave: false,
					});
					if (!saved) operation.step("autosave-unsuccessful");
				}
			} finally {
				operation.step("refresh-library");
				await refreshProjectLibrary(operation.id);
			}
			operation.finish("succeeded");
		} catch (error) {
			operation.finish("failed");
			throw error;
		}
	}, [
		project.projectBrowserOpen,
		project.setProjectBrowserOpen,
		project.setProjectLibraryLoading,
		refreshProjectLibrary,
		videoPlaybackRef,
		setIsPlaying,
		saveProject,
		project.videoPath,
		project.error,
	]);

	const handleOpenRecordingHud = useCallback(async () => {
		if (opening.current) return;
		opening.current = true;
		try {
			videoPlaybackRef.current?.pause();
			setIsPlaying(false);
			if (project.videoPath && !project.error) {
				const saved = await saveProject(false, {
					remountPreviewAfterSave: false,
					refreshLibraryAfterSave: false,
				});
				if (!saved) return;
			}
			await window.electronAPI.showRecordingHud();
		} catch {
			toast.error(
				translate("notifications.startRecordingFailed", "Failed to start recording"),
			);
		} finally {
			opening.current = false;
		}
	}, [videoPlaybackRef, setIsPlaying, project.videoPath, project.error, saveProject]);

	useEffect(() => {
		const openRequestedDashboard = () => {
			if (!localStorage.getItem("recordly.open-dashboard")) return;
			localStorage.removeItem("recordly.open-dashboard");
			if (!project.projectBrowserOpen) void handleOpenProjectBrowser();
		};
		openRequestedDashboard();
		window.addEventListener("storage", openRequestedDashboard);
		return () => window.removeEventListener("storage", openRequestedDashboard);
	}, [handleOpenProjectBrowser, project.projectBrowserOpen]);

	useEffect(() => {
		const removeLoad = window.electronAPI.onMenuLoadProject(
			() => void handleOpenProjectBrowser(),
		);
		const removeSave = window.electronAPI.onMenuSaveProject(handleSaveProject);
		const removeSaveAs = window.electronAPI.onMenuSaveProjectAs(handleSaveProjectAs);
		return () => {
			removeLoad?.();
			removeSave?.();
			removeSaveAs?.();
		};
	}, [handleOpenProjectBrowser, handleSaveProject, handleSaveProjectAs]);

	const handleDeleteProjects = useCallback(
		async (
			paths: string[],
			options?: { includeSources?: boolean; protectedSources?: string[] },
		) => {
			const currentPath = project.currentProjectPath;
			const deletingCurrent = Boolean(currentPath && paths.includes(currentPath));
			if (deletingCurrent) {
				videoPlaybackRef.current?.pause();
				setIsPlaying(false);
				// Release the open take so Trash is allowed to remove its source.
				if (options?.includeSources) await window.electronAPI.clearCurrentVideoPath();
			}
			const result = await window.electronAPI.trashProjectFiles(paths, options);
			if (currentPath && result.deleted.includes(currentPath)) {
				// Drop the session completely: a trashed project must not keep a Resume entry
				// or let autosave recreate its file.
				resetSourceScopedEditorState();
				project.setCurrentProjectPath(null);
				project.setLastSavedSnapshot(null);
				project.setVideoSourcePath(null);
				project.setVideoPath(null);
			}
			await refreshProjectLibrary();
			if (result.errors.length)
				toast.error(
					translate(
						"notifications.deleteProjectsFailed",
						"Could not delete some projects",
					),
					{ description: result.errors.join("\n") },
				);
			if (result.sourcesKept?.length)
				toast.info(
					translate("ui.cleanup.sharedSourcesKept", "Source files kept: {{count}}.", {
						count: result.sourcesKept.length,
					}),
				);
			return result.deleted;
		},
		[
			project,
			refreshProjectLibrary,
			resetSourceScopedEditorState,
			setIsPlaying,
			videoPlaybackRef,
		],
	);
	// Moves the just-recorded take, its autosaved project and its companion tracks
	// (webcam included) to the Trash, then reopens the HUD for a retake. If the take
	// itself stays on disk it stays open, so autosave lists it again; if only a companion
	// stays, the editor closes the trashed take and reports what is left.
	const handleDiscardAndRecordAgain = useCallback(async () => {
		const projectFile = project.currentProjectPath;
		const recordingPath = fromFileUrl(project.videoSourcePath || "");
		if (opening.current || !projectFile || !recordingPath) return;
		opening.current = true;
		let released = false;
		try {
			videoPlaybackRef.current?.pause();
			setIsPlaying(false);
			// The main process protects the open recording; release it so it can be trashed.
			await window.electronAPI.clearCurrentVideoPath();
			released = true;
			const result = await window.electronAPI.trashProjectFiles([projectFile], {
				includeSources: true,
			});
			const outcome = discardOutcome(result, projectFile);
			const takeGone =
				outcome === "complete" || isTakeTrashed(result.sourcesDeleted, recordingPath);
			if (outcome !== "failed") {
				project.setCurrentProjectPath(null);
				project.setLastSavedSnapshot(null);
			}
			if (takeGone) {
				// Clear before any await: with a source and no path, autosave would recreate the project.
				project.setVideoSourcePath(null);
				project.setVideoPath(null);
				released = false;
			}
			await refreshProjectLibrary().catch(() => undefined);
			if (outcome === "complete") {
				await window.electronAPI.showRecordingHud();
				return;
			}
			if (takeGone) {
				project.setProjectBrowserOpen(true);
				toast.error(
					translate(
						"notifications.discardLeftFiles",
						"The recording is in the Trash, but some of its files could not be moved there.",
					),
					{ description: [...(result.sourcesKept ?? []), ...result.errors].join("\n") },
				);
				return;
			}
			toast.error(
				outcome === "partial"
					? translate(
							"notifications.discardIncomplete",
							"The recording could not be fully discarded. Try again before starting another take.",
						)
					: translate(
							"notifications.discardRecordingFailed",
							"Could not discard the recording",
						),
				result.errors.length ? { description: result.errors.join("\n") } : undefined,
			);
		} catch {
			toast.error(
				translate(
					"notifications.discardRecordingFailed",
					"Could not discard the recording",
				),
			);
		} finally {
			// The take is still open in the editor, so protect it again.
			if (released)
				await window.electronAPI.setCurrentVideoPath(recordingPath).catch(() => undefined);
			opening.current = false;
		}
	}, [videoPlaybackRef, setIsPlaying, project, refreshProjectLibrary]);
	const handleRenameLibraryProject = useCallback(
		async (path: string, name: string) => {
			const result = await window.electronAPI.renameLibraryProject(path, name);
			if (!result.success || !result.path)
				throw new Error(result.error || "Could not rename project");
			if (project.currentProjectPath === path) project.setCurrentProjectPath(result.path);
			await refreshProjectLibrary();
			return result.path;
		},
		[project, refreshProjectLibrary],
	);

	return {
		handleRelinkProjectRecording,
		handleRenameLibraryProject,
		handleOpenProjectFromLibrary,
		handleImportMediaOrProject,
		handleOpenProjectBrowser,
		handleOpenRecordingHud,
		handleDiscardAndRecordAgain,
		handleDeleteProjects,
	};
}
