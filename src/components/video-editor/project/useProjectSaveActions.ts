import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { beginAppOperation, recordAppDiagnostic } from "@/lib/feedback/diagnostics";
import { moveProjectShareLink } from "../cloud/projectShareLinks";
import { moveProjectFolderReferences } from "../dashboard/useProjectFolders";
import { createProjectData, type EditorProjectData } from "../projectPersistence";
import type { useProjectState } from "../state/useProjectState";
import { cloneStructured, getErrorMessage } from "../videoEditorUtils";
import { startProjectAutosave } from "./projectAutosave";
import { showHistoryWarning } from "./showHistoryWarning";

type SaveProjectOptions = {
	parentOperationId?: string;
	silent?: boolean;
	remountPreviewAfterSave?: boolean;
	refreshLibraryAfterSave?: boolean;
	captureThumbnail?: boolean;
};

type UseProjectSaveActionsInput = {
	project: ReturnType<typeof useProjectState>;
	currentSourcePath: string | null;
	currentProjectSnapshot: EditorProjectData | null;
	currentPersistedEditorState: Parameters<typeof createProjectData>[1];
	projectDisplayName: string;
	hasUnsavedChanges: boolean;
	projectSaveDialogInputRef: RefObject<HTMLInputElement | null>;
	projectNameInputRef: RefObject<HTMLInputElement | null>;
	openProjectSaveDialog: (initialName: string) => Promise<boolean>;
	resolveProjectSaveDialog: (saved: boolean) => void;
	captureProjectThumbnail: () => Promise<string | null>;
	refreshProjectLibrary: () => Promise<void>;
	remountPreview: () => void;
};

export function useProjectSaveActions({
	project,
	currentSourcePath,
	currentProjectSnapshot,
	currentPersistedEditorState,
	projectDisplayName,
	hasUnsavedChanges,
	projectSaveDialogInputRef,
	projectNameInputRef,
	openProjectSaveDialog,
	resolveProjectSaveDialog,
	captureProjectThumbnail,
	refreshProjectLibrary,
	remountPreview,
}: UseProjectSaveActionsInput) {
	const {
		currentProjectPath,
		lastSavedSnapshot,
		projectSaveDialogDraft,
		projectNameDraft,
		setCurrentProjectPath,
		setLastSavedSnapshot,
		setIsSavingProjectDialog,
		setProjectNameDraft,
		setIsEditingProjectName,
		setIsSavingProjectName,
		setProjectBrowserOpen,
	} = project;
	const savingNameRef = useRef(false);
	const activePathRef = useRef(currentProjectPath);
	const activeSourceRef = useRef(currentSourcePath);
	const activeProjectIdRef = useRef(lastSavedSnapshot?.projectId ?? null);
	const sessionVersionRef = useRef(0);
	const saveErrorRef = useRef<string | null>(null);
	const reportSaveError = useCallback(
		(message: string, description?: string, silent?: boolean) => {
			const failure = JSON.stringify([sessionVersionRef.current, message, description]);
			if (silent && saveErrorRef.current === failure) return;
			saveErrorRef.current = failure;
			toast.error(message, { id: "project-save-error", description });
		},
		[],
	);
	const wasLoadingRef = useRef(project.loading);
	useLayoutEffect(() => {
		// Different projects can share a source video. Loading or selecting one
		// invalidates queued saves and completions from the previous editor session.
		const projectId = lastSavedSnapshot?.projectId ?? null;
		if (
			activePathRef.current !== currentProjectPath ||
			activeSourceRef.current !== currentSourcePath ||
			activeProjectIdRef.current !== projectId ||
			(project.loading && !wasLoadingRef.current)
		)
			sessionVersionRef.current++;
		activePathRef.current = currentProjectPath;
		activeSourceRef.current = currentSourcePath;
		activeProjectIdRef.current = projectId;
		wasLoadingRef.current = project.loading;
	}, [currentProjectPath, currentSourcePath, lastSavedSnapshot?.projectId, project.loading]);
	// An agent's first mutation can span several autosave ticks. Hold only
	// this project's writes while the first decision is in flight.
	const autosaveBarriers = useRef(
		new Map<
			string,
			{ projectId: string; retry?: (activePath: string) => Promise<void | false> }
		>(),
	);
	// Save-before-close must also leave the editor open until the decision is
	// recorded. Once publication has failed, allow manual rescue saves.
	const checkpointInFlight = useCallback(() => {
		const id = currentProjectSnapshot?.projectId ?? lastSavedSnapshot?.projectId;
		for (const barrier of autosaveBarriers.current.values()) {
			if (barrier.projectId === id && !barrier.retry) {
				toast.info(
					translate(
						"notifications.checkpointPending",
						"An agent edit is in progress. Save again when it finishes.",
					),
				);
				return true;
			}
		}
		return false;
	}, [currentProjectSnapshot?.projectId, lastSavedSnapshot?.projectId]);
	const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
	const queueSave = useCallback(<T>(task: () => Promise<T>) => {
		const run = saveQueueRef.current.catch(() => undefined).then(task);
		saveQueueRef.current = run.catch(() => undefined);
		return run;
	}, []);

	// Finish pending writes first, then invalidate saves queued during Trash
	// before React can render the cleared project or the surviving take.
	const discardRecording = useCallback(
		(projectPath: string, recordingPath: string) => {
			const version = sessionVersionRef.current;
			return queueSave(async () => {
				if (
					version !== sessionVersionRef.current ||
					activePathRef.current !== projectPath ||
					activeSourceRef.current !== currentSourcePath ||
					checkpointInFlight()
				)
					throw new Error("Project changed during discard");
				const result = await window.electronAPI.trashProjectFiles([projectPath], {
					includeSources: true,
					requiredSource: recordingPath,
				});
				if (version === sessionVersionRef.current && result.deleted.includes(projectPath)) {
					sessionVersionRef.current++;
					activePathRef.current = null;
					activeSourceRef.current = null;
				}
				return result;
			});
		},
		[queueSave, currentSourcePath, checkpointInFlight],
	);

	// Update the destination before releasing queued autosaves. A project switch
	// while the IPC call is pending must not redirect the newly opened project.
	const handleRenameLibraryProject = useCallback(
		(path: string, name: string) =>
			queueSave(async () => {
				const result = await window.electronAPI.renameLibraryProject(path, name);
				if (!result.success || !result.path)
					throw new Error(result.error || "Could not rename project");
				if (activePathRef.current === path) {
					activePathRef.current = result.path;
					setCurrentProjectPath(result.path);
				}
				await refreshProjectLibrary();
				return result.path;
			}),
		[queueSave, refreshProjectLibrary, setCurrentProjectPath],
	);

	const saveProject = useCallback(
		async (forceSaveAs: boolean, options?: SaveProjectOptions) => {
			if (forceSaveAs)
				return openProjectSaveDialog(
					projectDisplayName || translate("editor.project.untitled", "Untitled Project"),
				);
			let sessionVersion = sessionVersionRef.current;
			return queueSave(async () => {
				if (
					sessionVersionRef.current !== sessionVersion ||
					activeSourceRef.current !== currentSourcePath
				)
					return false;
				if (!currentSourcePath) {
					if (!options?.silent)
						toast.error(translate("notifications.noVideo", "No video loaded"));
					return false;
				}

				if (!options?.silent && checkpointInFlight()) return false;
				if (options?.silent) {
					for (const barrier of autosaveBarriers.current.values()) {
						if (barrier.projectId !== currentProjectSnapshot?.projectId) continue;
						if (!barrier.retry) return false;
						try {
							if (
								!activePathRef.current ||
								(await barrier.retry(activePathRef.current)) === false
							)
								continue;
							// Sample fresh state on the next tick after recovery.
							return false;
						} catch (error) {
							// Keep the retry for later, but don't lose subsequent edits when
							// checkpoint storage fails independently of the project volume.
							console.warn("Checkpoint still unavailable during autosave", error);
							if (sessionVersionRef.current !== sessionVersion) return false;
						}
					}
				}
				const captureThumbnail = options?.captureThumbnail ?? true;
				const refreshLibrary = options?.refreshLibraryAfterSave ?? true;
				const remount = options?.remountPreviewAfterSave ?? true;
				const operation = beginAppOperation("project.save", options?.parentOperationId);
				try {
					const projectData =
						currentProjectSnapshot?.videoPath === currentSourcePath
							? currentProjectSnapshot
							: createProjectData(
									currentSourcePath,
									currentPersistedEditorState,
									lastSavedSnapshot?.projectId ?? null,
								);
					const fileNameBase =
						currentSourcePath
							.split(/[\\/]/)
							.pop()
							?.replace(/\.[^.]+$/, "") || `project-${Date.now()}`;
					const targetPath = forceSaveAs
						? undefined
						: (activePathRef.current ?? undefined);

					if (captureThumbnail) operation.step("capture-thumbnail");
					const thumbnail = captureThumbnail
						? ((await captureProjectThumbnail()) ?? undefined)
						: undefined;
					if (sessionVersionRef.current !== sessionVersion) return false;
					operation.step(targetPath ? "write-project" : "create-project");
					const result = !targetPath
						? await window.electronAPI.createProjectFile(projectData, thumbnail)
						: await window.electronAPI.saveProjectFile(
								projectData,
								fileNameBase,
								targetPath,
								thumbnail,
							);
					showHistoryWarning(result);
					if (sessionVersionRef.current !== sessionVersion) {
						operation.finish(result.success ? "succeeded" : "cancelled");
						return Boolean(result.success);
					}
					if (result.canceled) {
						operation.finish("cancelled");
						if (!options?.silent)
							toast.info(
								translate(
									"notifications.projectSaveCanceled",
									"Project save canceled",
								),
							);
						return false;
					}
					if (!result.success) {
						operation.finish("failed");
						reportSaveError(
							translate("notifications.saveProjectFailed", "Failed to save project"),
							result.message,
							options?.silent,
						);
						return false;
					}

					operation.finish("succeeded");
					if (
						sessionVersionRef.current !== sessionVersion ||
						activeSourceRef.current !== currentSourcePath
					)
						return true;
					saveErrorRef.current = null;
					toast.dismiss("project-save-error");
					const savedProjectId = result.projectId ?? projectData.projectId ?? null;
					if (activeProjectIdRef.current !== savedProjectId) {
						activeProjectIdRef.current = savedProjectId;
						sessionVersion = ++sessionVersionRef.current;
					}
					if (result.path) {
						activePathRef.current = result.path;
						setCurrentProjectPath(result.path);
					}
					setLastSavedSnapshot(
						cloneStructured(
							createProjectData(
								projectData.videoPath,
								projectData.editor,
								result.projectId ?? projectData.projectId ?? null,
								projectData.history,
							),
						),
					);
					if (refreshLibrary) await refreshProjectLibrary();

					return true;
				} catch (error) {
					operation.finish("failed");
					recordAppDiagnostic("project save failed", error);
					if (sessionVersionRef.current !== sessionVersion) return false;
					reportSaveError(
						translate(
							"notifications.saveProjectError",
							"Could not save project: {{error}}",
							{ error: getErrorMessage(error) },
						),
						undefined,
						options?.silent,
					);
					return false;
				} finally {
					operation.finish("cancelled");
					if (remount && sessionVersionRef.current === sessionVersion) remountPreview();
				}
			});
		},
		[
			checkpointInFlight,
			queueSave,
			reportSaveError,
			currentSourcePath,
			currentProjectSnapshot,
			currentPersistedEditorState,
			lastSavedSnapshot,
			setCurrentProjectPath,
			setLastSavedSnapshot,
			openProjectSaveDialog,
			projectDisplayName,
			captureProjectThumbnail,
			refreshProjectLibrary,
			remountPreview,
		],
	);

	useEffect(() => {
		window.electronAPI.setHasUnsavedChanges(hasUnsavedChanges);
	}, [hasUnsavedChanges]);
	useEffect(
		() => window.electronAPI.onRequestSaveBeforeClose(() => saveProject(false)),
		[saveProject],
	);
	const autosaveStateRef = useRef({
		loading: project.loading,
		currentSourcePath,
		hasUnsavedChanges,
		saveProject,
	});
	useLayoutEffect(() => {
		autosaveStateRef.current = {
			loading: project.loading,
			currentSourcePath,
			hasUnsavedChanges,
			saveProject,
		};
	}, [project.loading, currentSourcePath, hasUnsavedChanges, saveProject]);
	useEffect(
		() =>
			startProjectAutosave(() => {
				const latest = autosaveStateRef.current;
				if (latest.loading || !latest.currentSourcePath || !latest.hasUnsavedChanges)
					return;
				return latest.saveProject(false, {
					silent: true,
					remountPreviewAfterSave: false,
					refreshLibraryAfterSave: false,
					captureThumbnail: false,
				});
			}),
		[],
	);

	const saveProjectWithName = useCallback(
		async (name: string, mode: "rename" | "copy" = "rename") => {
			const trimmedName = name.trim();
			if (!trimmedName) {
				toast.error(
					translate("notifications.projectNameRequired", "Project name is required"),
				);
				return false;
			}
			if (!currentSourcePath) {
				toast.error(translate("notifications.noVideo", "No video loaded"));
				return false;
			}
			let sessionVersion = sessionVersionRef.current;
			return queueSave(async () => {
				if (
					sessionVersionRef.current !== sessionVersion ||
					activeSourceRef.current !== currentSourcePath
				)
					return false;
				if (checkpointInFlight()) return false;
				try {
					const projectData =
						currentProjectSnapshot?.videoPath === currentSourcePath
							? currentProjectSnapshot
							: createProjectData(
									currentSourcePath,
									currentPersistedEditorState,
									lastSavedSnapshot?.projectId ?? null,
								);
					const previousPath = activePathRef.current;
					const thumbnail = await captureProjectThumbnail();
					if (sessionVersionRef.current !== sessionVersion) return false;
					const result = await window.electronAPI.saveProjectFileNamed(
						projectData,
						trimmedName,
						thumbnail,
						mode,
					);
					showHistoryWarning(result);
					if (sessionVersionRef.current !== sessionVersion)
						return Boolean(result.success);
					if (result.canceled) {
						toast.info(
							translate("notifications.projectSaveCanceled", "Project save canceled"),
						);
						return false;
					}
					if (!result.success) {
						toast.error(
							translate("notifications.saveProjectFailed", "Failed to save project"),
							{ description: result.message },
						);
						return false;
					}
					if (
						sessionVersionRef.current !== sessionVersion ||
						activeSourceRef.current !== currentSourcePath
					)
						return true;
					saveErrorRef.current = null;
					toast.dismiss("project-save-error");
					const savedProjectId = result.projectId ?? projectData.projectId ?? null;
					if (activeProjectIdRef.current !== savedProjectId) {
						activeProjectIdRef.current = savedProjectId;
						sessionVersion = ++sessionVersionRef.current;
					}
					if (
						mode === "rename" &&
						previousPath &&
						result.path &&
						previousPath !== result.path
					) {
						try {
							moveProjectFolderReferences(previousPath, result.path);
							moveProjectShareLink(previousPath, result.path);
						} catch {
							toast.error(
								translate(
									"notifications.renamedPreferencesFailed",
									"Project renamed, but library preferences could not be updated",
								),
							);
						}
					}
					if (result.path) {
						activePathRef.current = result.path;
						setCurrentProjectPath(result.path);
					}
					setLastSavedSnapshot(
						cloneStructured(
							createProjectData(
								projectData.videoPath,
								projectData.editor,
								result.projectId ?? projectData.projectId ?? null,
								projectData.history,
							),
						),
					);
					await refreshProjectLibrary();

					return true;
				} finally {
					if (sessionVersionRef.current === sessionVersion) remountPreview();
				}
			});
		},
		[
			checkpointInFlight,
			queueSave,
			currentSourcePath,
			currentProjectSnapshot,
			currentPersistedEditorState,
			lastSavedSnapshot,
			setCurrentProjectPath,
			setLastSavedSnapshot,
			captureProjectThumbnail,
			refreshProjectLibrary,
			remountPreview,
		],
	);

	const handleProjectSaveDialogSubmit = useCallback(
		async (event?: React.FormEvent<HTMLFormElement>) => {
			event?.preventDefault();
			const name = projectSaveDialogDraft.trim();
			if (!name) {
				toast.error(
					translate("notifications.projectNameRequired", "Project name is required"),
				);
				projectSaveDialogInputRef.current?.focus();
				return;
			}
			setIsSavingProjectDialog(true);
			let saved = false;
			try {
				saved = await saveProjectWithName(name, "copy");
			} catch (error) {
				toast.error(
					translate(
						"notifications.saveProjectError",
						"Could not save project: {{error}}",
						{ error: getErrorMessage(error) },
					),
				);
			} finally {
				setIsSavingProjectDialog(false);
			}
			if (saved) resolveProjectSaveDialog(true);
			else {
				projectSaveDialogInputRef.current?.focus();
				projectSaveDialogInputRef.current?.select();
			}
		},
		[
			projectSaveDialogDraft,
			setIsSavingProjectDialog,
			projectSaveDialogInputRef,
			resolveProjectSaveDialog,
			saveProjectWithName,
		],
	);

	const closeProjectNameEditor = useCallback(() => {
		setProjectNameDraft(projectDisplayName);
		setIsEditingProjectName(false);
	}, [setProjectNameDraft, setIsEditingProjectName, projectDisplayName]);
	const handleProjectNameSubmit = useCallback(
		async (event?: React.FormEvent<HTMLFormElement>) => {
			event?.preventDefault();
			const name = projectNameDraft.trim();
			if (savingNameRef.current) return;
			if (!name || name === projectDisplayName) return closeProjectNameEditor();
			savingNameRef.current = true;
			setIsSavingProjectName(true);
			let saved = false;
			try {
				saved = await saveProjectWithName(name, "rename");
			} catch (error) {
				toast.error(
					translate(
						"notifications.saveProjectError",
						"Could not save project: {{error}}",
						{ error: getErrorMessage(error) },
					),
				);
			} finally {
				setIsSavingProjectName(false);
				savingNameRef.current = false;
			}
			if (saved) setIsEditingProjectName(false);
			else {
				projectNameInputRef.current?.focus();
				projectNameInputRef.current?.select();
			}
		},
		[
			projectNameDraft,
			projectDisplayName,
			setIsSavingProjectName,
			setIsEditingProjectName,
			projectNameInputRef,
			closeProjectNameEditor,
			saveProjectWithName,
		],
	);
	const handleSaveProject = useCallback(() => saveProject(false), [saveProject]);
	const handleSaveProjectAs = useCallback(async () => {
		if (await saveProject(true)) setProjectBrowserOpen(false);
	}, [saveProject, setProjectBrowserOpen]);

	return {
		discardRecording,
		autosaveBarriers,
		handleRenameLibraryProject,
		saveProject,
		handleSaveProject,
		handleSaveProjectAs,
		handleProjectSaveDialogSubmit,
		closeProjectNameEditor,
		handleProjectNameSubmit,
	};
}
