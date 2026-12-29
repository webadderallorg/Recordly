import { Card } from "@heroui/react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { RecordlyMark } from "./components/ui/RecordlyMark";
import { HomeLoadingSkeleton } from "./components/video-editor/dashboard/HomeLoadingSkeleton";
import { prefetchHomeProjectLibrary } from "./components/video-editor/dashboard/startupProjectLibrary";
import { EditorLoadingSkeleton } from "./components/video-editor/layout/EditorLoadingSkeleton";
import { ProjectLoadingStatus } from "./components/video-editor/layout/ProjectLoadingStatus";
import type { PreparedProject } from "./components/video-editor/project/useInitialEditorSource";
import { useI18n } from "./contexts/I18nContext";
import { getStartupView } from "./lib/startupView";

const MicrophoneNameWindow = lazy(() => import("./components/launch/MicrophoneNameWindow"));
const HudWindow = lazy(() => import("./components/launch/HudWindow"));
const SourceSelector = lazy(() =>
	import("./components/launch/SourceSelector").then((module) => ({
		default: module.SourceSelector,
	})),
);
const CountdownOverlay = lazy(() =>
	import("./components/countdown/CountdownOverlay").then((module) => ({
		default: module.CountdownOverlay,
	})),
);
const UpdateToastWindow = lazy(() =>
	import("./components/launch/UpdateToastWindow").then((module) => ({
		default: module.UpdateToastWindow,
	})),
);
type HomeModule = typeof import("./components/video-editor/dashboard/HomeWindow");
type HomeLoad =
	| { status: "loading" }
	| { status: "ready"; Home: HomeModule["default"] }
	| { status: "error"; error: unknown };

let homeImport: Promise<HomeModule> | undefined;
function loadHome() {
	if (!homeImport) {
		prefetchHomeProjectLibrary();
		homeImport = import("./components/video-editor/dashboard/HomeWindow");
	}
	return homeImport;
}

function InitialHome(props: Parameters<HomeModule["default"]>[0]) {
	const [module] = useState(loadHome);
	const [load, setLoad] = useState<HomeLoad>({ status: "loading" });
	useEffect(() => {
		let subscribed = true;
		void module.then(
			({ default: Home }) => {
				if (subscribed) setLoad({ status: "ready", Home });
			},
			(error: unknown) => {
				if (subscribed) setLoad({ status: "error", error });
			},
		);
		return () => {
			subscribed = false;
		};
	}, [module]);
	if (load.status === "error") throw load.error;
	if (load.status === "loading") return <HomeLoadingSkeleton />;
	return <load.Home {...props} />;
}
const EditorWindow = lazy(() => import("./components/video-editor/EditorWindow"));
const CapturePicker = lazy(() => import("./components/capture-picker/CapturePicker"));
const OnboardingWindow = lazy(() => import("./components/auth/OnboardingWindow"));
const OnboardingIntroWindow = lazy(() => import("./components/auth/OnboardingIntroWindow"));
const PermissionAccessoryWindow = lazy(() => import("./components/auth/PermissionAccessoryWindow"));

export default function App() {
	const [windowType] = useState(
		() => new URLSearchParams(window.location.search).get("windowType") || "",
	);
	const { t } = useI18n();
	const [showStandaloneHome, setShowStandaloneHome] = useState(
		() =>
			windowType === "editor" &&
			document.documentElement.dataset.emptyEditorSession === "true",
	);
	const [editorLaunch, setEditorLaunch] = useState<{
		preparedProject?: PreparedProject;
		shareAfterOpen?: string;
		importedMediaPath?: string;
		onProjectReady?: (error: string | null) => void;
	}>({});
	const finishEditorLaunch = useCallback(() => {
		document.documentElement.dataset.startupView = "editor";
		setShowStandaloneHome(false);
	}, []);
	const enterEditor = (
		preparedProject?: PreparedProject,
		shareAfterOpen?: string,
		importedMediaPath?: string,
		animate?: () => void,
	) => {
		localStorage.removeItem("recordly.open-dashboard");
		const launch = { preparedProject, shareAfterOpen, importedMediaPath };
		if (preparedProject && animate) {
			return new Promise<void>((resolve, reject) => {
				setEditorLaunch({
					...launch,
					onProjectReady: (error) => {
						if (error) {
							setEditorLaunch({});
							reject(new Error(error));
							return;
						}
						animate();
						setEditorLaunch(launch);
						finishEditorLaunch();
						resolve();
					},
				});
			});
		}
		setEditorLaunch(launch);
		finishEditorLaunch();
	};

	useEffect(() => {
		document.documentElement.dataset.windowType = windowType;
		const syncWindowChrome = (chrome: { trafficLightsVisible: boolean }) => {
			document.documentElement.dataset.nativeTrafficLights = String(
				chrome.trafficLightsVisible,
			);
		};
		void window.electronAPI
			?.getWindowChrome?.()
			.then(syncWindowChrome)
			.catch(() => undefined);
		const unsubscribeWindowChrome =
			window.electronAPI?.onWindowChromeChanged?.(syncWindowChrome);

		if (
			windowType === "hud-overlay" ||
			windowType === "source-selector" ||
			windowType === "countdown" ||
			windowType === "update-toast" ||
			windowType === "permission-accessory" ||
			windowType === "capture-picker"
		) {
			document.body.style.background = "transparent";
			document.documentElement.style.background = "transparent";
			document.getElementById("root")?.style.setProperty("background", "transparent");
		}

		if (windowType === "hud-overlay") {
			document.documentElement.classList.add("hud-overlay-window");
			document.body.classList.add("hud-overlay-window");
			document.getElementById("root")?.classList.add("hud-overlay-window");
			window.electronAPI?.hudOverlaySetIgnoreMouse?.(true);
		} else if (windowType === "update-toast") {
			document.documentElement.style.overflow = "visible";
			document.body.style.overflow = "visible";
			document.getElementById("root")?.style.setProperty("overflow", "visible");
		}
		return () => unsubscribeWindowChrome?.();
	}, [windowType]);

	useEffect(() => {
		document.title =
			windowType === "onboarding"
				? t("onboarding.welcomeLabel", "Welcome to Recordly")
				: windowType === "editor"
					? t("app.editorTitle", "Recordly Editor")
					: t("app.name", "Recordly");
	}, [windowType, t]);

	let content;
	switch (windowType) {
		case "microphone-name":
			content = <MicrophoneNameWindow />;
			break;
		case "hud-overlay":
			content = <HudWindow />;
			break;
		case "source-selector":
			content = <SourceSelector />;
			break;
		case "countdown":
			content = <CountdownOverlay />;
			break;
		case "update-toast":
			content = <UpdateToastWindow />;
			break;
		case "editor":
			content = (
				<>
					{(!showStandaloneHome || editorLaunch.onProjectReady) && (
						<Suspense
							fallback={
								showStandaloneHome ? null : editorLaunch.preparedProject ? (
									<ProjectLoadingStatus />
								) : getStartupView() === "home" ? (
									<HomeLoadingSkeleton />
								) : (
									<EditorLoadingSkeleton />
								)
							}
						>
							<EditorWindow {...editorLaunch} />
						</Suspense>
					)}
					{showStandaloneHome && <InitialHome onEnterEditor={enterEditor} />}
				</>
			);
			break;
		case "capture-picker":
			content = <CapturePicker />;
			break;
		case "onboarding":
			content = <OnboardingWindow />;
			break;
		case "onboarding-intro":
			content = <OnboardingIntroWindow />;
			break;
		case "permission-accessory":
			content = <PermissionAccessoryWindow />;
			break;
		default:
			content = (
				<div className="flex h-full w-full items-center justify-center bg-editor-bg text-foreground">
					<Card className="flex-row items-center gap-4 px-6 py-5">
						<RecordlyMark className="size-12 text-accent" />
						<div>
							<h1 className="text-xl font-semibold tracking-tight">
								{t("app.name", "Recordly")}
							</h1>
							<p className="text-sm text-foreground/65">
								{t("app.subtitle", "Screen recording and editing")}
							</p>
						</div>
					</Card>
				</div>
			);
	}

	return (
		<Suspense
			fallback={
				windowType === "editor" ? (
					getStartupView() === "home" ? (
						<HomeLoadingSkeleton />
					) : (
						<EditorLoadingSkeleton />
					)
				) : null
			}
		>
			{content}
		</Suspense>
	);
}
