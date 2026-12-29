import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { AnnouncementDialog } from "@/components/announcements/AnnouncementDialog";
import { LiveAnnouncementNotifications } from "@/components/announcements/LiveAnnouncementNotifications";
import { OnboardingController } from "@/components/auth/OnboardingController";
import { RecordlySignInDialog, type SignInReason } from "@/components/auth/RecordlySignInDialog";
import { useRecordlyAuth } from "@/components/auth/useRecordlyAuth";
import { BillingSessionProvider, useBilling } from "@/components/billing/BillingProvider";
import { PricingModal } from "@/components/billing/PricingModal";
import { AccountProfileContext } from "@/components/ui/account-avatar";
import { Toaster, toast } from "@/components/ui/toast";
import { useI18n } from "@/contexts/I18nContext";
import { ShortcutsProvider } from "@/contexts/ShortcutsContext";
import { beginAppOperation, setDiagnosticView } from "@/lib/feedback/diagnostics";
import type { ProjectLibraryEntry } from "../ProjectBrowserDialog";
import {
	errorSourceName,
	isMissingProjectRecording,
	projectLoadError,
} from "../project/projectLoadError";
import type { PreparedProject } from "../project/useInitialEditorSource";
import { useProjectLibraryReader } from "../project/useProjectLibraryReader";
import { fromFileUrl } from "../projectMediaPaths";
import { Dashboard } from "./Dashboard";
import { DashboardSettingsContext } from "./DashboardSettings";
import { readStartupProjectLibrary } from "./startupProjectLibrary";
import { ThumbnailMediaWork } from "./thumbnailWork";
import type { ProjectOpenPresentation } from "./types";

const HomeSettingsContent = lazy(() => import("./HomeSettingsContent"));

type Auth = ReturnType<typeof useRecordlyAuth>;
type Props = {
	onEnterEditor: (
		project?: PreparedProject,
		sharePath?: string,
		importedMediaPath?: string,
		animate?: () => void,
	) => Promise<void> | void;
};

export default function HomeWindow(props: Props) {
	const auth = useRecordlyAuth();
	return (
		<ShortcutsProvider>
			<BillingSessionProvider auth={auth}>
				<HomeProjects {...props} auth={auth} />
			</BillingSessionProvider>
		</ShortcutsProvider>
	);
}

function HomeProjects({ onEnterEditor, auth }: Props & { auth: Auth }) {
	const { t } = useI18n();
	const [projectLibraryEntries, setProjectLibraryEntries] = useState<ProjectLibraryEntry[]>([]);
	const [projectLibraryLoading, setProjectLibraryLoading] = useState(true);
	const [projectLibraryError, setProjectLibraryError] = useState<string | null>(null);
	const [thumbnailWork, setThumbnailWork] = useState(false);
	useEffect(() => {
		if (projectLibraryLoading) return;
		// Commit the usable project grid before letting missing images start
		// rendering a composition, which may import Pixi and decode a frame.
		let inner: number | undefined;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => setThumbnailWork(true));
		});
		return () => {
			cancelAnimationFrame(outer);
			if (inner !== undefined) cancelAnimationFrame(inner);
		};
	}, [projectLibraryLoading]);
	const [signInReason, setSignInReason] = useState<SignInReason | null>(null);
	const pricingSignIn = useRef(false);
	const [onboardingRequest, setOnboardingRequest] = useState(0);
	const { setPricingOpen, refreshAfterSignIn } = useBilling();
	const refreshLibrary = useProjectLibraryReader({
		setProjectLibraryEntries,
		setProjectLibraryLoading,
		setProjectLibraryError,
	});
	const initialRead = useRef(false);
	const actionPending = useRef(false);
	const [trafficLightsVisible, setTrafficLightsVisible] = useState(
		() => document.documentElement.dataset.nativeTrafficLights === "true",
	);
	useEffect(() => {
		const sync = (chrome: { trafficLightsVisible: boolean }) =>
			setTrafficLightsVisible(chrome.trafficLightsVisible);
		void window.electronAPI.getWindowChrome?.().then(sync, () => undefined);
		return window.electronAPI.onWindowChromeChanged?.(sync);
	}, []);
	useEffect(() => {
		if (initialRead.current) return;
		initialRead.current = true;
		// In this confirmed empty window the dashboard owns the HUD request, not the editor.
		localStorage.removeItem("recordly.open-dashboard");
		setDiagnosticView("home");
		const operation = beginAppOperation("home.open");
		operation.step("empty-session");
		void refreshLibrary(operation.id, readStartupProjectLibrary).finally(() =>
			operation.finish("succeeded"),
		);
	}, [refreshLibrary]);
	useEffect(() => {
		// Keep a restored Home window on Home when the HUD hands focus back.
		const consumeHomeRequest = () => {
			if (localStorage.getItem("recordly.open-dashboard"))
				localStorage.removeItem("recordly.open-dashboard");
		};
		window.addEventListener("storage", consumeHomeRequest);
		return () => window.removeEventListener("storage", consumeHomeRequest);
	}, []);
	const beginSignIn = (fromPricing = false) => {
		pricingSignIn.current = fromPricing;
		setSignInReason(auth.user ? "reauthenticate" : "account");
	};
	const endSignIn = () => {
		pricingSignIn.current = false;
		setSignInReason(null);
	};
	const reportOpenError = (error: unknown, path?: string) => {
		const { title, description } = projectLoadError(error);
		toast.error(path ? `${title}: ${errorSourceName(path)}` : title, {
			id: "project-open-error",
			description,
			action:
				path && isMissingProjectRecording(error)
					? {
							label: t("notifications.locateRecording", "Locate recording"),
							onClick: () =>
								void runOpen(
									() => window.electronAPI.relinkProjectRecording(path),
									path,
								),
						}
					: undefined,
		});
	};
	const runOpen = async (
		read: () => Promise<Awaited<ReturnType<Window["electronAPI"]["openVideoFilePicker"]>>>,
		fallbackPath?: string,
		share = false,
		presentation?: ProjectOpenPresentation,
	) => {
		if (actionPending.current) return;
		actionPending.current = true;
		try {
			presentation?.showLoading();
			const result = await read();
			if (result.canceled) return;
			const path = result.path ?? fallbackPath;
			if (!result.success) {
				reportOpenError(result.error || result.message || "Failed to load project", path);
				return;
			}
			if (result.project) {
				toast.dismiss("project-open-error");
				await onEnterEditor(
					{ project: result.project, path, recovered: result.recovered },
					share ? path : undefined,
					undefined,
					presentation?.animate,
				);
				return;
			}
			if (!path || fallbackPath) {
				reportOpenError("Invalid project file format", path);
				return;
			}
			const setPath = await window.electronAPI.setCurrentVideoPath(fromFileUrl(path), {
				preserveProjectPath: false,
			});
			if (!setPath.success) throw new Error("Could not load media");
			toast.dismiss("project-open-error");
			toast.success(t("notifications.mediaImported", "Media imported"));
			onEnterEditor(undefined, undefined, fromFileUrl(path));
		} catch (error) {
			reportOpenError(error, fallbackPath);
		} finally {
			actionPending.current = false;
		}
	};
	const importFile = () =>
		runOpen(() => window.electronAPI.openVideoFilePicker({ includeProjects: true }));
	const importFileRef = useRef(importFile);
	importFileRef.current = importFile;
	useEffect(() => window.electronAPI.onMenuLoadProject?.(() => void importFileRef.current()), []);
	return (
		<AccountProfileContext.Provider value={auth.user}>
			<PricingModal onSignIn={() => beginSignIn(true)} />
			<DashboardSettingsContext.Provider
				value={
					<Suspense fallback={null}>
						<HomeSettingsContent
							accountUser={auth.user}
							onShowOnboarding={() => setOnboardingRequest((request) => request + 1)}
						/>
					</Suspense>
				}
			>
				<ThumbnailMediaWork.Provider value={thumbnailWork}>
					<Dashboard
						open
						onOpenChange={() => {
							/* An empty standalone window has no editor underneath. */
						}}
						entries={projectLibraryEntries}
						loading={projectLibraryLoading}
						libraryError={projectLibraryError}
						onRetryLibraryLoad={refreshLibrary}
						error={null}
						onSignIn={() => beginSignIn()}
						accountId={auth.user?.id}
						accountLabel={auth.user?.email}
						authToken={auth.accessToken}
						headerLeftControlsPaddingClass={trafficLightsVisible ? "pl-[76px]" : ""}
						onImportFile={importFile}
						onOpenProject={(path, presentation) =>
							runOpen(
								() => window.electronAPI.openProjectFileAtPath(path),
								path,
								false,
								presentation,
							)
						}
						onShareProject={(path) =>
							runOpen(
								() => window.electronAPI.openProjectFileAtPath(path),
								path,
								true,
							)
						}
						onRenameProject={async (path, name) => {
							const result = await window.electronAPI.renameLibraryProject(
								path,
								name,
							);
							if (!result.success || !result.path)
								throw new Error(result.error || "Could not rename project");
							await refreshLibrary();
							return result.path;
						}}
						onDeleteProjects={async (paths, options) => {
							const result = await window.electronAPI.trashProjectFiles(
								paths,
								options,
							);
							await refreshLibrary();
							if (result.errors.length)
								toast.error(
									t(
										"notifications.deleteProjectsFailed",
										"Could not delete some projects",
									),
									{
										description: result.errors.join("\n"),
									},
								);
							if (result.sourcesKept?.length)
								toast.info(
									t(
										"ui.cleanup.sharedSourcesKept",
										"Source files kept: {{count}}.",
										{
											count: result.sourcesKept.length,
										},
									),
								);
							return result.deleted;
						}}
					/>
				</ThumbnailMediaWork.Provider>
			</DashboardSettingsContext.Provider>
			<RecordlySignInDialog
				open={signInReason !== null}
				onOpenChange={(open) => {
					if (!open) endSignIn();
				}}
				reason={signInReason ?? "account"}
				authenticationVersion={auth.callbackVersion}
				user={auth.user}
				configured={auth.configured}
				callbackError={auth.callbackError}
				onAuthenticated={() => {
					if (pricingSignIn.current) {
						setPricingOpen(true);
						refreshAfterSignIn();
					}
					endSignIn();
				}}
			/>
			<OnboardingController
				requestNonce={onboardingRequest}
				ready={!auth.loading}
				user={auth.user}
				configured={auth.configured}
				callbackError={auth.callbackError}
				authenticationVersion={auth.callbackVersion}
				authCallbackPending={auth.callbackActivity.pending}
			/>
			<AnnouncementDialog audience="editor" />
			<LiveAnnouncementNotifications audience="editor" />
			<Toaster className="pointer-events-auto" />
		</AccountProfileContext.Provider>
	);
}
