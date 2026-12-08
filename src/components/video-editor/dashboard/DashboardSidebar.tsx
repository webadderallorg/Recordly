import { useState } from "react";
import { FeedbackDialog } from "@/components/feedback/FeedbackDialog";
import { Button } from "@/components/ui/button";
import { ChatWarning, Cloud, GearSix, House, Plus } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { LOCAL_MODE } from "@/lib/localMode";
import { FolderRow } from "./FolderRow";
import { RecordNewButton } from "./RecordNewButton";
import { SidebarCards } from "./SidebarCards";

import type { DashboardProps } from "./types";

import type { DashboardModel } from "./useDashboardModel";
import { FOLDER_COLORS } from "./useProjectFolders";

export function DashboardSidebar({
	busy,
	run,
	folders,
	save,
	addToFolder,
	section,
	setSection,
	openSettings,
	metadata,
	update,
	navClass,
	onSignIn,
}: Pick<
	DashboardProps & DashboardModel,
	| "busy"
	| "run"
	| "folders"
	| "save"
	| "addToFolder"
	| "section"
	| "setSection"
	| "openSettings"
	| "metadata"
	| "update"
	| "navClass"
	| "onSignIn"
	| "authToken"
>) {
	const { t: uiText } = useUiLocale();
	const [feedbackOpen, setFeedbackOpen] = useState(false);
	return (
		<>
			<aside
				aria-label={uiText("ui.libraryNavigation")}
				className="flex min-h-0 w-48 shrink-0 flex-col bg-transparent px-4 pb-5 pt-3 lg:w-56"
			>
				<RecordNewButton busy={busy} run={run} className="mb-5 w-full" />
				<nav className="sliding-highlight-group sliding-highlight-neutral flex flex-col gap-1">
					<SlidingHighlight selection previewSelection />
					<Button
						variant="ghost"
						className={navClass(section === "projects")}
						aria-current={section === "projects" ? "page" : undefined}
						onClick={() => setSection("projects")}
					>
						<House weight="fill" className="size-[18px]" />
						{uiText("ui.home")}
					</Button>
					{!LOCAL_MODE && (
						<Button
							variant="ghost"
							className={navClass(section === "shared")}
							aria-current={section === "shared" ? "page" : undefined}
							onClick={() => setSection("shared")}
						>
							<Cloud
								weight={section === "shared" ? "fill" : "regular"}
								className="size-[18px]"
							/>
							{uiText("ui.sharedLinks")}
						</Button>
					)}
				</nav>
				<div className="sliding-highlight-group mb-2 mt-9 flex items-center justify-between pl-3">
					<SlidingHighlight />
					<h2 className="text-[13px] font-semibold tracking-tight text-foreground/80">
						{uiText("ui.folders")}
					</h2>
					<Button
						variant="ghost"
						size="icon"
						className="size-7 min-w-7"
						aria-label={uiText("ui.newFolder")}
						onClick={() =>
							save((current) => {
								let name = uiText("ui.untitledFolder"),
									index = 1;
								while (current.some((folder) => folder.name === name))
									name = uiText("ui.untitledFolderNumber", undefined, {
										number: index++,
									});
								return [
									...current,
									{
										id: crypto.randomUUID(),
										name,
										color: FOLDER_COLORS[0],
										paths: [],
									},
								];
							})
						}
					>
						<Plus className="size-3.5" />
					</Button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto">
					<div className="sliding-highlight-group sliding-highlight-neutral flex flex-col gap-1 [--sliding-selection-opacity:70%]">
						<SlidingHighlight items=":scope > .folder-row" selection previewSelection />
						{folders.map((folder) => (
							<FolderRow
								key={folder.id}
								folder={folder}
								active={section === folder.id}
								onDropProject={(path) => addToFolder(path, folder.id)}
								onSelect={() => setSection(folder.id)}
								onChange={(next) =>
									save((current) =>
										current.map((item) =>
											item.id === next.id
												? {
														...item,
														name:
															next.name !== folder.name
																? next.name
																: item.name,
														color:
															next.color !== folder.color
																? next.color
																: item.color,
													}
												: item,
										),
									)
								}
								onRemove={() => {
									save((current) =>
										current.filter((item) => item.id !== folder.id),
									);
									if (section === folder.id) setSection("projects");
								}}
								colors={metadata.colors}
								onColors={(colors) => update({ ...metadata, colors })}
							/>
						))}
					</div>
				</div>
				<div className="sliding-highlight-group flex min-h-0 flex-col gap-1 pt-6">
					<SlidingHighlight />
					{!LOCAL_MODE && (
						<div className="min-h-0 overflow-y-auto">
							<SidebarCards onSignIn={onSignIn} />
						</div>
					)}
					{!LOCAL_MODE && (
						<Button
							variant="ghost"
							className={navClass(false)}
							onClick={() => setFeedbackOpen(true)}
						>
							<ChatWarning weight="fill" className="size-[18px]" aria-hidden="true" />
							{uiText("common.feedback.trigger", "Feedback")}
						</Button>
					)}
					<Button
						variant="ghost"
						className={navClass(section === "settings")}
						aria-current={section === "settings" ? "page" : undefined}
						onClick={() => openSettings()}
					>
						<GearSix weight="fill" className="size-[18px]" aria-hidden="true" />
						{uiText("ui.settings")}
					</Button>
				</div>
			</aside>
			{!LOCAL_MODE && (
				<FeedbackDialog
					hideTrigger
					open={feedbackOpen}
					onOpenChange={setFeedbackOpen}
					onSignIn={onSignIn}
				/>
			)}
		</>
	);
}
