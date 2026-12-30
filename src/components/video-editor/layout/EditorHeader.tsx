import { Separator } from "@heroui/react";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useFocusRing } from "react-aria";
import { UpgradeButton } from "@/components/billing/UpgradeButton";
import { FeedbackDialog } from "@/components/feedback/FeedbackDialog";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { House, Trash, ArrowCounterClockwise as Undo2 } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import type { useI18n } from "@/contexts/I18nContext";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { formatBinding, REDO_SHORTCUT, UNDO_SHORTCUT } from "@/lib/shortcuts";
import type { useExportDimensions } from "../export/useExportDimensions";
import type { useExportSession } from "../export/useExportSession";
import type { useExportSettings } from "../export/useExportSettings";
import type { useExportStatusViewModel } from "../export/useExportStatusViewModel";
import { isDiscardableTake } from "../project/discardableTake";
import { fromFileUrl } from "../projectMediaPaths";
import type { useProjectState } from "../state/useProjectState";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { AppFrameHeader } from "./AppFrameHeader";
import { AppUpdateButton } from "./AppUpdateButton";
import { EditorExportMenu } from "./EditorExportMenu";
import { InstallMcp } from "./InstallMcp";

type Props = {
	projectRevision?: string;
	t: ReturnType<typeof useI18n>["t"];
	headerLeftControlsPaddingClass: string;
	project: ReturnType<typeof useProjectState>;
	projectBrowserTriggerRef: RefObject<HTMLButtonElement | null>;
	projectNameInputRef: RefObject<HTMLInputElement | null>;
	projectDisplayName: string;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	hasUnsavedChanges: boolean;
	canUndo: boolean;
	canRedo: boolean;
	handleOpenProjectBrowser: () => void;
	handleOpenRecordingHud: () => Promise<void>;
	handleDiscardAndRecordAgain: (recordingPath: string) => Promise<void>;
	handleUndo: () => void;
	handleRedo: () => void;
	handleProjectNameSubmit: (event?: FormEvent<HTMLFormElement>) => void;
	closeProjectNameEditor: () => void;
	exportSettings: ReturnType<typeof useExportSettings>;
	exportSession: ReturnType<typeof useExportSession>;
	exportDimensions: ReturnType<typeof useExportDimensions>;
	exportStatus: ReturnType<typeof useExportStatusViewModel>;
	hasCaptionsForSidecar: boolean;
	nvidiaCudaExportAvailable: boolean;
	experimentalNvidiaCudaExport: boolean;
	setExperimentalNvidiaCudaExport: (enabled: boolean) => void;
	handleOpenExportDropdown: () => void;
	handleExportDropdownClose: () => void;
	handleCancelExport: () => void;
	handleRetrySaveExport: () => void;
	handleStartExportFromDropdown: () => void;
	revealExportedFile: () => void;
	prepareExportForShare: () => Promise<string | undefined>;
	onRequestShareSignIn: () => void;
	onRequestFeedbackSignIn: () => void;
	shareRequestNonce: number;
	authToken?: string;
	accountId?: string;
};

export function EditorHeader(props: Props) {
	const { t: uiText } = useUiLocale();
	const { isMac } = useShortcuts();
	const {
		t,
		headerLeftControlsPaddingClass,
		project,
		projectBrowserTriggerRef,
		projectNameInputRef,
		projectDisplayName,
		canUndo,
		canRedo,
		handleOpenProjectBrowser,
		handleOpenRecordingHud,
		handleDiscardAndRecordAgain,
		handleUndo,
		handleRedo,
		handleProjectNameSubmit,
		closeProjectNameEditor,
		exportSettings,
		exportSession,
		exportDimensions,
		exportStatus,
		hasCaptionsForSidecar,
		nvidiaCudaExportAvailable,
		experimentalNvidiaCudaExport,
		setExperimentalNvidiaCudaExport,
		handleOpenExportDropdown,
		handleExportDropdownClose,
		handleCancelExport,
		handleRetrySaveExport,
		handleStartExportFromDropdown,
		revealExportedFile,
	} = props;
	const {
		isEditingProjectName,
		setIsEditingProjectName,
		projectNameDraft,
		setProjectNameDraft,
		isSavingProjectName,
	} = project;
	const { isFocusVisible, focusProps } = useFocusRing({ isTextInput: true });
	const projectTitleId = useId();
	const renameButtonRef = useRef<HTMLButtonElement>(null);
	const restoreRenameFocus = useRef(false);
	useLayoutEffect(() => {
		if (!isEditingProjectName && restoreRenameFocus.current) {
			restoreRenameFocus.current = false;
			renameButtonRef.current?.focus();
		}
	}, [isEditingProjectName]);
	const recordingUnavailable =
		exportSession.isExporting ||
		exportSession.isOptimizingGif ||
		exportSession.hasPendingExportSave;
	const [discardDialogOpen, setDiscardDialogOpen] = useState(false);
	// A fresh take is autosaved into a project within moments, so require that project.
	// Projects opened from the library are never offered for discard.
	const candidate =
		!recordingUnavailable &&
		!project.projectBrowserOpen &&
		Boolean(project.currentProjectPath) &&
		!project.openedSavedProject &&
		isDiscardableTake(project.videoSourcePath)
			? project.videoSourcePath
			: null;
	const [libraryTake, setLibraryTake] = useState<{ source: string; path: string } | null>(null);
	useEffect(() => {
		let current = true;
		setLibraryTake(null);
		if (!candidate) return;
		void window.electronAPI
			.resolveRecordingTake?.(fromFileUrl(candidate))
			.then((path) => {
				if (current && path) setLibraryTake({ source: candidate, path });
			})
			.catch(() => {
				// Leave discard unavailable if library membership cannot be verified.
			});
		return () => {
			current = false;
		};
	}, [candidate]);
	const canDiscardTake = Boolean(candidate && candidate === libraryTake?.source);

	return (
		<AppFrameHeader className="editor-header">
			<div
				className={`editor-header-start sliding-highlight-group flex min-w-0 items-center gap-1 ${headerLeftControlsPaddingClass}`}
			>
				<SlidingHighlight items=".editor-header-icon-button, .editor-header-agent-button" />
				<span className="contents" title={uiText("ui.home")}>
					<Button
						ref={projectBrowserTriggerRef}
						type="button"
						variant="ghost"
						size="sm"
						onClick={handleOpenProjectBrowser}
						className="editor-header-icon-button h-9 shrink-0 gap-2 px-3"
						aria-label={uiText("ui.home")}
					>
						<House weight="fill" className="h-4 w-4" />
						<span className="editor-header-button-label">{uiText("ui.home")}</span>
					</Button>
				</span>
				{canDiscardTake && (
					<span
						className="contents"
						title={t("capture.discardRecording", "Discard recording")}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setDiscardDialogOpen(true)}
							className="editor-header-icon-button h-9 shrink-0 gap-2 px-3"
							aria-label={t("capture.discardRecording", "Discard recording")}
						>
							<Trash weight="fill" className="h-4 w-4" />
						</Button>
					</span>
				)}
				<span
					aria-hidden="true"
					className="mx-2 shrink-0 text-xl font-light text-muted-foreground/60"
				>
					/
				</span>

				<div
					className="editor-header-title flex min-w-0 items-center"
					title={isEditingProjectName ? undefined : projectDisplayName}
				>
					{isEditingProjectName ? (
						<form
							onSubmit={(event) => void handleProjectNameSubmit(event)}
							className="flex w-full min-w-0 items-center gap-1.5 px-2"
						>
							<input
								{...focusProps}
								ref={projectNameInputRef}
								type="text"
								value={projectNameDraft}
								onChange={(event) => setProjectNameDraft(event.target.value)}
								onBlur={(event) => {
									focusProps.onBlur?.(event);
									if (
										!isSavingProjectName &&
										projectNameDraft.trim() !== projectDisplayName
									)
										void handleProjectNameSubmit();
									else if (!isSavingProjectName) closeProjectNameEditor();
								}}
								onKeyDown={(event) => {
									if (event.key === "Escape") {
										event.preventDefault();
										restoreRenameFocus.current = true;
										closeProjectNameEditor();
									}
								}}
								disabled={isSavingProjectName}
								className="inline-project-name h-9 min-w-0 max-w-full text-[15px] font-semibold tracking-tight text-foreground disabled:cursor-wait"
								data-focus-visible={isFocusVisible || undefined}
								aria-label={t("editor.project.renameInput", "Project name")}
							/>
						</form>
					) : (
						<Button
							ref={renameButtonRef}
							variant="ghost"
							type="button"
							onClick={() => setIsEditingProjectName(true)}
							className="inline-flex h-9 min-w-0 max-w-full cursor-text items-center gap-1.5 rounded-lg bg-transparent! px-2"
							aria-label={t("editor.project.renameTitle", "Rename project")}
							aria-describedby={projectTitleId}
						>
							<span
								id={projectTitleId}
								className="truncate text-[15px] font-semibold tracking-tight text-foreground"
							>
								{projectDisplayName}
							</span>
						</Button>
					)}
				</div>
				<InstallMcp />
			</div>

			<div className="editor-header-end sliding-highlight-group flex min-w-0 items-center justify-self-end gap-3">
				<SlidingHighlight items=".button--ghost" />
				<UpgradeButton
					label={uiText("billing.upgradeButtonLabel", "Upgrade")}
					size="sm"
					className="h-9 gap-1.5"
				/>
				<div className="flex items-center gap-1">
					<Button
						type="button"
						variant="ghost"
						onClick={handleUndo}
						disabled={!canUndo}
						className="inline-flex h-9 w-9 min-w-9 items-center justify-center p-0 disabled:cursor-not-allowed"
						title={`${t("common.actions.undo", "Undo")} (${formatBinding(UNDO_SHORTCUT, isMac)})`}
						aria-label={t("common.actions.undo", "Undo")}
					>
						<Undo2 className="h-4 w-4" />
					</Button>
					<Button
						type="button"
						variant="ghost"
						onClick={handleRedo}
						disabled={!canRedo}
						className="inline-flex h-9 w-9 min-w-9 items-center justify-center p-0 disabled:cursor-not-allowed"
						title={`${t("common.actions.redo", "Redo")} (${formatBinding(REDO_SHORTCUT, isMac)})`}
						aria-label={t("common.actions.redo", "Redo")}
					>
						<Undo2 mirrored className="h-4 w-4" />
					</Button>
				</div>
				<Separator orientation="vertical" className="h-5 shrink-0 self-center" />
				<FeedbackDialog
					showLabel={false}
					className="h-9 w-9 min-w-9"
					onSignIn={props.onRequestFeedbackSignIn}
				/>
				<EditorExportMenu
					t={t}
					videoPlaybackRef={props.videoPlaybackRef}
					exportSettings={exportSettings}
					exportSession={exportSession}
					exportDimensions={exportDimensions}
					exportStatus={exportStatus}
					hasCaptionsForSidecar={hasCaptionsForSidecar}
					nvidiaCudaExportAvailable={nvidiaCudaExportAvailable}
					experimentalNvidiaCudaExport={experimentalNvidiaCudaExport}
					setExperimentalNvidiaCudaExport={setExperimentalNvidiaCudaExport}
					handleOpenExportDropdown={handleOpenExportDropdown}
					handleExportDropdownClose={handleExportDropdownClose}
					handleCancelExport={handleCancelExport}
					handleRetrySaveExport={handleRetrySaveExport}
					handleStartExportFromDropdown={handleStartExportFromDropdown}
					revealExportedFile={revealExportedFile}
					onRecordNew={
						project.projectBrowserOpen || recordingUnavailable
							? undefined
							: () => void handleOpenRecordingHud()
					}
					projectPath={project.currentProjectPath}
					projectSourcePath={project.videoSourcePath}
					openedSavedProject={project.openedSavedProject}
					projectRevision={props.projectRevision}
					projectTitle={projectDisplayName}
					prepareExportForShare={props.prepareExportForShare}
					onRequestShareSignIn={props.onRequestShareSignIn}
					shareRequestNonce={props.shareRequestNonce}
					exportShortcutEnabled={!project.projectBrowserOpen}
					authToken={props.authToken}
					accountId={props.accountId}
				/>
				<AppUpdateButton />
			</div>
			<Dialog open={canDiscardTake && discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{t("capture.discardRecording", "Discard recording")}
						</DialogTitle>
						<DialogDescription>
							{uiText(
								"ui.discardRecordingDescription",
								"This moves the recording and its project to the Trash so you can record it again.",
							)}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setDiscardDialogOpen(false)}
						>
							{uiText("ui.cancel", "Cancel")}
						</Button>
						<Button
							type="button"
							onClick={() => {
								setDiscardDialogOpen(false);
								if (libraryTake && libraryTake.source === candidate)
									void handleDiscardAndRecordAgain(libraryTake.path);
							}}
						>
							{t("capture.discardRecording", "Discard recording")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</AppFrameHeader>
	);
}
