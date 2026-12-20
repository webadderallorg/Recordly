import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	settings: new Map<string, unknown>(),
	canInstall: vi.fn(() => true),
	beginMacUpdate: vi.fn(() => true),
	cancelMacUpdate: vi.fn(),
	download: vi.fn(async () => []),
	check: vi.fn(async () => null),
	setFeedURL: vi.fn(),
	install: vi.fn(),
	quit: vi.fn(),
	canStage: vi.fn(async () => true),
	prepare: vi.fn<() => Promise<{ isReady(): boolean; activate(): void; cancel(): void }>>(),
	activate: vi.fn(),
	cancel: vi.fn(),
	dialog: vi.fn(async () => ({ response: 1 })),
	openExternal: vi.fn(async () => undefined),
	packagedRelease: { official: false, hasUpdateFeed: true },
}));
vi.mock("electron", () => ({
	autoUpdater: Object.assign(new EventEmitter(), { checkForUpdates: vi.fn() }),
	app: { getVersion: () => "1.4.0", isPackaged: true, on: vi.fn(), quit: mocks.quit },
	BrowserWindow: {},
	dialog: { showMessageBox: mocks.dialog },
	shell: { openExternal: mocks.openExternal },
}));
vi.mock("electron-updater", () => ({
	autoUpdater: Object.assign(new EventEmitter(), {
		downloadUpdate: mocks.download,
		checkForUpdates: mocks.check,
		setFeedURL: mocks.setFeedURL,
		quitAndInstall: mocks.install,
	}),
}));
vi.mock("node:fs", () => ({ default: { mkdirSync: vi.fn(), appendFileSync: vi.fn() } }));
vi.mock("./nativeI18n", () => ({
	nativeT: (key: string) => key,
	nativeNumber: (value: number) => new Intl.NumberFormat("en").format(value),
}));
vi.mock("./appPaths", () => ({
	beginMacUpdate: mocks.beginMacUpdate,
	cancelMacUpdate: mocks.cancelMacUpdate,
	USER_DATA_PATH: "/tmp/recordly-updater-test",
}));
vi.mock("./packagedRelease", () => ({
	readPackagedRelease: () => mocks.packagedRelease,
}));
vi.mock("./releaseVersions", () => ({
	findReleaseUpdateFeed: async (_platform: string, _arch: string, channel: string) => ({
		url: "https://github.com/webadderallorg/Recordly/releases/download/v2.0.0/",
		channel,
	}),
}));
vi.mock("./appSettingsStore", () => ({
	readAppSetting: (key: string) => mocks.settings.get(key) ?? null,
	writeAppSetting: vi.fn((key: string, value: unknown) => mocks.settings.set(key, value)),
}));
vi.mock("./windowsUpdateStaging", () => ({
	supportsWindowsUpdateStaging: mocks.canStage,
	prepareWindowsUpdate: mocks.prepare,
	WindowsStagingUnavailable: class extends Error {},
}));

describe("background updates", () => {
	const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
	const storeDescriptor = Object.getOwnPropertyDescriptor(process, "windowsStore");
	beforeEach(() => {
		Object.defineProperty(process, "windowsStore", { configurable: true, value: false });
		mocks.settings.clear();
		mocks.packagedRelease = { official: false, hasUpdateFeed: true };
		vi.resetModules();
		vi.clearAllMocks();
		mocks.canInstall.mockReturnValue(true);
		mocks.canStage.mockResolvedValue(true);
		mocks.prepare.mockReset().mockResolvedValue({
			isReady: () => true,
			activate: mocks.activate,
			cancel: mocks.cancel,
		});
		vi.useFakeTimers();
	});
	afterEach(() => {
		Object.defineProperty(process, "platform", platformDescriptor);
		if (storeDescriptor) Object.defineProperty(process, "windowsStore", storeDescriptor);
		else delete process.windowsStore;
		vi.clearAllTimers();
		vi.useRealTimers();
	});
	async function setup(automaticDownloads: boolean | null = true) {
		if (automaticDownloads !== null)
			mocks.settings.set("automaticUpdateDownloadsEnabled", automaticDownloads);
		const updater = await import("./updater");
		const { autoUpdater } = await import("electron-updater");
		autoUpdater.removeAllListeners();
		const { autoUpdater: native } = await import("electron");
		native.removeAllListeners();
		vi.mocked(native.checkForUpdates).mockImplementation(() => {
			native.emit("update-downloaded");
		});
		const send = vi.fn(() => true);
		updater.setupAutoUpdates(() => null, send, mocks.canInstall);
		return { updater, autoUpdater, send };
	}
	it("offers a download from the menu even when the renderer silently accepts notifications", async () => {
		const { updater, autoUpdater } = await setup(false);
		mocks.check.mockImplementationOnce(async () => {
			autoUpdater.emit("update-available", { version: "1.5.0" });
			return null;
		});
		mocks.dialog.mockResolvedValueOnce({ response: 0 });
		await updater.checkForUpdatesFromMenu(() => null);
		expect(mocks.dialog).toHaveBeenCalledOnce();
		expect(mocks.download).toHaveBeenCalledOnce();
	});

	it("joins a background check and shows one result for repeated menu clicks", async () => {
		const { updater, autoUpdater } = await setup(false);
		mocks.check.mockImplementationOnce(async () => {
			autoUpdater.emit("update-available", { version: "1.5.0" });
			return null;
		});
		await Promise.all([
			updater.checkForAppUpdates(() => null),
			updater.checkForUpdatesFromMenu(() => null),
			updater.checkForUpdatesFromMenu(() => null),
		]);
		expect(mocks.check).toHaveBeenCalledOnce();
		expect(mocks.dialog).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ title: "updateAvailable" }),
		);
		expect(mocks.download).not.toHaveBeenCalled();
	});

	it("reports a failed menu check", async () => {
		const { updater } = await setup(false);
		mocks.check.mockRejectedValueOnce(new Error("offline"));
		await updater.checkForUpdatesFromMenu(() => null);
		expect(mocks.dialog).toHaveBeenCalledWith(
			expect.objectContaining({ type: "error", detail: "Error: offline" }),
		);
	});

	it("reports a current installation only for a menu check", async () => {
		const { updater, autoUpdater } = await setup(false);
		for (let i = 0; i < 2; i++) {
			mocks.check.mockImplementationOnce(async () => {
				autoUpdater.emit("update-not-available");
				return null;
			});
		}
		await updater.checkForAppUpdates(() => null, { manual: true });
		expect(mocks.dialog).not.toHaveBeenCalled();
		await updater.checkForUpdatesFromMenu(() => null);
		expect(mocks.dialog).toHaveBeenCalledWith(expect.objectContaining({ message: "upToDate" }));
	});

	it("offers a dismissed download for restart from the menu without checking again", async () => {
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		updater.dismissUpdateToast(() => null, send);
		await updater.checkForUpdatesFromMenu(() => null);
		expect(mocks.dialog).toHaveBeenCalledWith(
			expect.objectContaining({ title: "updateReady" }),
		);
		expect(mocks.check).not.toHaveBeenCalled();
		expect(mocks.install).not.toHaveBeenCalled();
	});

	it("does not check for updates in a self-built package without a feed", async () => {
		mocks.packagedRelease = { official: false, hasUpdateFeed: false };
		const { updater } = await setup();
		await updater.checkForAppUpdates(() => null, { manual: true });
		await vi.advanceTimersByTimeAsync(1500);
		expect(updater.isAutoUpdateFeatureEnabled()).toBe(false);
		expect(mocks.check).not.toHaveBeenCalled();
	});
	it("uses the shared stable channel for official builds even with a saved beta preference", async () => {
		mocks.packagedRelease = { official: true, hasUpdateFeed: true };
		mocks.settings.set("experimentalUpdatesEnabled", true);
		const { updater, autoUpdater } = await setup();
		await updater.checkForAppUpdates(() => null, { manual: true });
		expect(autoUpdater.channel).toBe("latest");
		expect(autoUpdater.allowPrerelease).toBe(false);
		expect(updater.setExperimentalUpdatesEnabled(true)).toBe(false);
		expect(mocks.check).toHaveBeenCalledOnce();
	});
	it("downloads silently on discovery and waits for an explicit restart to install", async () => {
		const { updater, autoUpdater, send } = await setup();
		autoUpdater.emit("update-available", { version: "1.5.0" });
		expect(
			send.mock.calls.some(
				(call) =>
					(call as unknown[])[1] &&
					((call as unknown[])[1] as { phase: string }).phase === "available",
			),
		).toBe(false);
		expect(mocks.dialog).not.toHaveBeenCalled();
		expect(mocks.download).toHaveBeenCalledTimes(1);
		expect(updater.getUpdateStatusSummary().status).toBe("downloading");
		autoUpdater.emit("download-progress", {
			percent: 50,
			transferred: 50,
			total: 100,
			bytesPerSecond: 10,
		});
		expect(updater.getCurrentUpdateToastPayload()).toMatchObject({
			phase: "downloading",
			progressPercent: 50,
		});
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.install).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		updater.installDownloadedUpdateNow(send);
		expect(mocks.install).toHaveBeenCalledTimes(1);
	});
	it.each([
		{ platform: "win32", installerArgs: [true, true] },
		{ platform: "darwin", installerArgs: [] },
		{ platform: "linux", installerArgs: [] },
	])("uses the expected install and restart mode on $platform", async ({
		platform,
		installerArgs,
	}) => {
		Object.defineProperty(process, "platform", { value: platform });
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });

		expect(updater.installDownloadedUpdateNow(send)).toEqual({ success: true });
		expect(mocks.install).toHaveBeenCalledExactlyOnceWith(...installerArgs);
	});
	it("waits for other Mac instances to quit before replacing the app bundle", async () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		const { autoUpdater: native } = await import("electron");
		vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {});
		mocks.beginMacUpdate.mockReturnValueOnce(false);
		expect(await updater.requestUpdateRestart(send)).toMatchObject({
			success: false,
			message: "closeOtherInstances",
		});
		expect(mocks.install).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		expect(await updater.requestUpdateRestart(send)).toEqual({ success: true });
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		autoUpdater.emit("error", new Error("unrelated feed error"));
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		native.emit("error", new Error("native handoff failed"));
		expect(mocks.cancelMacUpdate).toHaveBeenCalledOnce();
		native.emit("update-downloaded");
		expect(mocks.install).not.toHaveBeenCalled();
		await updater.requestUpdateRestart(send);
		expect(mocks.install).toHaveBeenCalledOnce();
	});
	it("defers a staged Mac restart when the editor becomes busy during the fetch", async () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const { updater, autoUpdater, send } = await setup(false);
		const { autoUpdater: native } = await import("electron");
		vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {});
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		await updater.requestUpdateRestart(send);
		mocks.canInstall.mockReturnValue(false);
		native.emit("update-downloaded");
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		mocks.canInstall.mockReturnValue(true);
		await updater.requestUpdateRestart(send);
		expect(native.checkForUpdates).toHaveBeenCalledOnce();
		expect(mocks.install).toHaveBeenCalledOnce();
	});
	it("rechecks peers at native completion and stages a new version after a skip", async () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const { updater, autoUpdater, send } = await setup(false);
		const { autoUpdater: native } = await import("electron");
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		mocks.beginMacUpdate.mockReturnValueOnce(true).mockReturnValueOnce(false);
		await updater.requestUpdateRestart(send);
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		updater.skipAvailableUpdateVersion(send);
		autoUpdater.emit("update-downloaded", { version: "1.6.0" });
		vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {});
		await updater.requestUpdateRestart(send);
		expect(native.checkForUpdates).toHaveBeenCalledTimes(2);
		expect(mocks.install).not.toHaveBeenCalled();
		native.emit("update-downloaded");
		expect(mocks.install).toHaveBeenCalledOnce();
	});
	it("does not restart for a version skipped during native staging", async () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const { updater, autoUpdater, send } = await setup(false);
		const { autoUpdater: native } = await import("electron");
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {});
		await updater.requestUpdateRestart(send);
		updater.skipAvailableUpdateVersion(send);
		native.emit("update-downloaded");
		expect(mocks.install).not.toHaveBeenCalled();
	});
	it("keeps the staged Mac update reserved while allowing a cancelled quit to retry", async () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const { updater, autoUpdater, send } = await setup(false);
		const { autoUpdater: native } = await import("electron");
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		await updater.requestUpdateRestart(send);
		updater.cancelUpdateRestart();
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		native.emit("before-quit-for-update");
		updater.cancelUpdateRestart();
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		await updater.requestUpdateRestart(send);
		expect(mocks.install).toHaveBeenCalledTimes(2);
		native.emit("error", new Error("retry failed"));
		expect(mocks.cancelMacUpdate).not.toHaveBeenCalled();
	});
	it("prepares Windows updates before asking Recordly to quit", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		mocks.download.mockImplementationOnce(async () => {
			autoUpdater.emit("update-downloaded", {
				version: "1.5.0",
				downloadedFile: "setup.exe",
			});
			return [];
		});
		const prepared = { isReady: () => true, activate: mocks.activate, cancel: mocks.cancel };
		let finishPreparation!: () => void;
		mocks.prepare.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishPreparation = () => resolve(prepared);
				}),
		);
		const update = updater.downloadAvailableUpdate(send, { prepareWindows: true });
		await vi.advanceTimersByTimeAsync(0);
		expect(updater.getUpdateStatusSummary()).toMatchObject({ preparing: true });
		expect(mocks.quit).not.toHaveBeenCalled();
		finishPreparation();
		await expect(update).resolves.toEqual({ success: true });
		expect(mocks.activate).toHaveBeenCalledTimes(1);
		expect(mocks.quit).toHaveBeenCalledTimes(1);
		expect(mocks.install).not.toHaveBeenCalled();
	});
	it("restores the ready state and allows retry when Windows activation fails", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0", downloadedFile: "setup.exe" });
		mocks.activate.mockImplementationOnce(() => {
			throw new Error("Activation failed");
		});
		await expect(updater.requestUpdateRestart(send, true)).resolves.toMatchObject({
			success: false,
		});
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		expect(mocks.quit).not.toHaveBeenCalled();
		expect(mocks.cancel).toHaveBeenCalledTimes(1);
		await expect(updater.requestUpdateRestart(send)).resolves.toEqual({ success: true });
		expect(mocks.quit).toHaveBeenCalledTimes(1);
	});
	it("uses the silent Windows installer on the next restart after preparation fails", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0", downloadedFile: "setup.exe" });
		mocks.prepare.mockRejectedValueOnce(new Error("Preparation failed"));

		await expect(updater.requestUpdateRestart(send, true)).resolves.toEqual({
			success: false,
			message: "updatePreparationFailed",
		});
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.quit).not.toHaveBeenCalled();

		await expect(updater.requestUpdateRestart(send)).resolves.toEqual({ success: true });
		expect(mocks.prepare).toHaveBeenCalledTimes(1);
		expect(mocks.install).toHaveBeenCalledExactlyOnceWith(true, true);
	});
	it.each([false, true])("waits for a safe restart and respects Later (%s)", async (later) => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const { updater, autoUpdater, send } = await setup(false);
		mocks.canInstall.mockReturnValue(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0", downloadedFile: "setup.exe" });
		await updater.requestUpdateRestart(send);
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
		expect(mocks.quit).not.toHaveBeenCalled();
		if (later) updater.dismissUpdateToast(() => null, send);
		mocks.canInstall.mockReturnValue(true);
		await vi.advanceTimersByTimeAsync(500);
		if (later) {
			expect(mocks.quit).not.toHaveBeenCalled();
			await updater.requestUpdateRestart(send);
		}
		expect(mocks.activate).toHaveBeenCalledTimes(1);
		expect(mocks.quit).toHaveBeenCalledTimes(1);
	});
	it("leaves older Windows installers pending after a manual download", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const { updater, autoUpdater, send } = await setup(false);
		mocks.canStage.mockResolvedValue(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		mocks.download.mockImplementationOnce(async () => {
			autoUpdater.emit("update-downloaded", {
				version: "1.5.0",
				downloadedFile: "setup.exe",
			});
			return [];
		});
		await updater.downloadAvailableUpdate(send, { prepareWindows: true });
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.prepare).not.toHaveBeenCalled();
		await updater.requestUpdateRestart(send);
		expect(mocks.install).toHaveBeenCalledExactlyOnceWith(true, true);
	});
	it("keeps the downloaded update across subsequent checks and dismissal", async () => {
		const { updater, autoUpdater, send } = await setup();
		autoUpdater.emit("update-available", { version: "1.5.0" });
		await updater.checkForAppUpdates(() => null, { manual: true });
		expect(mocks.check).not.toHaveBeenCalled();
		updater.dismissUpdateToast(() => null, send);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		updater.dismissUpdateToast(() => null, send);
		await updater.checkForAppUpdates(() => null, { manual: true });
		expect(mocks.check).not.toHaveBeenCalled();
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		await vi.advanceTimersByTimeAsync(updater.UPDATE_REMINDER_DELAY_MS - 5 * 60 * 1000);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		expect(mocks.install).not.toHaveBeenCalled();
	});
	it("allows retry after a failed background download without requesting restart", async () => {
		const { updater, autoUpdater, send } = await setup();
		mocks.download.mockRejectedValueOnce(new Error("Network offline"));
		autoUpdater.emit("update-available", { version: "1.5.0" });
		await vi.advanceTimersByTimeAsync(0);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("error");
		await updater.downloadAvailableUpdate(send, { installAfterDownload: true });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.install).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
	});

	it.each([
		true,
		false,
	])("only auto-restarts a requested update when restart is safe (%s)", async (safe) => {
		const { updater, autoUpdater, send } = await setup();
		mocks.download.mockRejectedValueOnce(new Error("Network offline"));
		autoUpdater.emit("update-available", { version: "1.5.0" });
		await vi.advanceTimersByTimeAsync(0);
		let finish!: () => void;
		mocks.download.mockImplementationOnce(
			() =>
				new Promise<string[]>((resolve) => {
					finish = () => {
						autoUpdater.emit("update-downloaded", { version: "1.5.0" });
						resolve([]);
					};
				}),
		);
		const request = updater.downloadAvailableUpdate(send, {
			installAfterDownload: true,
			canInstall: () => safe,
		});
		expect(mocks.install).not.toHaveBeenCalled();
		finish();
		await request;
		expect(mocks.install).toHaveBeenCalledTimes(safe ? 1 : 0);
		if (!safe) expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
	});
	it("simulates an automatic restart without installing a real update", async () => {
		const { updater, send } = await setup();
		updater.previewUpdateToast(send);
		await updater.downloadAvailableUpdate(send, {
			installAfterDownload: true,
			canInstall: () => true,
		});
		await vi.advanceTimersByTimeAsync(1600);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		expect(mocks.install).not.toHaveBeenCalled();
	});

	it("checks for updates shortly after launching", async () => {
		await setup();
		await vi.advanceTimersByTimeAsync(1499);
		expect(mocks.check).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(mocks.check).toHaveBeenCalledOnce();
	});
	it("honors a ready update snooze when opening the app again", async () => {
		const { updater, autoUpdater, send } = await setup();
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		updater.deferUpdateReminder(() => null, send);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		expect(updater.showUpdateNotificationOnOpen(() => null, send)).toBe(false);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		await vi.advanceTimersByTimeAsync(updater.UPDATE_REMINDER_DELAY_MS);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		expect(mocks.download).toHaveBeenCalledOnce();
	});
	it("uses the native notification fallback when opening outside macOS", async () => {
		const { updater, autoUpdater } = await setup();
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		mocks.dialog.mockClear();
		expect(
			updater.showUpdateNotificationOnOpen(
				() => null,
				() => false,
			),
		).toBe(true);
		expect(mocks.dialog).toHaveBeenCalledOnce();
	});

	it("does not download a repeated available version twice", async () => {
		const { updater, autoUpdater } = await setup();
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-available", { version: "1.5.0" });
		expect(mocks.download).toHaveBeenCalledOnce();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("downloading");
	});
	it("previews a quiet download before presenting a restart notification", async () => {
		const { updater, send } = await setup();
		updater.previewUpdateToast(send);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("downloading");
		await vi.advanceTimersByTimeAsync(1600);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		expect(mocks.install).not.toHaveBeenCalled();
	});

	it("honors the snooze before retrying a deferred failed download", async () => {
		const { updater, autoUpdater, send } = await setup();
		mocks.download.mockRejectedValueOnce(new Error("Network offline"));
		autoUpdater.emit("update-available", { version: "1.5.0" });
		await vi.advanceTimersByTimeAsync(0);
		updater.dismissUpdateToast(() => null, send);
		send.mockClear();
		expect(updater.showUpdateNotificationOnOpen(() => null, send)).toBe(false);
		expect(mocks.download).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(updater.UPDATE_REMINDER_DELAY_MS);
		expect(mocks.download).toHaveBeenCalledTimes(2);
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("downloading");
		expect(mocks.dialog).not.toHaveBeenCalled();
	});

	it("defaults automatic downloads off without a saved preference", async () => {
		const { updater, autoUpdater } = await setup(null);
		expect(updater.getAutomaticUpdateDownloadsEnabled()).toBe(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		expect(mocks.download).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("available");
	});
	it("saves the choice across module reloads and starts an available download when enabled", async () => {
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		expect(updater.setAutomaticUpdateDownloadsEnabled(true, send)).toBe(true);
		expect(mocks.download).toHaveBeenCalledOnce();
		vi.resetModules();
		const reloaded = await import("./updater");
		expect(reloaded.getAutomaticUpdateDownloadsEnabled()).toBe(true);
		reloaded.setAutomaticUpdateDownloadsEnabled(false);
		expect(reloaded.getAutomaticUpdateDownloadsEnabled()).toBe(false);
	});
	it("does not automatically download after the preference is disabled", async () => {
		const { updater, autoUpdater } = await setup();
		updater.setAutomaticUpdateDownloadsEnabled(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		expect(mocks.download).not.toHaveBeenCalled();
		await updater.downloadAvailableUpdate();
		expect(mocks.download).toHaveBeenCalledOnce();
	});
	it("ignores restart before an update has downloaded", async () => {
		const { updater, send } = await setup();
		updater.installDownloadedUpdateNow(send);
		expect(mocks.install).not.toHaveBeenCalled();
	});
	it("leaves Store packages entirely under Store update control", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		Object.defineProperty(process, "windowsStore", { configurable: true, value: true });
		const { updater, autoUpdater, send } = await setup();
		expect(updater.isAutoUpdateFeatureEnabled()).toBe(false);
		expect(updater.setExperimentalUpdatesEnabled(true)).toBe(false);
		expect(updater.setAutomaticUpdateDownloadsEnabled(true)).toBe(false);
		expect(updater.getAutomaticUpdateDownloadsEnabled()).toBe(false);
		expect(updater.getExperimentalUpdatesEnabled()).toBe(false);
		const { writeAppSetting } = await import("./appSettingsStore");
		expect(writeAppSetting).not.toHaveBeenCalled();
		expect(autoUpdater.listenerCount("update-available")).toBe(0);
		autoUpdater.emit("update-available", { version: "9.0.0" });
		await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000);
		await updater.checkForAppUpdates(() => null);
		expect(await updater.downloadAvailableUpdate(send)).toMatchObject({ success: false });
		updater.installDownloadedUpdateNow(send);
		expect(mocks.download).not.toHaveBeenCalled();
		expect(mocks.check).not.toHaveBeenCalled();
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.openExternal).not.toHaveBeenCalled();
		await updater.checkForAppUpdates(() => null, { manual: true });
		expect(mocks.openExternal).toHaveBeenCalledWith("ms-windows-store://downloadsandupdates");
		expect(mocks.dialog).not.toHaveBeenCalled();
	});

	it("keeps a ready update available when the shared restart guard blocks installation", async () => {
		const { updater, autoUpdater, send } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		mocks.canInstall.mockReturnValue(false);
		expect(updater.installDownloadedUpdateNow(send)).toMatchObject({
			success: false,
			message: "restartBlocked",
		});
		expect(mocks.install).not.toHaveBeenCalled();
		expect(updater.getCurrentUpdateToastPayload()?.phase).toBe("ready");
		mocks.canInstall.mockReturnValue(true);
		expect(updater.installDownloadedUpdateNow(send)).toEqual({ success: true });
		expect(mocks.install).toHaveBeenCalledOnce();
	});

	it("rechecks restart safety when a native dialog is accepted", async () => {
		const { updater, autoUpdater } = await setup(false);
		autoUpdater.emit("update-available", { version: "1.5.0" });
		autoUpdater.emit("update-downloaded", { version: "1.5.0" });
		mocks.dialog.mockResolvedValueOnce({ response: 0 });
		updater.showUpdateNotificationOnOpen(
			() => null,
			() => false,
		);
		mocks.canInstall.mockReturnValue(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.install).not.toHaveBeenCalled();
		expect(mocks.dialog).toHaveBeenLastCalledWith(
			expect.objectContaining({ message: "restartBlocked" }),
		);
		expect(updater.getUpdateStatusSummary().status).toBe("ready");
	});

	it("removes a pending beta after opting out and permits a stable check", async () => {
		const { updater, autoUpdater, send } = await setup(false);
		updater.setExperimentalUpdatesEnabled(true);
		autoUpdater.emit("update-available", { version: "2.0.0-beta.2" });
		autoUpdater.emit("update-downloaded", { version: "2.0.0-beta.2" });
		updater.setExperimentalUpdatesEnabled(false);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		expect(updater.installDownloadedUpdateNow(send).success).toBe(false);
		expect(mocks.install).not.toHaveBeenCalled();
		await updater.checkForAppUpdates(() => null);
		expect(mocks.check).toHaveBeenCalledOnce();
	});

	it.each([
		false,
		true,
	])("quarantines an in-flight beta after opting out (failure=%s)", async (failure) => {
		const { updater, autoUpdater, send } = await setup(false);
		updater.setExperimentalUpdatesEnabled(true);
		autoUpdater.emit("update-available", { version: "2.0.0-beta.2" });
		let finish!: () => void;
		mocks.download.mockImplementationOnce(
			() =>
				new Promise<string[]>((resolve, reject) => {
					finish = () => {
						if (failure) {
							const error = new Error("Old beta download failed");
							autoUpdater.emit("error", error);
							reject(error);
						} else {
							autoUpdater.emit("update-downloaded", { version: "2.0.0-beta.2" });
							resolve([]);
						}
					};
				}),
		);
		const request = updater.downloadAvailableUpdate(send);
		updater.setExperimentalUpdatesEnabled(false);
		await updater.checkForAppUpdates(() => null);
		expect(mocks.check).not.toHaveBeenCalled();
		autoUpdater.emit("download-progress", {
			percent: 80,
			transferred: 80,
			total: 100,
			bytesPerSecond: 10,
		});
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		finish();
		await request;
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.check).toHaveBeenCalledOnce();
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		expect(updater.installDownloadedUpdateNow(send).success).toBe(false);
		expect(mocks.install).not.toHaveBeenCalled();
	});

	it("waits for the selected channel when the menu joins an invalidated feed lookup", async () => {
		const { updater, autoUpdater } = await setup(false);
		const background = updater.checkForAppUpdates(() => null);
		updater.setExperimentalUpdatesEnabled(true);
		mocks.check.mockImplementationOnce(async () => {
			autoUpdater.emit("update-not-available");
			return null;
		});
		const menu = updater.checkForUpdatesFromMenu(() => null);
		await vi.advanceTimersByTimeAsync(0);
		await Promise.all([background, menu]);
		expect(mocks.dialog).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: "upToDate" }),
		);
	});
	it("ignores a beta discovered by an old channel check and checks stable afterward", async () => {
		const { updater, autoUpdater } = await setup(false);
		updater.setExperimentalUpdatesEnabled(true);
		let finish!: () => void;
		mocks.check.mockImplementationOnce(
			() =>
				new Promise<null>((resolve) => {
					finish = () => {
						autoUpdater.emit("update-available", { version: "2.0.0-beta.2" });
						resolve(null);
					};
				}),
		);
		const check = updater.checkForAppUpdates(() => null);
		await Promise.resolve();
		updater.setExperimentalUpdatesEnabled(false);
		finish();
		await vi.advanceTimersByTimeAsync(0);
		await check;
		expect(mocks.check).toHaveBeenCalledTimes(2);
		expect(updater.getCurrentUpdateToastPayload()).toBeNull();
		expect(mocks.download).not.toHaveBeenCalled();
	});

	it("preserves a stable downloaded update when opting out of experimental updates", async () => {
		const { updater, autoUpdater } = await setup(false);
		updater.setExperimentalUpdatesEnabled(true);
		autoUpdater.emit("update-available", { version: "2.0.0" });
		autoUpdater.emit("update-downloaded", { version: "2.0.0" });
		updater.setExperimentalUpdatesEnabled(false);
		expect(updater.getUpdateStatusSummary()).toMatchObject({
			status: "ready",
			availableVersion: "2.0.0",
		});
	});
});
