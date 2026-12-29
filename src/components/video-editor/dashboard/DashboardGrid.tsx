import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { LocalizedError } from "@/components/feedback/LocalizedError";
import { Button } from "@/components/ui/button";
import { Cloud, ImageSquare } from "@/components/ui/icons";
import { VirtualGrid } from "@/components/ui/virtual-grid";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { CLOUD_SHARE_ENDPOINT } from "../cloud/endpoint";
import { getProjectShareLookup, subscribeProjectShareChanges } from "../cloud/projectShareLinks";
import { SharedRecordings } from "../cloud/SharedRecordings";
import { errorSourceName, projectLoadError } from "../project/projectLoadError";
import { useScrollFade } from "../settings/useScrollFade";
import { DashboardSettings } from "./DashboardSettings";
import { LibrarySkeleton } from "./LibrarySkeleton";
import { libraryGridClassName } from "./libraryView";
import { ProjectCard } from "./ProjectCard";
import { RawPreview } from "./RawRecordings";
import { RecentSharedVideos } from "./RecentSharedVideos";
import { RecordNewButton } from "./RecordNewButton";
import type { DashboardProps } from "./types";

import type { DashboardModel } from "./useDashboardModel";

const libraryItemKey = (entry: DashboardModel["visible"][number] | null) =>
	entry?.path ?? "record-new";
const estimateCardHeight = (width: number) => width * 0.75 + 62;
function useProjectShares(enabled: boolean, accountId?: string) {
	const [snapshot, setSnapshot] = useState<{
		accountId?: string;
		lookup: ReturnType<typeof getProjectShareLookup>;
	}>();
	// Home keeps rendering while a project opens. A synchronous settings call
	// at that point can stall the renderer behind media work in Electron.
	useLayoutEffect(() => {
		if (!enabled) return;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let delay = 1000;
		const refresh = () => {
			clearTimeout(retry);
			const lookup = getProjectShareLookup(accountId);
			setSnapshot({ accountId, lookup });
			if (lookup) {
				delay = 1000;
				return;
			}
			retry = setTimeout(refresh, delay);
			delay = Math.min(delay * 2, 30000);
		};
		refresh();
		const unsubscribe = subscribeProjectShareChanges(refresh);
		return () => {
			clearTimeout(retry);
			unsubscribe();
		};
	}, [enabled, accountId]);
	return enabled && snapshot?.accountId === accountId ? snapshot?.lookup : undefined;
}

export function DashboardGrid({
	open,
	onImportFile,
	initialLibraryLoading,
	loading,
	libraryError,
	onRetryLibraryLoad,
	isRaw,
	rawPreview,
	setRawPreview,
	rawLoading,
	rawError,
	refreshRaw,
	error,
	errorSource,
	errorRecordingSource,
	onLocateRecording,
	locatingRecording,
	section,
	settingsCategory,
	settingsRequest,
	setSection,
	accountLabel,
	accountId,
	authToken,
	onSignIn,
	onShareProject,
	visible,
	busy,
	selecting,
	toggleSelected,
	onRenameProject,
	folders,
	save,
	assignFolder,
	selected,
	openEntry,
	openingProject,
	hasActiveFilters,
	hasContentFilters,
	activeFolder,
	clearFilters,
	run,
	deleteEntries,
}: Pick<
	DashboardProps & DashboardModel,
	| "open"
	| "loading"
	| "initialLibraryLoading"
	| "libraryError"
	| "onRetryLibraryLoad"
	| "onImportFile"
	| "isRaw"
	| "rawPreview"
	| "setRawPreview"
	| "rawLoading"
	| "rawError"
	| "refreshRaw"
	| "error"
	| "errorSource"
	| "errorRecordingSource"
	| "onLocateRecording"
	| "locatingRecording"
	| "section"
	| "setSection"
	| "settingsCategory"
	| "settingsRequest"
	| "accountLabel"
	| "accountId"
	| "authToken"
	| "onSignIn"
	| "onShareProject"
	| "visible"
	| "busy"
	| "selecting"
	| "toggleSelected"
	| "onRenameProject"
	| "folders"
	| "save"
	| "assignFolder"
	| "selected"
	| "openEntry"
	| "openingProject"
	| "hasActiveFilters"
	| "hasContentFilters"
	| "activeFolder"
	| "clearFilters"
	| "deleteEntries"
	| "run"
>) {
	const { t: uiText } = useUiLocale();
	const scrollRef = useRef<HTMLElement>(null);
	const scrollFade = useScrollFade(scrollRef, section);
	// Keep the bottom fade while letting previews stay clear up to the library toolbar.
	const startFadeOverride = section === "shared" ? "" : "[--scroll-shadow-start-fade:0px]!";
	const showLibrarySkeleton = isRaw ? rawLoading && !visible.length : initialLibraryLoading;
	const showRecordTile = section === "projects" && !hasContentFilters && !selecting;
	const libraryItems = useMemo(
		() => (showRecordTile ? [null, ...visible] : visible),
		[showRecordTile, visible],
	);
	const showEmptyState =
		section !== "settings" &&
		section !== "shared" &&
		!showLibrarySkeleton &&
		!visible.length &&
		!(isRaw ? rawError : error || libraryError);
	const getShare = useProjectShares(
		open &&
			!isRaw &&
			section !== "settings" &&
			section !== "shared" &&
			!showLibrarySkeleton &&
			visible.length > 0,
		accountId,
	);
	return (
		<>
			<main
				ref={scrollRef}
				data-library-grid={section !== "settings" && section !== "shared" ? "" : undefined}
				data-scroll-shadow-mode={section === "settings" ? undefined : scrollFade}
				className={
					section === "settings"
						? "dashboard-settings-page flex min-h-0 flex-1 flex-col overflow-hidden px-7 lg:px-10"
						: `custom-scrollbar scroll-shadow scroll-shadow--vertical scroll-shadow--fade [--scroll-shadow-size:24px] min-h-0 flex-1 overflow-y-auto px-7 pb-10 lg:px-10 ${startFadeOverride}`
				}
			>
				{error && (
					<div className="mb-4 rounded-xl border border-danger/20 bg-danger/5 p-4 text-sm">
						<p role="alert" className="text-danger">
							{projectLoadError(error).title}
							{errorSource ? `: ${errorSourceName(errorSource)}` : ""}
						</p>
						<p className="mt-2 text-muted-foreground">
							{projectLoadError(error).description}
						</p>
						{errorRecordingSource && errorRecordingSource !== errorSource && (
							<p className="mt-2 select-text break-words text-muted-foreground">
								{uiText("ui.recordingSource", "Recording: {{name}}", {
									name: errorSourceName(errorRecordingSource),
								})}
							</p>
						)}
						<div className="mt-3 flex flex-wrap items-center gap-2">
							{onLocateRecording && (
								<Button
									variant="secondary"
									size="sm"
									onClick={onLocateRecording}
									disabled={locatingRecording}
								>
									{uiText("notifications.locateRecording", "Locate recording")}
								</Button>
							)}
							<ErrorReportButton error={error} context="project-load" />
						</div>
						<details className="mt-2 text-muted-foreground">
							<summary className="cursor-pointer">{uiText("ui.showDetails")}</summary>
							<p className="mt-2 break-words">{error}</p>
						</details>
					</div>
				)}
				{isRaw && rawError && section !== "settings" && section !== "shared" && (
					<div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-danger/20 bg-danger/5 p-4">
						<p role="alert" className="text-sm text-danger">
							<LocalizedError error={rawError} />{" "}
							<ErrorReportButton error={rawError} context="raw-library" />
						</p>
						<Button
							variant="secondary"
							disabled={rawLoading}
							onClick={() => void refreshRaw()}
						>
							{rawLoading ? uiText("ui.retrying") : uiText("ui.retryLoadingRawFiles")}
						</Button>
					</div>
				)}
				{!isRaw && libraryError && section !== "settings" && section !== "shared" && (
					<div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-danger/20 bg-danger/5 p-4">
						<div role="alert" className="min-w-0 text-sm text-danger">
							<LocalizedError
								error={libraryError}
								summary={uiText("ui.couldNotLoadProjects")}
							/>
							<ErrorReportButton error={libraryError} context="project-library" />
						</div>
						{onRetryLibraryLoad && (
							<Button
								variant="secondary"
								disabled={loading}
								onClick={() => void onRetryLibraryLoad()}
							>
								{loading
									? uiText("ui.retrying")
									: uiText("ui.retryLoadingProjects")}
							</Button>
						)}
					</div>
				)}
				{section === "settings" ? (
					<DashboardSettings
						key={settingsRequest}
						initialCategory={settingsCategory}
						onImportFile={onImportFile}
					/>
				) : section === "shared" ? (
					authToken && CLOUD_SHARE_ENDPOINT ? (
						<div>
							<SharedRecordings
								key={authToken}
								token={authToken}
								endpoint={CLOUD_SHARE_ENDPOINT}
								accountLabel={accountLabel}
								standalone
							/>
						</div>
					) : (
						<div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
							<Cloud weight="fill" className="size-8 opacity-40" />
							<p>
								{authToken
									? uiText("ui.cloudSharingIsNotAvailableInThisBuild")
									: uiText("ui.signInToManageSharedVideos")}
							</p>
							{!authToken && (
								<Button variant="secondary" onClick={onSignIn}>
									{uiText("ui.signIn")}
								</Button>
							)}
						</div>
					)
				) : showLibrarySkeleton ? (
					<LibrarySkeleton home />
				) : libraryItems.length ? (
					<VirtualGrid
						items={libraryItems}
						getKey={libraryItemKey}
						estimateItemHeight={estimateCardHeight}
						scrollRef={scrollRef}
						label={isRaw ? uiText("ui.rawFiles") : uiText("ui.yourProjects")}
						gridClassName={libraryGridClassName}
						renderItem={(entry, itemProps) =>
							entry ? (
								<ProjectCard
									key={entry.path}
									itemProps={itemProps}
									opening={openingProject === entry.path}
									quietDetails
									share={getShare ? getShare(entry.path) : null}
									onDelete={() => void deleteEntries([entry.path])}
									refreshProjects={onRetryLibraryLoad}
									{...{
										accountLabel,
										entry,
										busy,
										selecting,
										selected,
										toggleSelected,
										openEntry,
										run,
										onShareProject,
										onRenameProject,
										folders,
										save,
										assignFolder,
									}}
								/>
							) : (
								<li
									key={libraryItemKey(null)}
									{...itemProps}
									data-record-new-tile
									className="min-w-0 pb-[30px]"
								>
									<RecordNewButton tile busy={busy} run={run} />
								</li>
							)
						}
					/>
				) : null}
				{showEmptyState && (
					<div className="flex min-h-64 flex-col items-center justify-center gap-3 py-8 text-center text-sm text-muted-foreground">
						<ImageSquare
							aria-hidden="true"
							weight="fill"
							className="size-8 opacity-30"
						/>
						<h2 className="text-base font-medium text-foreground">
							{hasContentFilters
								? isRaw
									? uiText("ui.noMatchingRawFiles")
									: uiText("ui.noMatchingProjects")
								: activeFolder
									? uiText("ui.thisFolderIsEmpty")
									: isRaw
										? uiText("ui.noRawRecordingsYet")
										: uiText("ui.noProjectsYet")}
						</h2>
						<p className="max-w-md">
							{hasContentFilters
								? uiText("ui.tryADifferentSearchOrClearFiltersTo")
								: activeFolder
									? uiText("ui.addFilesToFolder", undefined, {
											name: activeFolder.name,
										})
									: isRaw
										? uiText("ui.startARecordingToKeepTheOriginalScreen")
										: uiText("ui.recordYourFirstVideoOrImportAnExisting")}
						</p>
						{hasContentFilters ? (
							<Button variant="secondary" onClick={clearFilters}>
								{uiText("ui.clearFilters")}
							</Button>
						) : activeFolder ? (
							<Button variant="secondary" onClick={clearFilters}>
								{isRaw
									? uiText("ui.viewAllRawFiles")
									: uiText("ui.viewAllProjects")}
							</Button>
						) : (
							<div className="mt-2 flex flex-wrap justify-center gap-2">
								{isRaw ? (
									<RecordNewButton busy={busy} run={run} />
								) : (
									<Button
										variant="secondary"
										disabled={busy}
										onClick={() => void run(onImportFile)}
									>
										{uiText("ui.importVideo")}
									</Button>
								)}
							</div>
						)}
					</div>
				)}
				{/* Cloud results can arrive after local projects are already interactive. */}
				{section === "projects" &&
					!hasActiveFilters &&
					authToken &&
					CLOUD_SHARE_ENDPOINT && (
						<RecentSharedVideos
							key={authToken}
							token={authToken}
							endpoint={CLOUD_SHARE_ENDPOINT}
							accountId={accountId}
							onViewAll={() => setSection("shared")}
						/>
					)}
				<RawPreview entry={rawPreview} onClose={() => setRawPreview(null)} />
			</main>
		</>
	);
}
