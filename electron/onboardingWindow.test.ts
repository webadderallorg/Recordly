import { EventEmitter } from "node:events";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

const electron = vi.hoisted(() => ({
	app: {
		isPackaged: false,
		isReady: () => true,
		focus: vi.fn(),
		on: vi.fn(),
		removeListener: vi.fn(),
	},
	ipcMain: { on: vi.fn(), handle: vi.fn() },
	screen: {
		getPrimaryDisplay: () => {
			const bounds = { x: 0, y: 0, width: 1440, height: 1000 };
			return { workArea: bounds, bounds };
		},
		getDisplayMatching: () => ({ bounds: { x: 1440, y: 0, width: 1280, height: 800 } }),
	},
}));
const windows: FakeWindow[] = [];
class FakeWindow extends EventEmitter {
	static getAllWindows() {
		return windows;
	}
	destroyed = false;
	visible = false;
	preventClose = false;
	audible = false;
	url = "";
	webContents = Object.assign(new EventEmitter(), {
		isDestroyed: () => this.destroyed,
		getURL: () => this.url,
		isCurrentlyAudible: () => this.audible,
		ipc: new EventEmitter(),
		mainFrame: {},
		send: vi.fn(),
	});
	loadURL = vi.fn(async (url: string) => {
		this.url = url;
	});
	loadFile = vi.fn(async () => {});
	setBounds = vi.fn();
	getBounds = () => ({ x: 1600, y: 10, width: 500, height: 500 });
	show = vi.fn(() => {
		this.visible = true;
		this.emit("show");
	});
	hide = vi.fn(() => {
		this.visible = false;
	});
	focus = vi.fn();
	moveTop = vi.fn();
	setMenu = vi.fn();
	isMinimized = () => false;
	isVisible = () => this.visible;
	isDestroyed = () => this.destroyed;
	close = vi.fn(() => {
		if (this.preventClose) return;
		this.destroyed = true;
		this.emit("closed");
	});
	destroy = this.close;
	constructor(_options?: unknown) {
		super();
		windows.push(this);
	}
}
vi.mock("electron", () => ({ ...electron, BrowserWindow: FakeWindow }));
vi.mock("node:module", () => ({ createRequire: () => () => electron }));
vi.mock("./appPaths", () => ({ USER_DATA_PATH: "/tmp/recordly-onboarding-test" }));
vi.mock("./desktopPresence", () => ({ registerDesktopPresenceWindow: vi.fn() }));
vi.mock("./ipc/state", () => ({}));
vi.mock("./ipc/register/permissionAccessory", () => ({
	preloadMissingPermissionAccessories: vi.fn(),
}));
vi.mock("./onboardingIntro", () => ({
	startOnboardingIntro: vi.fn(
		(_bounds: unknown, _preload: unknown, load: (intro: FakeWindow) => void) => {
			const intro = new FakeWindow();
			load(intro);
			return intro;
		},
	),
}));
vi.mock("./ipc/recording/nativeCaptureCommand", () => ({ waitForNativeCaptureCommand: vi.fn() }));
vi.mock("./rendererServer", () => ({ getPackagedRendererBaseUrl: () => "http://localhost:9999" }));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	windows.length = 0;
	electron.app.isPackaged = false;
	vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5173");
});

it("preserves existing work without closing its window and suppresses attempts to show it", async () => {
	const { showOnboardingWindow, closeOnboardingWindow } = await import("./windows");
	const editor = new FakeWindow();
	editor.preventClose = true;
	editor.show();
	showOnboardingWindow();
	expect(editor.close).not.toHaveBeenCalled();
	expect(editor.isDestroyed()).toBe(false);
	expect(editor.isVisible()).toBe(false);
	editor.show();
	expect(editor.isVisible()).toBe(false);
	closeOnboardingWindow();
	expect(editor.isVisible()).toBe(true);
	editor.show();
	expect(editor.isVisible()).toBe(true);
});

it("reveals the next window immediately and closes the audible renderer after its fade", async () => {
	const { showOnboardingWindow, closeOnboardingWindow, getStartupOnboardingWindow } =
		await import("./windows");
	const editor = new FakeWindow();
	editor.show();
	showOnboardingWindow({ startup: true });
	const onboarding = windows[1];
	onboarding.audible = true;
	onboarding.show();

	closeOnboardingWindow();

	expect(onboarding.isVisible()).toBe(false);
	expect(editor.isVisible()).toBe(true);
	expect(getStartupOnboardingWindow()).toBeNull();
	expect(onboarding.isDestroyed()).toBe(false);
	expect(onboarding.webContents.send).toHaveBeenCalledWith("onboarding-soundtrack-stop");
	onboarding.webContents.ipc.emit("onboarding-soundtrack-stopped", { senderFrame: {} });
	expect(onboarding.isDestroyed()).toBe(false);
	onboarding.webContents.ipc.emit("onboarding-soundtrack-stopped", {
		senderFrame: onboarding.webContents.mainFrame,
	});
	expect(onboarding.isDestroyed()).toBe(true);
});

it("ends a pending soundtrack fade before capture starts, even during HUD reveal", async () => {
	const { showOnboardingWindow, closeOnboardingWindow, beginHudCaptureProtection } = await import(
		"./windows"
	);
	const hud = new FakeWindow();
	hud.show();
	showOnboardingWindow();
	const onboarding = windows[1];
	onboarding.audible = true;
	hud.once("show", () => {
		beginHudCaptureProtection();
		expect(onboarding.isDestroyed()).toBe(true);
	});

	closeOnboardingWindow();

	expect(hud.isVisible()).toBe(true);
	expect(onboarding.webContents.ipc.listenerCount("onboarding-soundtrack-stopped")).toBe(0);
	beginHudCaptureProtection();
	expect(onboarding.destroy).toHaveBeenCalledOnce();
});

it("closes the hidden onboarding window if the renderer never completes its fade", async () => {
	const { showOnboardingWindow, closeOnboardingWindow } = await import("./windows");
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	showOnboardingWindow();
	const [onboarding] = windows;
	onboarding.audible = true;

	closeOnboardingWindow();
	expect(onboarding.isDestroyed()).toBe(false);
	vi.advanceTimersByTime(3000);

	expect(onboarding.isDestroyed()).toBe(true);
	expect(onboarding.webContents.ipc.listenerCount("onboarding-soundtrack-stopped")).toBe(0);
});

it("preloads the macOS drag panels when onboarding starts navigating", async () => {
	const platform = process.platform;
	Object.defineProperty(process, "platform", { value: "darwin" });
	onTestFinished(() => {
		Object.defineProperty(process, "platform", { value: platform });
	});
	const { showOnboardingWindow } = await import("./windows");
	const { preloadMissingPermissionAccessories } = await import(
		"./ipc/register/permissionAccessory"
	);
	const onboarding = showOnboardingWindow();
	expect(onboarding.isVisible()).toBe(false);
	onboarding.webContents.emit("did-start-navigation", { isMainFrame: false });
	expect(preloadMissingPermissionAccessories).not.toHaveBeenCalled();
	onboarding.webContents.emit("did-start-navigation", {
		isMainFrame: true,
		isSameDocument: false,
	});
	expect(preloadMissingPermissionAccessories).toHaveBeenCalledExactlyOnceWith(
		onboarding.webContents,
	);
});

it("suppresses late-created windows until onboarding closes", async () => {
	const { showOnboardingWindow, closeOnboardingWindow } = await import("./windows");
	showOnboardingWindow();
	const lateWindow = new FakeWindow();
	const [, onCreated] = electron.app.on.mock.calls.find(
		([event]) => event === "browser-window-created",
	)!;
	onCreated({}, lateWindow);
	lateWindow.show();
	expect(lateWindow.isVisible()).toBe(false);
	lateWindow.visible = true;
	lateWindow.emit("restore");
	expect(lateWindow.isVisible()).toBe(false);
	closeOnboardingWindow();
	expect(electron.app.removeListener).toHaveBeenCalledWith("browser-window-created", onCreated);
	expect(lateWindow.isVisible()).toBe(true);
	lateWindow.show();
	expect(lateWindow.isVisible()).toBe(true);
});

it.each([
	false,
	true,
])("shows the onboarding permission drag panel (packaged=%s)", async (packaged) => {
	electron.app.isPackaged = packaged;
	const { permissionAccessoryWindowOwners } = await import("./permissionAccessoryWindowOwner");
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow();
	const panel = new FakeWindow();
	const unrelatedPanel = new FakeWindow();
	const editor = new FakeWindow();
	const [, onCreated] = electron.app.on.mock.calls.find(
		([event]) => event === "browser-window-created",
	)!;
	for (const window of [panel, unrelatedPanel, editor]) onCreated({}, window);
	// Electron emits browser-window-created before the constructor returns.
	type Window = import("electron").BrowserWindow;
	permissionAccessoryWindowOwners.set(panel as unknown as Window, onboarding);
	permissionAccessoryWindowOwners.set(
		unrelatedPanel as unknown as Window,
		editor as unknown as Window,
	);
	panel.show();
	unrelatedPanel.show();
	editor.show();
	expect(panel.isVisible()).toBe(true);
	expect(unrelatedPanel.isVisible()).toBe(false);
	expect(editor.isVisible()).toBe(false);
	showOnboardingWindow();
	expect(panel.isVisible()).toBe(true);
});

it("replays only the reveal, keeps existing windows open, and lets it play again", async () => {
	const { getOnboardingWindow, replayOnboardingIntro } = await import("./windows");
	const editor = new FakeWindow();
	const hud = new FakeWindow();
	const replay = () =>
		replayOnboardingIntro(editor as unknown as import("electron").BrowserWindow);
	if (process.platform !== "darwin" && process.platform !== "win32") {
		expect(replay()).toBe(false);
		return;
	}
	const { startOnboardingIntro } = await import("./onboardingIntro");
	expect(replay()).toBe(true);
	const intro = windows.at(-1)!;
	expect(intro.loadURL).toHaveBeenCalledWith("http://localhost:5173?windowType=onboarding-intro");
	expect(startOnboardingIntro).toHaveBeenLastCalledWith(
		{ x: 1440, y: 0, width: 1280, height: 800 },
		expect.any(String),
		expect.any(Function),
	);
	expect(replay()).toBe(true);
	expect(windows.at(-1)).toBe(intro);
	expect(getOnboardingWindow()).toBeNull();
	expect(editor.close).not.toHaveBeenCalled();
	expect(hud.close).not.toHaveBeenCalled();
	intro.destroy();
	expect(replay()).toBe(true);
	expect(windows.at(-1)).not.toBe(intro);
	editor.close();
	expect(windows.at(-1)?.isDestroyed()).toBe(true);
});

it("hides every other app window and loads the dev preview", async () => {
	const { focusOnboardingWindow, showOnboardingWindow } = await import("./windows");
	const editor = new FakeWindow();
	const hud = new FakeWindow();
	const selector = new FakeWindow();
	const onboarding = showOnboardingWindow({ preview: true }) as unknown as FakeWindow;
	for (const other of [editor, hud, selector]) {
		expect(other.hide).toHaveBeenCalled();
		expect(other.close).not.toHaveBeenCalled();
	}
	expect(onboarding.isDestroyed()).toBe(false);
	expect(onboarding.loadURL).toHaveBeenCalledWith(
		process.platform === "darwin" || process.platform === "win32"
			? "http://localhost:5173?windowType=onboarding&onboardingPreview=1&welcomeSoundtrack=intro"
			: "http://localhost:5173?windowType=onboarding&onboardingPreview=1",
	);
	if (process.platform === "darwin" || process.platform === "win32") {
		expect(windows.at(-1)?.loadURL).toHaveBeenCalledWith(
			"http://localhost:5173?windowType=onboarding-intro",
		);
		focusOnboardingWindow();
		expect(onboarding.show).not.toHaveBeenCalled();
	}
});

it("restarts an existing onboarding preview and hides newly opened windows", async () => {
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow() as unknown as FakeWindow;
	const other = new FakeWindow();
	expect(showOnboardingWindow({ preview: true })).toBe(onboarding);
	expect(other.hide).toHaveBeenCalled();
	expect(onboarding.loadURL).toHaveBeenLastCalledWith(
		"http://localhost:5173?windowType=onboarding&onboardingPreview=1",
	);
	expect(onboarding.show).toHaveBeenCalled();
});

it("does not enable preview in packaged apps", async () => {
	electron.app.isPackaged = true;
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow({
		preview: true,
	}) as unknown as FakeWindow;
	expect(onboarding.loadURL).toHaveBeenCalledWith("http://localhost:5173?windowType=onboarding");
});

it.each([
	false,
	true,
])("opens Permissions directly and restores the HUD (packaged=%s)", async (packaged) => {
	electron.app.isPackaged = packaged;
	const { showOnboardingWindow } = await import("./windows");
	const hud = new FakeWindow();
	hud.show();
	const onboarding = showOnboardingWindow({ permissionsOnly: true }) as unknown as FakeWindow;
	expect(windows).toEqual([hud, onboarding]);
	expect(onboarding.loadURL).toHaveBeenCalledWith(
		"http://localhost:5173?windowType=onboarding&permissionsOnly=1",
	);
	expect(hud.isVisible()).toBe(false);
	expect(showOnboardingWindow({ permissionsOnly: true })).toBe(onboarding);
	expect(onboarding.loadURL).toHaveBeenCalledTimes(1);
	onboarding.close();
	expect(hud.isVisible()).toBe(true);
});

it("keeps onboarding hidden until the startup gate has a page to show", async () => {
	electron.app.isPackaged = true;
	const { focusOnboardingWindow, revealStartupOnboardingWindow, showOnboardingWindow } =
		await import("./windows");
	const onboarding = showOnboardingWindow({ startup: true }) as unknown as FakeWindow;
	expect(windows).toEqual([onboarding]);
	expect(onboarding.url).toContain("windowType=onboarding&startup=1");
	onboarding.emit("ready-to-show");
	focusOnboardingWindow();
	expect(onboarding.show).not.toHaveBeenCalled();
	revealStartupOnboardingWindow();
	expect(onboarding.show).toHaveBeenCalledOnce();
	expect(onboarding.focus).toHaveBeenCalledOnce();
});

it.each([
	"darwin",
	"win32",
] as const)("plays the update reveal before loading the returning-user permissions gate on %s", async (platform) => {
	const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...originalPlatform, value: platform });
	onTestFinished(() => {
		Object.defineProperty(process, "platform", originalPlatform);
	});
	electron.app.isPackaged = true;
	const { focusOnboardingWindow, revealStartupOnboardingWindow, showOnboardingWindow } =
		await import("./windows");
	const onboarding = showOnboardingWindow({
		intro: true,
		startup: true,
		permissionsOnly: true,
	}) as unknown as FakeWindow;
	const intro = windows.at(-1)!;
	expect(intro.url).toBe("http://localhost:5173?windowType=onboarding-intro");
	focusOnboardingWindow();
	expect(onboarding.loadURL).not.toHaveBeenCalled();
	expect(onboarding.isVisible()).toBe(false);
	intro.destroy();
	expect(onboarding.url).toBe(
		"http://localhost:5173?windowType=onboarding&startup=1&permissionsOnly=1",
	);
	expect(onboarding.isVisible()).toBe(false);
	revealStartupOnboardingWindow();
	expect(onboarding.isVisible()).toBe(true);
});

it("keeps explicit real authentication distinct from the optional development tour", async () => {
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow({ preview: true }) as unknown as FakeWindow;
	expect(showOnboardingWindow({ preview: false })).toBe(onboarding);
	expect(onboarding.loadURL).toHaveBeenLastCalledWith(
		process.platform === "darwin" || process.platform === "win32"
			? "http://localhost:5173?windowType=onboarding&onboardingPreview=0&welcomeSoundtrack=intro"
			: "http://localhost:5173?windowType=onboarding&onboardingPreview=0",
	);
});

it.each([
	undefined,
	{ preview: false },
	{ preview: true },
	{ permissionsOnly: true },
])("foregrounds packaged onboarding without reloading existing progress for %j", async (options) => {
	electron.app.isPackaged = true;
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow() as unknown as FakeWindow;
	const other = new FakeWindow();
	expect(showOnboardingWindow(options)).toBe(onboarding);
	expect(onboarding.loadURL).toHaveBeenCalledTimes(1);
	expect(onboarding.show).toHaveBeenCalled();
	expect(onboarding.focus).toHaveBeenCalled();
	expect(other.hide).toHaveBeenCalled();
});

it.each([
	"darwin",
	"win32",
] as const)("loads the reveal before packaged onboarding on %s", async (platform) => {
	const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...originalPlatform, value: platform });
	onTestFinished(() => {
		Object.defineProperty(process, "platform", originalPlatform);
	});
	electron.app.isPackaged = true;
	vi.stubEnv("VITE_DEV_SERVER_URL", undefined);
	const { focusOnboardingWindow, showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow({
		intro: true,
		startup: true,
	}) as unknown as FakeWindow;
	const intro = windows.at(-1)!;
	expect(intro).not.toBe(onboarding);
	expect(intro.loadURL).toHaveBeenCalledWith(
		"http://localhost:9999/?windowType=onboarding-intro",
	);
	expect(onboarding.loadURL).toHaveBeenCalledWith(
		"http://localhost:9999/?windowType=onboarding&startup=1&welcomeSoundtrack=intro",
	);
	focusOnboardingWindow();
	expect(onboarding.show).not.toHaveBeenCalled();
	intro.webContents.emit("did-finish-load");
	onboarding.webContents.emit("did-finish-load");
});

it("keeps the packaged renderer after the document commits while assets are still loading", async () => {
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.stubEnv("VITE_DEV_SERVER_URL", undefined);
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow() as unknown as FakeWindow;

	onboarding.webContents.emit("did-navigate", {}, onboarding.url, 200, "OK");
	await vi.advanceTimersByTimeAsync(6_000);

	expect(onboarding.loadFile).not.toHaveBeenCalled();
	onboarding.webContents.emit("did-finish-load");
	expect(onboarding.webContents.listenerCount("did-navigate")).toBe(0);
});

it("falls back when the packaged renderer document never commits", async () => {
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.stubEnv("VITE_DEV_SERVER_URL", undefined);
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow() as unknown as FakeWindow;

	await vi.advanceTimersByTimeAsync(6_000);

	expect(onboarding.loadFile).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
		query: { windowType: "onboarding" },
	});
});

it("falls back when the packaged renderer fails after the document commits", async () => {
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.stubEnv("VITE_DEV_SERVER_URL", undefined);
	const { showOnboardingWindow } = await import("./windows");
	const onboarding = showOnboardingWindow() as unknown as FakeWindow;

	onboarding.webContents.emit("did-navigate", {}, onboarding.url, 200, "OK");
	onboarding.webContents.emit("did-fail-load", {}, -2, "ERR_FAILED", onboarding.url, true);
	await vi.advanceTimersByTimeAsync(6_000);

	expect(onboarding.loadFile).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
		query: { windowType: "onboarding" },
	});
});
