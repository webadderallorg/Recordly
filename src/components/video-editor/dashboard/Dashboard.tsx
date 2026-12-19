import { Card, Modal } from "@heroui/react";
import { useEffect } from "react";
import { RecordlyAccountMenu } from "@/components/auth/RecordlyAccountMenu";
import { UpgradeButton } from "@/components/billing/UpgradeButton";
import { Button } from "@/components/ui/button";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { beginAppOperation, recordAppDiagnostic } from "@/lib/feedback/diagnostics";
import { AppFrameHeader } from "../layout/AppFrameHeader";
import { AppUpdateButton } from "../layout/AppUpdateButton";
import { InstallMcp } from "../layout/InstallMcp";
import { DashboardAnnouncements } from "./DashboardAnnouncements";
import { DashboardFilters } from "./DashboardFilters";
import { DashboardGrid } from "./DashboardGrid";
import { DashboardLibraryActions } from "./DashboardLibraryActions";
import { DashboardSidebar } from "./DashboardSidebar";
import { DashboardToolbar } from "./DashboardToolbar";
import type { DashboardProps } from "./types";
import { useDashboardModel } from "./useDashboardModel";
export function Dashboard(props: DashboardProps) {
	const { t: uiText } = useUiLocale();
	const model = useDashboardModel(props);
	const { section } = model;
	const { open } = props;
	useEffect(() => {
		if (!open) return;
		const kind = /^(projects|raw|shared|settings)$/.test(section) ? section : "folder";
		recordAppDiagnostic(`Home section shown kind=${kind}`);
		const operation = beginAppOperation("home.show-section");
		operation.step(kind);
		operation.finish("succeeded");
	}, [open, section]);
	const view = { ...props, ...model };
	return (
		<>
			<Modal isOpen={props.open} onOpenChange={props.onOpenChange}>
				<Modal.Backdrop
					isKeyboardDismissDisabled
					variant="transparent"
					className="app-frame-overlay dashboard-page-overlay"
				>
					<Modal.Container
						size="full"
						className="app-frame-container dashboard-page-container"
					>
						<Modal.Dialog
							aria-label={uiText("ui.projectsDashboard")}
							className="dashboard-surface dashboard-shell flex h-full flex-col gap-0 rounded-none bg-background p-0 text-foreground"
						>
							<AppFrameHeader>
								<div
									className={`flex min-w-0 items-center gap-2 ${props.headerLeftControlsPaddingClass ?? ""}`}
								>
									<span className="truncate text-sm font-semibold">
										{model.activeFolder?.name ??
											(model.section === "settings"
												? uiText("ui.settings")
												: model.section === "shared"
													? uiText("ui.sharedLinks")
													: uiText("ui.home"))}
									</span>
									<InstallMcp />
								</div>
								<div className="sliding-highlight-group flex items-center gap-3">
									<SlidingHighlight items=".button--ghost" />
									{/* Keep the account and existing actions anchored when update status arrives. */}
									<div className="home-header-update-slot">
										<AppUpdateButton />
									</div>
									<UpgradeButton
										label={uiText("billing.upgradeButtonLabel", "Upgrade")}
										variant="ghost"
										size="sm"
										className="home-header-upgrade h-9 gap-1.5"
									/>
									{props.editorTitle && (
										<Button
											variant="ghost"
											size="sm"
											className="h-9 min-w-0 max-w-48 gap-1 text-muted-foreground"
											title={uiText("ui.resumeProject", undefined, {
												name: props.editorTitle,
											})}
											aria-label={uiText("ui.resumeProject", undefined, {
												name: props.editorTitle,
											})}
											onClick={() => props.onOpenChange(false)}
										>
											<span className="shrink-0">{uiText("ui.resume")}</span>
											<span className="min-w-0 truncate">
												{props.editorTitle}
											</span>
										</Button>
									)}
									<RecordlyAccountMenu
										compact
										placement="header"
										triggerLabel={uiText("ui.recordlyAccount")}
										className="size-9 rounded-full"
										onSignIn={props.onSignIn}
										onSettings={model.openSettings}
									/>
								</div>
							</AppFrameHeader>
							<div className="flex min-h-0 flex-1">
								<DashboardSidebar {...view} />
								<Card className="app-frame-surface my-3 mr-3 flex min-h-0 min-w-0 flex-1 flex-col gap-0 overflow-hidden rounded-3xl bg-surface p-0 shadow-sm">
									{model.section !== "settings" && model.section !== "shared" && (
										<>
											<DashboardAnnouncements
												config={props.announcementConfig}
											/>
											<DashboardToolbar
												key={model.section}
												{...view}
												compact
												title={model.activeFolder?.name}
												selecting={model.selecting}
												optionsActive={
													model.period !== "all" ||
													model.sort !== "recent" ||
													model.sortDirection !== "desc"
												}
											>
												<DashboardFilters
													{...view}
													onCleanup={() => model.setCleanupOpen(true)}
												/>
											</DashboardToolbar>
										</>
									)}
									<DashboardGrid {...view} />
								</Card>
							</div>
							<div role="status" className="sr-only">
								{model.openingProject && uiText("ui.loadingProject")}
							</div>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
			{props.open && <DashboardLibraryActions model={model} projects={props.entries} />}
		</>
	);
}
