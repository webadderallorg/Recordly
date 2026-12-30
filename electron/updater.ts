import fs from "node:fs";
import path from "node:path";
import type { MessageBoxOptions, MessageBoxReturnValue } from "electron";
import { app, BrowserWindow, dialog, autoUpdater as nativeUpdater, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { beginMacUpdate, cancelMacUpdate, USER_DATA_PATH } from "./appPaths";
import { readAppSetting, writeAppSetting } from "./appSettingsStore";
import { nativeNumber, nativeT } from "./nativeI18n";
import { readPackagedRelease } from "./packagedRelease";
import { findReleaseUpdateFeed } from "./releaseVersions";
import { getUpdateChannelConfiguration } from "./updateChannel";
import {
	type PreparedWindowsUpdate,
	prepareWindowsUpdate,
	supportsWindowsUpdateStaging,
	WindowsStagingUnavailable,
} from "./windowsUpdateStaging";

const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 1500;
export const UPDATE_REMINDER_DELAY_MS = 3 * 60 * 60 * 1000;
const AUTO_UPDATES_DISABLED = process.env.RECORDLY_DISABLE_AUTO_UPDATES === "1";
const UPDATE_FEED_URL_OVERRIDE = process.env.RECORDLY_UPDATE_FEED_URL?.trim() ?? "";
const packagedRelease = app.isPackaged ? readPackagedRelease(process.resourcesPath) : null;
const UPDATER_LOG_PATH =
	process.env.RECORDLY_UPDATER_LOG_PATH?.trim() || path.join(USER_DATA_PATH, "updater.log");
const DEV_UPDATE_PREVIEW_VERSION = "9.9.9";
const DEV_UPDATE_PREVIEW_IS_EXPERIMENTAL =
	process.env.RECORDLY_DEV_PREVIEW_EXPERIMENTAL_UPDATE === "1";
const DEV_UPDATE_PREVIEW_PROGRESS_STEP_MS = 300;
const DEV_UPDATE_PREVIEW_PROGRESS_INCREMENT = 20;
const ONE_MEGABYTE = 1024 * 1024;
const EXPERIMENTAL_UPDATES_SETTING_KEY = "experimentalUpdatesEnabled";
const AUTOMATIC_DOWNLOADS_SETTING_KEY = "automaticUpdateDownloadsEnabled";

export type UpdateToastPhase = "available" | "downloading" | "ready" | "error";

export type UpdateStatusKind =
	| "idle"
	| "checking"
	| "up-to-date"
	| "available"
	| "downloading"
	| "ready"
	| "error";

export interface UpdateStatusSummary {
	status: UpdateStatusKind;
	currentVersion: string;
	availableVersion: string | null;
	progressPercent?: number;
	detail?: string;
	preparing?: boolean;
	restartAfterDownload?: boolean;
}

export interface UpdateToastPayload {
	version: string;
	detail: string;
	phase: UpdateToastPhase;
	delayMs: number;
	isPreview?: boolean;
	isExperimental?: boolean;
	progressPercent?: number;
	transferredBytes?: number;
	totalBytes?: number;
	remainingBytes?: number;
	bytesPerSecond?: number;
	primaryAction?: "install-and-restart" | "retry-check";
	preparing?: boolean;
	restartAfterDownload?: boolean;
}

interface DownloadProgressSnapshot {
	progressPercent?: number;
	transferredBytes?: number;
	totalBytes?: number;
	bytesPerSecond?: number;
}

type UpdateToastSender = (
	channel: "update-toast-state",
	payload: UpdateToastPayload | null,
) => boolean;

type UpdateActionResult = { success: boolean; message?: string; code?: "restart-blocked" };

let updaterInitialized = false;
let updateCheckInProgress: Promise<void> | undefined;
let menuCheckInProgress = false;
let periodicCheckTimer: NodeJS.Timeout | null = null;
let initialCheckTimer: NodeJS.Timeout | null = null;
let deferredReminderTimer: NodeJS.Timeout | null = null;
let reminderDueAt = 0;
let devPreviewProgressTimer: NodeJS.Timeout | null = null;
let currentToastPayload: UpdateToastPayload | null = null;
let availableVersion: string | null = null;
let pendingDownloadedVersion: string | null = null;
let downloadedWindowsInstaller: string | undefined;
let stageDuringDownload: string | null = null;
let deferWindowsRestart = false;
let windowsPreparation: AbortController | undefined;
let preparedWindowsUpdate: PreparedWindowsUpdate | undefined;
let preparedRestartTimer: NodeJS.Timeout | undefined;
let downloadInProgress = false;
let downloadToastDismissed = false;
let skippedVersion: string | null = null;
let canInstallUpdate = () => false;
let macInstallVersion: string | null = null;
let closingForUpdate = false;
let stagedMacVersion: string | null = null;
const markUpdateQuit = () => {
	closingForUpdate = true;
};

function finishMacStaging() {
	if (!macInstallVersion) return;
	stagedMacVersion = macInstallVersion;
	try {
		// The user can switch channels, start recording, or open a callback
		// launcher during the native fetch. Recheck while still reserved.
		if (
			stagedMacVersion !== pendingDownloadedVersion ||
			!canInstallUpdate() ||
			!beginMacUpdate()
		) {
			cancelMacInstall();
			return;
		}
		// MacUpdater has already observed update-downloaded, so this also
		// closes its loopback server without adding a deferred quit listener.
		autoUpdater.quitAndInstall();
	} catch (error) {
		writeUpdaterLog("Could not restart for the staged Mac update.", error);
		cancelMacInstall();
	}
}

export function cancelUpdateRestart() {
	if (!closingForUpdate) return;
	// Cancelling editor close does not unstage Squirrel's native update.
	// Permit a retry but keep new instances out until this process exits.
	cancelMacInstall();
}

function cancelMacInstall() {
	if (!macInstallVersion) return;
	clearMacInstallAttempt();
	if (!stagedMacVersion) cancelMacUpdate();
	if (pendingDownloadedVersion) publishDownloadedUpdate(pendingDownloadedVersion, updaterSender);
}

function clearMacInstallAttempt() {
	macInstallVersion = null;
	closingForUpdate = false;
	nativeUpdater.removeListener("before-quit-for-update", markUpdateQuit);
	nativeUpdater.removeListener("error", cancelMacInstall);
	nativeUpdater.removeListener("update-not-available", cancelMacInstall);
	nativeUpdater.removeListener("update-downloaded", finishMacStaging);
}
let updaterWindow: (() => BrowserWindow | null) | undefined;
let updaterSender: UpdateToastSender | undefined;
let channelRecheckRequested = false;
let updateStatusSummary: UpdateStatusSummary = {
	status: "idle",
	currentVersion: app.getVersion(),
	availableVersion: null,
};

function setUpdateStatusSummary(summary: Partial<UpdateStatusSummary>) {
	updateStatusSummary = {
		...updateStatusSummary,
		...(summary.status !== undefined && summary.status !== "downloading"
			? { progressPercent: undefined, preparing: false }
			: {}),
		restartAfterDownload: process.platform === "win32" && !process.windowsStore,
		currentVersion: app.getVersion(),
		...summary,
	};
}

function summarizeError(error: unknown) {
	if (error instanceof Error) {
		return error.stack || `${error.name}: ${error.message}`;
	}

	return String(error);
}

function writeUpdaterLog(message: string, detail?: unknown) {
	try {
		fs.mkdirSync(path.dirname(UPDATER_LOG_PATH), { recursive: true });
		const suffix = detail === undefined ? "" : ` ${summarizeError(detail)}`;
		fs.appendFileSync(
			UPDATER_LOG_PATH,
			`${new Date().toISOString()} ${message}${suffix}\n`,
			"utf8",
		);
	} catch (logError) {
		console.error("Failed to write updater log:", logError);
	}
}

function configureUpdateFeed() {
	if (!UPDATE_FEED_URL_OVERRIDE || packagedRelease?.official) {
		writeUpdaterLog("Using published GitHub update feed.");
		return;
	}

	autoUpdater.setFeedURL({
		provider: "generic",
		url: UPDATE_FEED_URL_OVERRIDE,
		channel: "latest",
	});
	writeUpdaterLog(`Using overridden update feed: ${UPDATE_FEED_URL_OVERRIDE}`);
}

export function isOfficialRelease() {
	return packagedRelease?.official === true;
}

export function getExperimentalUpdatesEnabled() {
	if (!supportsExperimentalUpdates()) return false;
	return readAppSetting(EXPERIMENTAL_UPDATES_SETTING_KEY) === true;
}

export function supportsExperimentalUpdates() {
	return isAutoUpdateFeatureEnabled() && !packagedRelease?.official && !process.mas;
}

export function getAutomaticUpdateDownloadsEnabled() {
	return isAutoUpdateFeatureEnabled() && readAppSetting(AUTOMATIC_DOWNLOADS_SETTING_KEY) === true;
}

export function setAutomaticUpdateDownloadsEnabled(
	enabled: boolean,
	sendToRenderer?: UpdateToastSender,
) {
	if (!isAutoUpdateFeatureEnabled()) return false;
	writeAppSetting(AUTOMATIC_DOWNLOADS_SETTING_KEY, enabled);
	if (enabled && availableVersion && !downloadInProgress && !pendingDownloadedVersion) {
		void downloadAvailableUpdate(sendToRenderer);
	}
	return enabled;
}

function applyExperimentalUpdatesPreference() {
	const enabled = getExperimentalUpdatesEnabled();
	const { channel, allowPrerelease, allowDowngrade } = getUpdateChannelConfiguration(
		enabled,
		packagedRelease?.official,
	);
	autoUpdater.channel = channel;
	autoUpdater.allowPrerelease = allowPrerelease;
	// Changing channels enables downgrades inside electron-updater. Recordly never
	// needs that behaviour: opting out waits for the next stable version instead.
	autoUpdater.allowDowngrade = allowDowngrade;
	writeUpdaterLog(
		`Update channel configured: ${enabled ? "experimental" : "stable"} (${channel}).`,
	);
	return enabled;
}

function isExperimentalVersion(version: string | null) {
	return Boolean(version?.includes("-"));
}

function recheckChangedChannel() {
	if (!channelRecheckRequested || !updaterWindow || downloadInProgress || updateCheckInProgress)
		return;
	channelRecheckRequested = false;
	// Let electron-updater finish clearing its own in-flight promise first.
	const getWindow = updaterWindow;
	setImmediate(() => void checkForAppUpdates(getWindow));
}

export function setExperimentalUpdatesEnabled(enabled: boolean) {
	if (!supportsExperimentalUpdates()) return false;
	writeAppSetting(EXPERIMENTAL_UPDATES_SETTING_KEY, enabled);
	applyExperimentalUpdatesPreference();
	skippedVersion = null;
	channelRecheckRequested = downloadInProgress || Boolean(updateCheckInProgress);
	if (
		!enabled &&
		(isExperimentalVersion(availableVersion) || isExperimentalVersion(pendingDownloadedVersion))
	) {
		availableVersion = null;
		cancelWindowsPreparation();
		pendingDownloadedVersion = null;
		downloadToastDismissed = false;
		clearDeferredReminderTimer();
		clearVisibleUpdateToast(updaterSender);
		setUpdateStatusSummary({ status: "idle", availableVersion: null, detail: undefined });
	}
	writeUpdaterLog(`Experimental updates ${enabled ? "enabled" : "disabled"} by user.`);
	return enabled;
}

function canUseAutoUpdates() {
	return isAutoUpdateFeatureEnabled() && app.isPackaged && !process.mas;
}

export function isAutoUpdateFeatureEnabled() {
	// Store packages must never replace themselves with the direct-download installer.
	return (
		!AUTO_UPDATES_DISABLED && !process.windowsStore && Boolean(packagedRelease?.hasUpdateFeed)
	);
}

function getDialogWindow(getMainWindow: () => BrowserWindow | null) {
	const window = getMainWindow();
	return window && !window.isDestroyed() ? window : undefined;
}

function showMessageBox(
	getMainWindow: () => BrowserWindow | null,
	options: MessageBoxOptions,
): Promise<MessageBoxReturnValue> {
	if (process.platform !== "darwin") {
		return dialog.showMessageBox(options);
	}

	const window = getDialogWindow(getMainWindow);
	return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

function clearDeferredReminderTimer() {
	reminderDueAt = 0;
	if (deferredReminderTimer) {
		clearTimeout(deferredReminderTimer);
		deferredReminderTimer = null;
	}
}

function clearDevPreviewProgressTimer() {
	if (devPreviewProgressTimer) {
		clearInterval(devPreviewProgressTimer);
		devPreviewProgressTimer = null;
	}
}

function emitUpdateToastState(
	sendToRenderer: UpdateToastSender | undefined,
	payload: UpdateToastPayload | null,
) {
	currentToastPayload = payload;
	if (!sendToRenderer) {
		return false;
	}

	return sendToRenderer("update-toast-state", payload);
}

function getCurrentToastExperimentalFlag(version: string) {
	return currentToastPayload?.version === version
		? (currentToastPayload.isExperimental ?? isExperimentalVersion(version))
		: isExperimentalVersion(version);
}

function createAvailableUpdateToastPayload(
	version: string,
	isExperimental = isExperimentalVersion(version),
): UpdateToastPayload {
	return {
		version,
		phase: "available",
		detail: isExperimental ? nativeT("experimentalDescription") : nativeT("installOrLater"),
		delayMs: UPDATE_REMINDER_DELAY_MS,
		isExperimental,
		primaryAction: "install-and-restart",
		restartAfterDownload: process.platform === "win32" && !process.windowsStore,
	};
}

function createDownloadingUpdateToastPayload(
	version: string,
	progress: DownloadProgressSnapshot = {},
	isExperimental = getCurrentToastExperimentalFlag(version),
): UpdateToastPayload {
	const normalizedProgress = Math.max(
		0,
		Math.min(100, Math.round(progress.progressPercent ?? 0)),
	);
	const transferredBytes =
		typeof progress.transferredBytes === "number" && Number.isFinite(progress.transferredBytes)
			? Math.max(0, progress.transferredBytes)
			: undefined;
	const totalBytes =
		typeof progress.totalBytes === "number" && Number.isFinite(progress.totalBytes)
			? Math.max(0, progress.totalBytes)
			: undefined;
	const remainingBytes =
		totalBytes !== undefined && transferredBytes !== undefined
			? Math.max(totalBytes - transferredBytes, 0)
			: undefined;
	const bytesPerSecond =
		typeof progress.bytesPerSecond === "number" && Number.isFinite(progress.bytesPerSecond)
			? Math.max(0, progress.bytesPerSecond)
			: undefined;
	const remainingMb =
		remainingBytes !== undefined ? Math.max(0, remainingBytes / ONE_MEGABYTE) : null;
	return {
		version,
		phase: "downloading",
		detail:
			normalizedProgress >= 100
				? nativeT("finishingDownload")
				: remainingMb !== null
					? nativeT("remainingDownload", {
							amount: nativeNumber(remainingMb, {
								minimumFractionDigits: 1,
								maximumFractionDigits: 1,
							}),
						})
					: nativeT("downloadingRestart"),
		delayMs: UPDATE_REMINDER_DELAY_MS,
		isExperimental,
		progressPercent: normalizedProgress,
		transferredBytes,
		totalBytes,
		remainingBytes,
		bytesPerSecond,
		primaryAction: "install-and-restart",
	};
}

function createDownloadedUpdateToastPayload(
	version: string,
	isExperimental = getCurrentToastExperimentalFlag(version),
): UpdateToastPayload {
	return {
		version,
		phase: "ready",
		detail: nativeT("updateReadyDetail"),
		delayMs: UPDATE_REMINDER_DELAY_MS,
		isExperimental,
		primaryAction: "install-and-restart",
	};
}

function createUpdateErrorToastPayload(
	version: string,
	error: unknown,
	isExperimental = getCurrentToastExperimentalFlag(version),
): UpdateToastPayload {
	return {
		version,
		phase: "error",
		detail: nativeT("downloadError", { error: String(error) }),
		delayMs: UPDATE_REMINDER_DELAY_MS,
		isExperimental,
		primaryAction: "install-and-restart",
	};
}

function getReminderPayload(): UpdateToastPayload | null {
	if (pendingDownloadedVersion) {
		return createDownloadedUpdateToastPayload(pendingDownloadedVersion);
	}

	if (availableVersion && !downloadInProgress) {
		return createAvailableUpdateToastPayload(availableVersion);
	}

	return null;
}

function clearVisibleUpdateToast(sendToRenderer?: UpdateToastSender) {
	emitUpdateToastState(sendToRenderer, null);
}

export function getCurrentUpdateToastPayload() {
	return currentToastPayload;
}

export function showUpdateNotificationOnOpen(
	getMainWindow: () => BrowserWindow | null,
	sendToRenderer: UpdateToastSender,
) {
	if (reminderDueAt > Date.now()) return false;
	if (downloadInProgress) return false;
	const payload = currentToastPayload ?? getReminderPayload();
	if (!payload || (payload.phase !== "available" && payload.phase !== "ready")) return false;
	clearDeferredReminderTimer();
	if (payload.phase === "available" && getAutomaticUpdateDownloadsEnabled()) {
		void downloadAvailableUpdate(sendToRenderer);
		return true;
	}
	if (!emitUpdateToastState(sendToRenderer, payload)) {
		if (payload.phase === "ready") {
			void showDownloadedUpdateDialog(getMainWindow, payload.version, {
				isPreview: payload.isPreview,
			});
		} else {
			void showAvailableUpdateDialog(getMainWindow, payload.version, sendToRenderer, {
				isPreview: payload.isPreview,
			});
		}
	}
	return true;
}

export function getUpdaterLogPath() {
	return UPDATER_LOG_PATH;
}

export function getUpdateStatusSummary() {
	return updateStatusSummary;
}

function resetDevPreviewState(sendToRenderer?: UpdateToastSender) {
	clearDevPreviewProgressTimer();
	availableVersion = null;
	pendingDownloadedVersion = null;
	downloadInProgress = false;
	downloadToastDismissed = false;
	skippedVersion = null;
	clearVisibleUpdateToast(sendToRenderer);
}

function simulateDevPreviewDownload(sendToRenderer?: UpdateToastSender, onReady?: () => void) {
	availableVersion = DEV_UPDATE_PREVIEW_VERSION;
	pendingDownloadedVersion = null;
	downloadInProgress = true;
	downloadToastDismissed = false;
	clearDeferredReminderTimer();
	clearDevPreviewProgressTimer();

	let progressPercent = 0;
	emitUpdateToastState(sendToRenderer, {
		...createDownloadingUpdateToastPayload(DEV_UPDATE_PREVIEW_VERSION, {
			progressPercent,
			transferredBytes: 0,
			totalBytes: 20 * ONE_MEGABYTE,
			bytesPerSecond: 5 * ONE_MEGABYTE,
		}),
		isPreview: true,
	});

	devPreviewProgressTimer = setInterval(() => {
		progressPercent = Math.min(100, progressPercent + DEV_UPDATE_PREVIEW_PROGRESS_INCREMENT);

		if (progressPercent >= 100) {
			clearDevPreviewProgressTimer();
			downloadInProgress = false;
			pendingDownloadedVersion = DEV_UPDATE_PREVIEW_VERSION;
			emitUpdateToastState(sendToRenderer, {
				...createDownloadedUpdateToastPayload(DEV_UPDATE_PREVIEW_VERSION),
				isPreview: true,
				detail: nativeT("previewReady"),
			});
			onReady?.();
			return;
		}

		if (downloadToastDismissed) {
			return;
		}

		emitUpdateToastState(sendToRenderer, {
			...createDownloadingUpdateToastPayload(DEV_UPDATE_PREVIEW_VERSION, {
				progressPercent,
				transferredBytes: (progressPercent / 100) * 20 * ONE_MEGABYTE,
				totalBytes: 20 * ONE_MEGABYTE,
				bytesPerSecond: 5 * ONE_MEGABYTE,
			}),
			isPreview: true,
		});
	}, DEV_UPDATE_PREVIEW_PROGRESS_STEP_MS);

	return { success: true };
}

export function dismissUpdateToast(
	getMainWindow: () => BrowserWindow | null,
	sendToRenderer?: UpdateToastSender,
) {
	if (currentToastPayload?.isPreview) {
		resetDevPreviewState(sendToRenderer);
		return { success: true };
	}

	if (downloadInProgress || windowsPreparation) {
		deferWindowsRestart = true;
		downloadToastDismissed = true;
		clearVisibleUpdateToast(sendToRenderer);
		return { success: true };
	}

	if (currentToastPayload?.phase === "ready") {
		return deferUpdateReminder(getMainWindow, sendToRenderer, UPDATE_REMINDER_DELAY_MS);
	}

	if (currentToastPayload?.phase === "available" || currentToastPayload?.phase === "error") {
		return deferUpdateReminder(getMainWindow, sendToRenderer, UPDATE_REMINDER_DELAY_MS);
	}

	clearVisibleUpdateToast(sendToRenderer);
	return { success: true };
}

export function installDownloadedUpdateNow(sendToRenderer?: UpdateToastSender) {
	if (process.windowsStore) return { success: false, message: nativeT("updatesDisabled") };
	if (currentToastPayload?.isPreview) {
		resetDevPreviewState(sendToRenderer);
		return { success: true };
	}

	if (!pendingDownloadedVersion) return { success: false, message: nativeT("noDownloadReady") };
	if (!canInstallUpdate())
		return {
			success: false,
			code: "restart-blocked" as const,
			message: nativeT("restartBlocked"),
		};
	if (macInstallVersion)
		return macInstallVersion === pendingDownloadedVersion
			? { success: true }
			: { success: false, message: nativeT("preparingUpdate") };
	if (process.platform === "darwin" && !beginMacUpdate())
		return {
			success: false,
			code: "restart-blocked" as const,
			message: nativeT("closeOtherInstances"),
		};
	if (preparedWindowsUpdate) {
		try {
			preparedWindowsUpdate.activate();
		} catch (error) {
			writeUpdaterLog("Could not activate the prepared Windows update.", error);
			preparedWindowsUpdate.cancel();
			preparedWindowsUpdate = undefined;
			publishDownloadedUpdate(pendingDownloadedVersion, sendToRenderer);
			return { success: false, message: nativeT("updatePreparationFailed") };
		}
		preparedWindowsUpdate = undefined;
		writeUpdaterLog("Activating prepared Windows update and restarting.");
		app.quit();
		return { success: true };
	}
	clearDeferredReminderTimer();
	downloadToastDismissed = false;
	clearVisibleUpdateToast(sendToRenderer);
	setUpdateStatusSummary({ status: "ready", availableVersion: pendingDownloadedVersion });
	writeUpdaterLog("Installing downloaded update.");
	if (process.platform === "win32") {
		// The assisted NSIS installer needs both silent mode and an explicit relaunch.
		autoUpdater.quitAndInstall(true, true);
	} else {
		macInstallVersion = process.platform === "darwin" ? pendingDownloadedVersion : null;
		if (macInstallVersion) {
			// Feed checks also emit electron-updater errors. Only a native
			// failure can end the reservation while Squirrel fetches the bundle.
			nativeUpdater.once("before-quit-for-update", markUpdateQuit);
			nativeUpdater.once("error", cancelMacInstall);
		}
		try {
			if (macInstallVersion && stagedMacVersion !== macInstallVersion) {
				// MacUpdater.quitAndInstall before staging leaves a persistent
				// download listener behind on error. Own this one attempt instead.
				nativeUpdater.once("update-downloaded", finishMacStaging);
				nativeUpdater.once("update-not-available", cancelMacInstall);
				nativeUpdater.checkForUpdates();
			} else {
				autoUpdater.quitAndInstall();
			}
		} catch (error) {
			cancelMacInstall();
			throw error;
		}
	}
	return { success: true };
}

function cancelWindowsPreparation() {
	stopPreparedRestartTimer();
	windowsPreparation?.abort();
	preparedWindowsUpdate?.cancel();
	preparedWindowsUpdate = undefined;
	downloadedWindowsInstaller = undefined;
}

function stopPreparedRestartTimer() {
	clearInterval(preparedRestartTimer);
	preparedRestartTimer = undefined;
}

function restartPreparedUpdateWhenSafe(sendToRenderer?: UpdateToastSender) {
	stopPreparedRestartTimer();
	preparedRestartTimer = setInterval(() => {
		if (deferWindowsRestart || !preparedWindowsUpdate?.isReady()) {
			stopPreparedRestartTimer();
		} else if (canInstallUpdate()) {
			stopPreparedRestartTimer();
			installDownloadedUpdateNow(sendToRenderer);
		}
	}, 500);
	preparedRestartTimer.unref();
}

function publishDownloadedUpdate(version: string, sendToRenderer?: UpdateToastSender) {
	setUpdateStatusSummary({
		status: "ready",
		availableVersion: version,
		detail: nativeT("versionReady", { version }),
	});
	return emitUpdateToastState(sendToRenderer, createDownloadedUpdateToastPayload(version));
}

export async function requestUpdateRestart(
	sendToRenderer?: UpdateToastSender,
	afterDownload = false,
): Promise<UpdateActionResult> {
	const version = pendingDownloadedVersion;
	const installer = downloadedWindowsInstaller;
	if (process.platform !== "win32" || !installer || !version || currentToastPayload?.isPreview) {
		if (afterDownload && version) {
			publishDownloadedUpdate(version, sendToRenderer);
			return { success: true };
		}
		return installDownloadedUpdateNow(sendToRenderer);
	}
	if (windowsPreparation) return { success: true };
	if (!afterDownload) deferWindowsRestart = false;
	if (preparedWindowsUpdate?.isReady()) return installDownloadedUpdateNow(sendToRenderer);
	preparedWindowsUpdate?.cancel();
	preparedWindowsUpdate = undefined;
	const controller = new AbortController();
	windowsPreparation = controller;
	try {
		if (!(await supportsWindowsUpdateStaging(installer))) {
			controller.signal.throwIfAborted();
			if (!afterDownload) return installDownloadedUpdateNow(sendToRenderer);
			if (!publishDownloadedUpdate(version, sendToRenderer) && updaterWindow) {
				void showDownloadedUpdateDialog(updaterWindow, version);
			}
			return { success: true };
		}
		controller.signal.throwIfAborted();
		const detail = nativeT("preparingUpdate");
		setUpdateStatusSummary({
			status: "downloading",
			preparing: true,
			progressPercent: undefined,
			detail,
		});
		emitUpdateToastState(sendToRenderer, {
			...createDownloadingUpdateToastPayload(version),
			preparing: true,
			detail,
		});
		writeUpdaterLog(`Preparing Windows update ${version} while Recordly is running.`);
		preparedWindowsUpdate = await prepareWindowsUpdate(
			installer,
			path.dirname(process.execPath),
			controller.signal,
		);
		writeUpdaterLog(`Windows update ${version} is prepared.`);
		if (!deferWindowsRestart && canInstallUpdate()) {
			return installDownloadedUpdateNow(sendToRenderer);
		}
		if (!deferWindowsRestart) restartPreparedUpdateWhenSafe(sendToRenderer);
		if (!publishDownloadedUpdate(version, sendToRenderer) && updaterWindow) {
			void showDownloadedUpdateDialog(updaterWindow, version);
		}
		return { success: true };
	} catch (error) {
		if (controller.signal.aborted) return { success: true };
		if (error instanceof WindowsStagingUnavailable) {
			writeUpdaterLog("Staging unavailable for the current Windows install mode.");
			downloadedWindowsInstaller = undefined;
			if (!afterDownload) return installDownloadedUpdateNow(sendToRenderer);
			if (!publishDownloadedUpdate(version, sendToRenderer) && updaterWindow) {
				void showDownloadedUpdateDialog(updaterWindow, version);
			}
			return { success: true };
		}
		writeUpdaterLog("Windows update preparation failed.", error);
		downloadedWindowsInstaller = undefined;
		publishDownloadedUpdate(version, sendToRenderer);
		return { success: false, message: nativeT("updatePreparationFailed") };
	} finally {
		if (windowsPreparation === controller) windowsPreparation = undefined;
	}
}

export async function downloadAvailableUpdate(
	sendToRenderer?: UpdateToastSender,
	options?: {
		installAfterDownload?: boolean;
		canInstall?: () => boolean;
		prepareWindows?: boolean;
	},
): Promise<UpdateActionResult> {
	if (process.windowsStore) {
		return { success: false, message: nativeT("updatesDisabled") };
	}
	if (currentToastPayload?.isPreview) {
		return simulateDevPreviewDownload(sendToRenderer, () => {
			if (options?.installAfterDownload && options.canInstall?.()) {
				installDownloadedUpdateNow(sendToRenderer);
			}
		});
	}

	if (!availableVersion) {
		return { success: false, message: nativeT("noDownloadReady") };
	}

	if (pendingDownloadedVersion === availableVersion) {
		return { success: false, message: nativeT("alreadyDownloaded") };
	}

	if (downloadInProgress) {
		return { success: false, message: nativeT("alreadyDownloading") };
	}

	clearDeferredReminderTimer();
	const downloadVersion = availableVersion;
	if (options?.prepareWindows && process.platform === "win32") {
		stageDuringDownload = downloadVersion;
		deferWindowsRestart = false;
	}
	downloadInProgress = true;
	downloadToastDismissed = false;
	setUpdateStatusSummary({
		status: "downloading",
		availableVersion,
		progressPercent: 0,
		detail: nativeT("downloadingVersion", { version: availableVersion ?? "" }),
	});
	emitUpdateToastState(
		sendToRenderer,
		createDownloadingUpdateToastPayload(availableVersion, {
			progressPercent: 0,
			transferredBytes: 0,
		}),
	);
	writeUpdaterLog(`Starting update download for ${availableVersion}.`);

	try {
		await autoUpdater.downloadUpdate();
		writeUpdaterLog(`Update download requested for ${availableVersion}.`);
		if (
			pendingDownloadedVersion === downloadVersion &&
			stageDuringDownload === downloadVersion
		) {
			return await requestUpdateRestart(sendToRenderer, true);
		}
		if (
			pendingDownloadedVersion === downloadVersion &&
			options?.installAfterDownload &&
			options.canInstall?.()
		) {
			installDownloadedUpdateNow(sendToRenderer);
		}
		return { success: true };
	} catch (error) {
		downloadInProgress = false;
		if (availableVersion !== downloadVersion) return { success: false };
		setUpdateStatusSummary({
			status: "error",
			availableVersion,
			detail: String(error),
		});
		writeUpdaterLog(`Update download failed for ${availableVersion}.`, error);
		emitUpdateToastState(
			sendToRenderer,
			createUpdateErrorToastPayload(availableVersion, error),
		);
		return { success: false, message: String(error) };
	} finally {
		if (stageDuringDownload === downloadVersion) stageDuringDownload = null;
		downloadInProgress = false;
		recheckChangedChannel();
	}
}

export function deferUpdateReminder(
	getMainWindow: () => BrowserWindow | null,
	sendToRenderer?: UpdateToastSender,
	delayMs = UPDATE_REMINDER_DELAY_MS,
) {
	const payload = getReminderPayload();
	if (!payload) {
		return { success: false, message: nativeT("noReminderReady") };
	}
	deferWindowsRestart = true;
	stopPreparedRestartTimer();

	clearDeferredReminderTimer();
	clearVisibleUpdateToast(sendToRenderer);
	reminderDueAt = Date.now() + delayMs;
	deferredReminderTimer = setTimeout(() => {
		deferredReminderTimer = null;
		reminderDueAt = 0;
		const nextPayload = getReminderPayload();
		if (!nextPayload) {
			return;
		}
		if (nextPayload.phase === "available" && getAutomaticUpdateDownloadsEnabled()) {
			void downloadAvailableUpdate(sendToRenderer);
			return;
		}

		if (sendToRenderer && emitUpdateToastState(sendToRenderer, nextPayload)) {
			return;
		}

		if (nextPayload.phase === "ready") {
			void showDownloadedUpdateDialog(getMainWindow, nextPayload.version);
			return;
		}

		void showAvailableUpdateDialog(getMainWindow, nextPayload.version, sendToRenderer);
	}, delayMs);

	return { success: true };
}

export function skipAvailableUpdateVersion(sendToRenderer?: UpdateToastSender) {
	const versionToSkip = pendingDownloadedVersion ?? availableVersion;
	if (!versionToSkip) {
		return { success: false, message: nativeT("noSkipAvailable") };
	}

	skippedVersion = versionToSkip;
	if (pendingDownloadedVersion === versionToSkip) {
		cancelWindowsPreparation();
		pendingDownloadedVersion = null;
	}
	if (availableVersion === versionToSkip) {
		availableVersion = null;
	}
	downloadInProgress = false;
	downloadToastDismissed = false;
	clearDeferredReminderTimer();
	clearVisibleUpdateToast(sendToRenderer);

	return { success: true };
}

export function previewUpdateToast(sendToRenderer: UpdateToastSender) {
	clearDeferredReminderTimer();
	clearDevPreviewProgressTimer();
	availableVersion = DEV_UPDATE_PREVIEW_VERSION;
	pendingDownloadedVersion = null;
	downloadInProgress = false;
	downloadToastDismissed = false;
	currentToastPayload = {
		version: DEV_UPDATE_PREVIEW_VERSION,
		phase: "available",
		detail: DEV_UPDATE_PREVIEW_IS_EXPERIMENTAL
			? nativeT("experimentalDescription")
			: nativeT("previewToast"),
		delayMs: UPDATE_REMINDER_DELAY_MS,
		isPreview: true,
		isExperimental: DEV_UPDATE_PREVIEW_IS_EXPERIMENTAL,
	};
	if (getAutomaticUpdateDownloadsEnabled()) simulateDevPreviewDownload(sendToRenderer);
	else emitUpdateToastState(sendToRenderer, currentToastPayload);
	return true;
}

async function showAvailableUpdateDialog(
	getMainWindow: () => BrowserWindow | null,
	version: string,
	sendToRenderer?: UpdateToastSender,
	options?: { isPreview?: boolean; isExperimental?: boolean },
) {
	const isPreview = Boolean(options?.isPreview);
	const isExperimental = options?.isExperimental ?? isExperimentalVersion(version);
	const result = await showMessageBox(getMainWindow, {
		type: "info",
		title: isExperimental ? nativeT("experimentalAvailable") : nativeT("updateAvailable"),
		message: nativeT(isExperimental ? "experimentalVersionAvailable" : "versionAvailable", {
			version,
		}),
		detail: isPreview
			? nativeT("previewDetail")
			: isExperimental
				? nativeT("experimentalDescription")
				: nativeT("installOrLater"),
		buttons: [
			nativeT(
				!isPreview && process.platform === "win32" ? "updateAndRestart" : "downloadUpdate",
			),
			nativeT("later"),
		],
		defaultId: 0,
		cancelId: 1,
		noLink: true,
	});

	if (result.response === 0) {
		if (isPreview) {
			await showMessageBox(getMainWindow, {
				type: "info",
				title: nativeT("previewOnly"),
				message: nativeT("noUpdateInstalled"),
				detail: nativeT("previewPrompt"),
			});
			return;
		}

		const download = await downloadAvailableUpdate(sendToRenderer, { prepareWindows: true });
		if (!download.success && download.message) {
			void showUpdateErrorDialog(getMainWindow, version, download.message);
		}
		return;
	}

	if (isPreview) {
		return;
	}

	deferUpdateReminder(getMainWindow, sendToRenderer, UPDATE_REMINDER_DELAY_MS);
}

async function showDownloadedUpdateDialog(
	getMainWindow: () => BrowserWindow | null,
	version: string,
	options?: { isPreview?: boolean },
) {
	const isPreview = Boolean(options?.isPreview);
	const result = await showMessageBox(getMainWindow, {
		type: "info",
		title: nativeT("updateReady"),
		message: isPreview
			? nativeT("versionReady", { version: version ?? "" })
			: nativeT("versionDownloaded", { version: version ?? "" }),
		detail: isPreview ? nativeT("previewDetail") : nativeT("updateReadyDetail"),
		buttons: [nativeT("installRestart"), nativeT("later")],
		defaultId: 0,
		cancelId: 1,
		noLink: true,
	});

	if (result.response === 0) {
		if (isPreview) {
			await showMessageBox(getMainWindow, {
				type: "info",
				title: nativeT("previewOnly"),
				message: nativeT("noUpdateInstalled"),
				detail: nativeT("previewPrompt"),
			});
			return;
		}

		clearDeferredReminderTimer();
		setImmediate(async () => {
			const result = await requestUpdateRestart();
			if (!result.success) {
				void showMessageBox(getMainWindow, {
					type: "info",
					title: nativeT("updateReady"),
					message: result.message ?? nativeT("restartBlocked"),
				});
			}
		});
		return;
	}

	if (result.response === 1) {
		if (isPreview) {
			return;
		}

		deferUpdateReminder(getMainWindow, updaterSender, UPDATE_REMINDER_DELAY_MS);
	}
}

export function previewNativeUpdateDialog(getMainWindow: () => BrowserWindow | null) {
	return showAvailableUpdateDialog(getMainWindow, DEV_UPDATE_PREVIEW_VERSION, undefined, {
		isPreview: true,
		isExperimental: DEV_UPDATE_PREVIEW_IS_EXPERIMENTAL,
	});
}

async function showUpdateErrorDialog(
	getMainWindow: () => BrowserWindow | null,
	version: string,
	error: unknown,
) {
	await showMessageBox(getMainWindow, {
		type: "error",
		title: nativeT("updateFailed"),
		message: nativeT("versionFailed", { version: version ?? "" }),
		detail: String(error),
		buttons: ["OK"],
		defaultId: 0,
		noLink: true,
	});
}

// The tray and Help menu have no inline status, and a hidden renderer can
// accept a toast without displaying it. Give these checks a native result.
export async function checkForUpdatesFromMenu(getMainWindow: () => BrowserWindow | null) {
	if (menuCheckInProgress) return;
	menuCheckInProgress = true;
	try {
		await checkForAppUpdates(getMainWindow, { manual: true });
		if (!canUseAutoUpdates()) return;
		const { status, detail, availableVersion: version } = getUpdateStatusSummary();
		if (status === "ready" && version) {
			await showDownloadedUpdateDialog(getMainWindow, version);
		} else if (status === "available" && version) {
			await showAvailableUpdateDialog(getMainWindow, version, updaterSender);
		} else if (status === "error") {
			await showMessageBox(getMainWindow, {
				type: "error",
				message: nativeT("updateFailed"),
				detail,
			});
		} else if (detail) {
			await showMessageBox(getMainWindow, { type: "info", message: detail });
		}
	} finally {
		menuCheckInProgress = false;
	}
}

export async function checkForAppUpdates(
	getMainWindow: () => BrowserWindow | null,
	options?: { manual?: boolean },
) {
	if (process.windowsStore) {
		if (options?.manual) await shell.openExternal("ms-windows-store://downloadsandupdates");
		return;
	}
	if (!canUseAutoUpdates()) {
		writeUpdaterLog(
			`Skipped update check because auto-updates are unavailable. packaged=${app.isPackaged} mas=${process.mas ? "yes" : "no"} disabled=${AUTO_UPDATES_DISABLED ? "yes" : "no"}`,
		);
		if (options?.manual) {
			await showMessageBox(getMainWindow, {
				type: "info",
				title: nativeT("updatesDisabled"),
				message: nativeT("packagedOnly"),
				detail: app.isPackaged ? nativeT("disabledBuild") : nativeT("devMetadata"),
			});
		}
		return;
	}

	if (options?.manual) skippedVersion = null;
	if (updateCheckInProgress) return updateCheckInProgress;
	if (downloadInProgress || pendingDownloadedVersion) {
		writeUpdaterLog("Skipped update check because a previous check is still running.");
		return;
	}

	// Keep menu callers joined until the result belongs to the selected channel.
	updateCheckInProgress = (async () => {
		await runUpdateCheck(Boolean(options?.manual));
		while (channelRecheckRequested && !downloadInProgress && !pendingDownloadedVersion) {
			await new Promise<void>((resolve) => setImmediate(resolve));
			if (downloadInProgress || pendingDownloadedVersion) break;
			channelRecheckRequested = false;
			await runUpdateCheck(Boolean(options?.manual));
		}
	})();
	try {
		await updateCheckInProgress;
	} finally {
		updateCheckInProgress = undefined;
		recheckChangedChannel();
	}
}

async function runUpdateCheck(manual: boolean) {
	const experimental = applyExperimentalUpdatesPreference();
	setUpdateStatusSummary({ status: "checking", detail: nativeT("checkingUpdates") });
	writeUpdaterLog(`Starting ${manual ? "manual" : "automatic"} update check.`);

	try {
		if (!UPDATE_FEED_URL_OVERRIDE || isOfficialRelease()) {
			const { channel } = getUpdateChannelConfiguration(experimental, isOfficialRelease());
			const feed = await findReleaseUpdateFeed(process.platform, process.arch, channel);
			if (channelRecheckRequested) {
				return;
			}
			if (!feed) {
				markAppUpToDate(updaterSender);
				return;
			}
			autoUpdater.channel = feed.channel;
			autoUpdater.allowDowngrade = false;
			autoUpdater.setFeedURL({
				provider: "generic",
				url: feed.url,
				useMultipleRangeRequest: false,
			});
		}
		await autoUpdater.checkForUpdates();
		writeUpdaterLog("Update check request completed.");
	} catch (error) {
		setUpdateStatusSummary({
			status: "error",
			availableVersion,
			detail: String(error),
		});
		writeUpdaterLog("Update check failed.", error);
		console.error("Auto-update check failed:", error);
	}
}

function markAppUpToDate(sendToRenderer?: UpdateToastSender) {
	writeUpdaterLog("No update available.");
	availableVersion = null;
	cancelWindowsPreparation();
	pendingDownloadedVersion = null;
	downloadInProgress = false;
	downloadToastDismissed = false;
	setUpdateStatusSummary({
		status: "up-to-date",
		availableVersion: null,
		detail: nativeT("upToDate", { version: app.getVersion() ?? "" }),
	});
	clearVisibleUpdateToast(sendToRenderer);
}

export function setupAutoUpdates(
	getMainWindow: () => BrowserWindow | null,
	sendToRenderer: UpdateToastSender,
	canInstall: () => boolean = () => false,
) {
	if (updaterInitialized) {
		return;
	}

	if (!canUseAutoUpdates()) {
		setUpdateStatusSummary({ status: "idle", availableVersion: null, detail: undefined });
		return;
	}

	updaterInitialized = true;
	canInstallUpdate = canInstall;
	updaterWindow = getMainWindow;
	updaterSender = sendToRenderer;
	configureUpdateFeed();
	applyExperimentalUpdatesPreference();
	autoUpdater.autoDownload = false;
	autoUpdater.autoInstallOnAppQuit = false;
	writeUpdaterLog(`Updater initialized. logPath=${UPDATER_LOG_PATH}`);

	autoUpdater.on("checking-for-update", () => {
		setUpdateStatusSummary({
			status: "checking",
			availableVersion: null,
			detail: nativeT("checkingUpdates"),
		});
		writeUpdaterLog("electron-updater emitted checking-for-update.");
	});

	autoUpdater.on("update-available", (info) => {
		writeUpdaterLog(`Update available: version=${info.version}`);
		if (isExperimentalVersion(info.version) && !getExperimentalUpdatesEnabled()) {
			setUpdateStatusSummary({ status: "idle", availableVersion: null, detail: undefined });
			return;
		}
		if (downloadInProgress || pendingDownloadedVersion) {
			return;
		}
		availableVersion = info.version;
		pendingDownloadedVersion = null;
		downloadInProgress = false;
		downloadToastDismissed = false;
		setUpdateStatusSummary({
			status: "available",
			availableVersion: info.version,
			detail: nativeT("versionAvailable", { version: info.version ?? "" }),
		});
		if (skippedVersion === info.version) {
			return;
		}

		if (getAutomaticUpdateDownloadsEnabled()) {
			void downloadAvailableUpdate(sendToRenderer);
		} else if (
			!menuCheckInProgress &&
			!emitUpdateToastState(sendToRenderer, createAvailableUpdateToastPayload(info.version))
		) {
			void showAvailableUpdateDialog(getMainWindow, info.version, sendToRenderer);
		}
	});

	autoUpdater.on("update-not-available", () => {
		markAppUpToDate(sendToRenderer);
	});

	autoUpdater.on("download-progress", (progress) => {
		if (!availableVersion) {
			return;
		}

		downloadInProgress = true;
		setUpdateStatusSummary({
			status: "downloading",
			availableVersion,
			progressPercent: Math.max(0, Math.min(100, progress.percent)),
			detail: nativeT("downloadingVersion", { version: availableVersion ?? "" }),
		});
		writeUpdaterLog(
			`Download progress for ${availableVersion}: ${progress.percent.toFixed(1)}%`,
		);
		if (downloadToastDismissed) {
			return;
		}

		emitUpdateToastState(
			sendToRenderer,
			createDownloadingUpdateToastPayload(availableVersion, {
				progressPercent: progress.percent,
				transferredBytes: progress.transferred,
				totalBytes: progress.total,
				bytesPerSecond: progress.bytesPerSecond,
			}),
		);
	});

	autoUpdater.on("error", (error) => {
		if (channelRecheckRequested && !availableVersion) {
			writeUpdaterLog("Ignored error from an update invalidated by a channel change.", error);
			return;
		}
		setUpdateStatusSummary({
			status: "error",
			availableVersion,
			detail: String(error),
		});
		writeUpdaterLog("electron-updater emitted error.", error);
		console.error("Auto-updater error:", error);
		if (downloadInProgress && availableVersion) {
			downloadInProgress = false;
			downloadToastDismissed = false;
			const shownInRenderer = emitUpdateToastState(
				sendToRenderer,
				createUpdateErrorToastPayload(availableVersion, error),
			);
			if (!shownInRenderer) {
				void showUpdateErrorDialog(getMainWindow, availableVersion, error);
			}
		}
	});

	autoUpdater.on("update-downloaded", (info) => {
		writeUpdaterLog(`Update downloaded: version=${info.version}`);
		downloadInProgress = false;
		downloadToastDismissed = false;
		if (isExperimentalVersion(info.version) && !getExperimentalUpdatesEnabled()) return;
		if (skippedVersion === info.version) {
			return;
		}
		availableVersion = info.version;
		pendingDownloadedVersion = info.version;
		downloadedWindowsInstaller = process.platform === "win32" ? info.downloadedFile : undefined;
		clearDeferredReminderTimer();

		if (
			stageDuringDownload === info.version ||
			publishDownloadedUpdate(info.version, sendToRenderer)
		) {
			return;
		}

		void showDownloadedUpdateDialog(getMainWindow, info.version);
	});

	initialCheckTimer = setTimeout(() => {
		initialCheckTimer = null;
		void checkForAppUpdates(getMainWindow);
	}, INITIAL_UPDATE_CHECK_DELAY_MS);
	periodicCheckTimer = setInterval(() => {
		void checkForAppUpdates(getMainWindow);
	}, UPDATE_CHECK_INTERVAL_MS);

	app.on("before-quit", () => {
		cancelWindowsPreparation();
		clearDeferredReminderTimer();
		clearDevPreviewProgressTimer();
		if (initialCheckTimer) {
			clearTimeout(initialCheckTimer);
			initialCheckTimer = null;
		}
		if (periodicCheckTimer) {
			clearInterval(periodicCheckTimer);
			periodicCheckTimer = null;
		}
	});
}
