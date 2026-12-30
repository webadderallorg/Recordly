import type { CaptureMetadata } from "@/shared/iosCapture";
import { useLayoutEffect, useMemo, useState } from "react";
import { setDiagnosticView } from "@/lib/feedback/diagnostics";
import type { ProjectLibraryEntry } from "../ProjectBrowserDialog";
import type { EditorProjectData } from "../projectPersistence";

export function resolveCurrentProjectCards(
	entries: ProjectLibraryEntry[],
	activeProjectPath: string | null,
) {
	return entries.map((entry) => {
		const isCurrent = entry.path === activeProjectPath;
		return entry.isCurrent === isCurrent ? entry : { ...entry, isCurrent };
	});
}

export function useProjectState() {
	const [captureMetadata, setCaptureMetadata] = useState<CaptureMetadata | undefined>();
	const [videoPath, setVideoPath] = useState<string | null>(null);
	const [videoSourcePath, setVideoSourcePath] = useState<string | null>(null);
	const [currentProjectPath, setCurrentProjectPath] = useState<string | null>(null);
	const [openedSavedProject, setOpenedSavedProject] = useState(false);
	const [projectLibraryLoading, setProjectLibraryLoading] = useState(true);
	const [projectLibraryError, setProjectLibraryError] = useState<string | null>(null);
	const [listedProjects, setProjectLibraryEntries] = useState<ProjectLibraryEntry[]>([]);
	const [projectBrowserOpen, setProjectBrowserOpen] = useState(false);
	const [isEditingProjectName, setIsEditingProjectName] = useState(false);
	const [projectNameDraft, setProjectNameDraft] = useState("");
	const [isSavingProjectName, setIsSavingProjectName] = useState(false);
	const [projectSaveDialogOpen, setProjectSaveDialogOpen] = useState(false);
	const [projectSaveDialogDraft, setProjectSaveDialogDraft] = useState("");
	const [isSavingProjectDialog, setIsSavingProjectDialog] = useState(false);
	const [unsavedChangesDialogOpen, setUnsavedChangesDialogOpen] = useState(false);
	const [unsavedChangesDialogActionLabel, setUnsavedChangesDialogActionLabel] =
		useState("continue");
	const [lastSavedSnapshot, setLastSavedSnapshot] = useState<EditorProjectData | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	// A list request may have started before the last project switch. Never let a
	// stale isCurrent flag route a click to a different project.
	const activeProjectPath = videoPath && !error ? currentProjectPath : null;
	const projectLibraryEntries = useMemo(
		() =>
			loading
				? listedProjects
				: resolveCurrentProjectCards(listedProjects, activeProjectPath),
		[listedProjects, activeProjectPath, loading],
	);

	useLayoutEffect(() => {
		setDiagnosticView(projectBrowserOpen ? "home" : "editor");
	}, [projectBrowserOpen]);

	return {
		captureMetadata,
		setCaptureMetadata,
		videoPath,
		setVideoPath,
		videoSourcePath,
		setVideoSourcePath,
		currentProjectPath,
		setCurrentProjectPath,
		openedSavedProject,
		setOpenedSavedProject,
		projectLibraryLoading,
		setProjectLibraryLoading,
		projectLibraryError,
		setProjectLibraryError,
		projectLibraryEntries,
		setProjectLibraryEntries,
		projectBrowserOpen,
		setProjectBrowserOpen,
		isEditingProjectName,
		setIsEditingProjectName,
		projectNameDraft,
		setProjectNameDraft,
		isSavingProjectName,
		setIsSavingProjectName,
		projectSaveDialogOpen,
		setProjectSaveDialogOpen,
		projectSaveDialogDraft,
		setProjectSaveDialogDraft,
		isSavingProjectDialog,
		setIsSavingProjectDialog,
		unsavedChangesDialogOpen,
		setUnsavedChangesDialogOpen,
		unsavedChangesDialogActionLabel,
		setUnsavedChangesDialogActionLabel,
		lastSavedSnapshot,
		setLastSavedSnapshot,
		loading,
		setLoading,
		error,
		setError,
	};
}
