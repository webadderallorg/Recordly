import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { LocalizedError } from "@/components/feedback/LocalizedError";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { supportsHudCaptureProtection } from "@/lib/hudCaptureProtection";
import {
	parseRecordingDisplayDimming,
	RECORDING_DISPLAY_DIMMING_KEY,
} from "@/lib/recordingDisplayDimming";
import { SettingsRow } from "../SettingsRow";
import { SettingsCategory, type SettingsSection, SettingsSections } from "../SettingsSections";
import { AgentSettings } from "./AgentSettings";
import { AppUpdateSettings } from "./AppUpdateSettings";
import { ThemeAppearancePicker } from "./ThemeAppearancePicker";
import "./DashboardSettings.css";
export const DashboardSettingsContext = createContext<ReactNode>(null);
export function DashboardSettings({
	initialCategory = "general",
}: {
	onImportFile: () => Promise<void>;
	initialCategory?: SettingsSection;
}) {
	const { t } = useI18n();
	const settingsContent = useContext(DashboardSettingsContext);
	const [directory, setDirectory] = useState("");
	const [recordings, setRecordings] = useState("");
	const [hideHud, setHideHud] = useState<boolean>();
	const [displayDimming, setDisplayDimming] = useState(() =>
		parseRecordingDisplayDimming(loadAppSetting(RECORDING_DISPLAY_DIMMING_KEY)),
	);
	const [intensityPreview, setIntensityPreview] = useState<number>();
	const dimDisplaysLabel = t("settings.appPreferences.dimOtherDisplays", "Dim other displays");
	const dimIntensityLabel = t("settings.appPreferences.dimmingIntensity", "Dimming intensity");
	const updateDisplayDimming = (next: typeof displayDimming) => {
		setIntensityPreview(undefined);
		if (saveAppSetting(RECORDING_DISPLAY_DIMMING_KEY, next)) {
			setDisplayDimming(next);
			setFeedback(undefined);
		} else {
			setFeedback({
				area: "displayDimming",
				error: t(
					"settings.application.updateFailed",
					"Could not update application preferences. Try again.",
				),
			});
		}
	};
	const [captureSupported, setCaptureSupported] = useState(false);
	const [busy, setBusy] = useState<string>();
	const [feedback, setFeedback] = useState<{ area: string; error?: string; message?: string }>();
	const [reload, setReload] = useState(0);
	const [folderErrors, setFolderErrors] = useState<Record<string, string>>({});
	const run = async (area: string, action: () => Promise<void>) => {
		if (busy) return;
		setBusy(area);
		setFeedback(undefined);
		try {
			await action();
		} catch (error) {
			setFeedback({ area, error: error instanceof Error ? error.message : String(error) });
		} finally {
			setBusy(undefined);
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: reload explicitly retries location reads after a failure.
	useEffect(() => {
		let active = true;
		const loadFolder = async (
			area: string,
			get: () => Promise<{ success: boolean; path?: string }>,
			set: (path: string) => void,
		) => {
			try {
				const result = await get();
				if (!result.success || !result.path)
					throw Error(
						t(
							"settings.appPreferences.folderUnavailable",
							"Folder location is unavailable.",
						),
					);
				if (active) {
					set(result.path);
					setFolderErrors((errors) => ({ ...errors, [area]: "" }));
				}
			} catch (error) {
				if (active)
					setFolderErrors((errors) => ({
						...errors,
						[area]: error instanceof Error ? error.message : String(error),
					}));
			}
		};
		void loadFolder(
			"recordings",
			() => window.electronAPI.getRecordingsDirectory(),
			setRecordings,
		);
		void loadFolder("projects", () => window.electronAPI.getProjectsDirectory(), setDirectory);
		void (async () => {
			try {
				const [protection, platform] = await Promise.all([
					window.electronAPI.getHudOverlayCaptureProtection(),
					window.electronAPI.getPlatform(),
				]);
				if (!active) return;
				setCaptureSupported(supportsHudCaptureProtection(platform));
				if (!protection.success)
					throw Error(
						t(
							"settings.dashboard.captureProtectionFailed",
							"Could not load recording control visibility.",
						),
					);
				setHideHud(protection.enabled);
			} catch (error) {
				if (active)
					setFeedback({
						area: "hud",
						error: error instanceof Error ? error.message : String(error),
					});
			}
		})();
		return () => {
			active = false;
		};
	}, [t, reload]);
	const status = (area: string) =>
		feedback?.area === area ? (
			<p
				role={feedback.error ? "alert" : "status"}
				className={`settings-inline-feedback ${feedback.error ? "text-danger" : "text-success"}`}
			>
				{feedback.error ? <LocalizedError error={feedback.error} /> : feedback.message}
				{feedback.error && <ErrorReportButton error={feedback.error} context="settings" />}
			</p>
		) : null;
	const openFolder = async (kind: "recordings" | "projects") => {
		const result = await (kind === "recordings"
			? window.electronAPI.openRecordingsFolder()
			: window.electronAPI.openProjectsDirectory());
		if (result && !result.success)
			throw Error(
				t("settings.appPreferences.openFolderFailed", "Could not open this folder."),
			);
	};
	return (
		<section
			aria-label={t("settings.dashboard.label", "Dashboard settings")}
			className="dashboard-settings"
		>
			<SettingsSections
				variant="tabs"
				initialCategory={
					initialCategory === "appearance" ||
					initialCategory === "files" ||
					initialCategory === "updates"
						? "general"
						: initialCategory === "permissions"
							? "recording"
							: initialCategory
				}
				categories={[
					"general",
					"recording",
					"motion",
					"shortcuts",
					...(window.electronAPI?.agentSettings ? ["agents" as const] : []),
					"account",
					...(import.meta.env.DEV ? ["developer" as const] : []),
				]}
			>
				<SettingsCategory category="general">
					<header className="dashboard-settings-group">
						<h2>{t("settings.categories.general", "General")}</h2>
					</header>
					<div className="settings-appearance settings-group">
						<SettingsRow
							title={t("settings.appPreferences.appearance", "Appearance")}
							stacked
						>
							<ThemeAppearancePicker />
						</SettingsRow>
					</div>
				</SettingsCategory>
				<SettingsCategory category="shortcuts">
					<header className="dashboard-settings-group">
						<h2>{t("settings.categories.shortcuts", "Shortcuts")}</h2>
					</header>
				</SettingsCategory>
				<SettingsCategory category="account">
					<header className="dashboard-settings-group">
						<h2>{t("settings.account.title", "Account")}</h2>
					</header>
				</SettingsCategory>
				<SettingsCategory category="recording">
					<header className="dashboard-settings-group">
						<h2>{t("settings.categories.recording", "Recording")}</h2>
						<p>
							{t(
								"settings.appPreferences.recordingDescription",
								"These preferences apply to new recordings.",
							)}
						</p>
					</header>
				</SettingsCategory>
				<SettingsCategory category="motion">
					<header className="dashboard-settings-group">
						<h2>{t("settings.categories.motion", "Motion")}</h2>
						<p>
							{t(
								"settings.appPreferences.motionScope",
								"Changes affect this project and are remembered for new projects. Saved projects keep their own settings.",
							)}
						</p>
					</header>
				</SettingsCategory>
				<SettingsCategory category="developer">
					<header className="dashboard-settings-group">
						<h2>{t("settings.effects.devSection", "Dev")}</h2>
					</header>
				</SettingsCategory>
				<SettingsCategory
					category={[
						"general",
						"shortcuts",
						"account",
						"permissions",
						"recording",
						"motion",
						"developer",
					]}
				>
					{settingsContent}
				</SettingsCategory>
				<SettingsCategory category="recording">
					<div className="settings-group">
						<SettingsRow title={dimDisplaysLabel} descriptionInline>
							<Switch
								aria-label={dimDisplaysLabel}
								checked={displayDimming.enabled}
								onCheckedChange={(enabled) =>
									updateDisplayDimming({ ...displayDimming, enabled })
								}
							/>
						</SettingsRow>
						{displayDimming.enabled && (
							<SettingsRow title={dimIntensityLabel} descriptionInline>
								<div className="flex items-center gap-3">
									<Slider
										aria-label={dimIntensityLabel}
										className="w-28"
										min={1}
										max={100}
										value={[intensityPreview ?? displayDimming.intensity]}
										onValueChange={([intensity]) =>
											setIntensityPreview(intensity)
										}
										onValueCommit={([intensity]) =>
											updateDisplayDimming({ ...displayDimming, intensity })
										}
									/>
									<span className="w-9 text-right text-xs tabular-nums">
										{intensityPreview ?? displayDimming.intensity}%
									</span>
								</div>
							</SettingsRow>
						)}
						{status("displayDimming")}
					</div>
					{captureSupported && (
						<div className="settings-group">
							<SettingsRow
								descriptionInline
								title={t(
									"settings.appPreferences.hideControls",
									"Hide recording controls from captured video",
								)}
								description={t(
									"settings.appPreferences.hideControlsDescription",
									"While recording, the controls stay visible on your desktop and are hidden from the video. They may also disappear from screen sharing and remote desktop apps.",
								)}
							>
								<Switch
									aria-label={t(
										"settings.appPreferences.hideControls",
										"Hide recording controls from captured video",
									)}
									checked={hideHud ?? true}
									disabled={Boolean(busy) || hideHud === undefined}
									onCheckedChange={(enabled) =>
										void run("hud", async () => {
											const result =
												await window.electronAPI.setHudOverlayCaptureProtection(
													enabled,
												);
											if (!result.success)
												throw Error(
													t(
														"settings.dashboard.captureProtectionFailed",
														"Could not update capture protection",
													),
												);
											setHideHud(result.enabled);
										})
									}
								/>
							</SettingsRow>
							{status("hud")}
						</div>
					)}
					{!captureSupported && status("hud")}
					{hideHud === undefined && feedback?.area === "hud" && feedback.error && (
						<Button
							size="sm"
							variant="secondary"
							onClick={() => {
								setFeedback(undefined);
								setReload((value) => value + 1);
							}}
						>
							{t("settings.application.retry", "Try again")}
						</Button>
					)}
				</SettingsCategory>
				<SettingsCategory category="general">
					<header className="dashboard-settings-group dashboard-settings-subgroup">
						<h2>{t("settings.appPreferences.storage", "Storage")}</h2>
						<p>
							{t(
								"settings.appPreferences.folderScope",
								"Changing this location affects future recordings. Existing files stay in their current folders.",
							)}
						</p>
					</header>
					<div className="settings-group">
						<div className="settings-item">
							<SettingsRow
								title={t(
									"settings.dashboard.recordingsFolder",
									"Recordings folder",
								)}
								descriptionInline
								description={
									<span className="settings-folder-path">
										{folderErrors.recordings ? (
											<span role="alert">{folderErrors.recordings}</span>
										) : (
											recordings ||
											t(
												"settings.appPreferences.loadingFolder",
												"Loading folder location…",
											)
										)}
									</span>
								}
								help={
									<>
										{t(
											"settings.appPreferences.folderScope",
											"Changing this location affects future recordings. Existing files stay in their current folders.",
										)}
									</>
								}
							>
								<div className="settings-actions">
									<Button
										variant="secondary"
										size="sm"
										disabled={!recordings || Boolean(busy)}
										onClick={() =>
											void run("recordings", () => openFolder("recordings"))
										}
									>
										{t("settings.appPreferences.openFolder", "Open folder")}
									</Button>
									<Button
										variant="secondary"
										size="sm"
										disabled={Boolean(busy)}
										onClick={() =>
											void run("recordings", async () => {
												const result =
													await window.electronAPI.chooseRecordingsDirectory();
												if (result.canceled) return;
												if (!result.success || !result.path)
													throw Error(
														t(
															"settings.dashboard.changeFolderFailed",
															"Could not change recordings folder",
														),
													);
												setRecordings(result.path);
												setFolderErrors((errors) => ({
													...errors,
													recordings: "",
												}));
												setFeedback({
													area: "recordings",
													message: t(
														"settings.appPreferences.folderSaved",
														"New recordings will use this folder. Existing recordings have not been moved.",
													),
												});
											})
										}
									>
										{t("settings.dashboard.changeFolder", "Change folder")}
									</Button>
								</div>
							</SettingsRow>
							{status("recordings")}
						</div>
						<div className="settings-item">
							<SettingsRow
								title={t("settings.dashboard.projectsFolder", "Projects folder")}
								descriptionInline
								description={
									<span className="settings-folder-path">
										{folderErrors.projects ? (
											<span role="alert">{folderErrors.projects}</span>
										) : (
											directory ||
											t(
												"settings.appPreferences.loadingFolder",
												"Loading folder location…",
											)
										)}
									</span>
								}
								help={
									<>
										{t(
											"settings.dashboard.autosave",
											"Named projects save automatically.",
										)}
									</>
								}
							>
								<Button
									variant="secondary"
									size="sm"
									disabled={!directory || Boolean(busy)}
									onClick={() =>
										void run("projects", () => openFolder("projects"))
									}
								>
									{t("settings.appPreferences.openFolder", "Open folder")}
								</Button>
							</SettingsRow>
							{status("projects")}
						</div>
					</div>
					{(folderErrors.recordings || folderErrors.projects) && (
						<Button
							size="sm"
							variant="secondary"
							onClick={() => setReload((value) => value + 1)}
						>
							{t("settings.application.retry", "Try again")}
						</Button>
					)}
				</SettingsCategory>
				<SettingsCategory category="agents">
					<header className="dashboard-settings-group">
						<h2>{t("settings.categories.agents", "Agents")}</h2>
					</header>
					<AgentSettings />
				</SettingsCategory>
				<SettingsCategory category="general">
					<AppUpdateSettings />
				</SettingsCategory>
				<SettingsCategory category="developer">
					{import.meta.env.DEV && (
						<div className="settings-group">
							<SettingsRow
								title={t("settings.dashboard.previewUpdates", "Preview update UI")}
							>
								<Button
									variant="secondary"
									size="sm"
									disabled={Boolean(busy)}
									onClick={() =>
										void run("preview", async () => {
											await window.electronAPI.previewUpdateToast();
										})
									}
								>
									{t("settings.dashboard.preview", "Preview")}
								</Button>
							</SettingsRow>
							{status("preview")}
						</div>
					)}
				</SettingsCategory>
			</SettingsSections>
		</section>
	);
}
