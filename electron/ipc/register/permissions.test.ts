import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	app: { isPackaged: true, getAppPath: () => "/recordly" },
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	status: vi.fn(),
	accessibility: vi.fn(),
	requestMedia: vi.fn(),
	sources: vi.fn(),
	open: vi.fn(),
	accessory: vi.fn(),
	preload: vi.fn(),
}));
vi.mock("./permissionAccessory", () => ({
	showPermissionAccessory: mocks.accessory,
	preloadPermissionAccessories: mocks.preload,
	startPermissionAccessoryDrag: vi.fn(),
	dismissPermissionAccessory: vi.fn(),
}));
vi.mock("electron", () => ({
	app: mocks.app,
	ipcMain: {
		handle: (key: string, handler: (...args: unknown[]) => unknown) =>
			mocks.handlers.set(key, handler),
	},
	desktopCapturer: { getSources: mocks.sources },
	systemPreferences: {
		getMediaAccessStatus: mocks.status,
		isTrustedAccessibilityClient: mocks.accessibility,
		askForMediaAccess: mocks.requestMedia,
	},
	shell: { openExternal: mocks.open },
}));
vi.mock("../../rendererServer", () => ({
	getPackagedRendererBaseUrl: () => "http://127.0.0.1:43820/",
}));
vi.mock("../utils", () => ({ getMacPrivacySettingsUrl: (pane: string) => `settings:${pane}` }));

import { registerPermissionHandlers } from "./permissions";

const platform = process.platform;
afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
	vi.unstubAllEnvs();
});

function settingsEvent(url = "http://127.0.0.1:43820/?windowType=editor") {
	const frame = { url };
	return { sender: { mainFrame: frame }, senderFrame: frame };
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.app.isPackaged = true;
	Object.defineProperty(process, "platform", { value: "darwin" });
	mocks.handlers.clear();
	registerPermissionHandlers();
});
it("does not prompt or open settings merely by registering permission handlers", () => {
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.open).not.toHaveBeenCalled();
});

it("preloads panels only for trusted renderers without opening settings or prompting", async () => {
	const preload = mocks.handlers.get("preload-permission-accessories")!;
	const event = settingsEvent();
	await preload(settingsEvent("https://example.com/"), ["screen"]);
	await preload(event, ["camera"]);
	await preload(event, ["screen", "accessibility"]);
	expect(mocks.preload).toHaveBeenCalledExactlyOnceWith(event.sender, [
		"screen",
		"accessibility",
	]);
	expect(mocks.open).not.toHaveBeenCalled();
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.accessibility).not.toHaveBeenCalled();
});

it("uses the native macOS prompt for the selected missing permission", async () => {
	const request = mocks.handlers.get("request-recording-permission-prompt")!;
	const event = settingsEvent();
	mocks.status.mockReturnValue("denied");
	mocks.sources.mockRejectedValueOnce(new Error("Permission pending"));
	expect(await request(settingsEvent("https://example.com/"), "screen")).toEqual({
		success: false,
	});
	expect(await request(event, "camera")).toEqual({ success: false });
	expect(await request(event, "screen")).toEqual({ success: true });
	expect(mocks.sources).toHaveBeenCalledExactlyOnceWith({
		types: ["screen"],
		thumbnailSize: { width: 0, height: 0 },
	});
	mocks.status.mockReturnValue("granted");
	await request(event, "screen");
	expect(mocks.sources).toHaveBeenCalledOnce();
	expect(await request(event, "accessibility")).toEqual({ success: true });
	expect(mocks.accessibility).toHaveBeenCalledExactlyOnceWith(true);
	expect(mocks.open).not.toHaveBeenCalled();
});

it.each([
	"mailto:support@recordly.dev",
	"mailto:youngchen3442@gmail.com",
])("opens the fixed contact address %s in the default mail client", async (url) => {
	expect(await mocks.handlers.get("open-external-url")!(undefined, url)).toEqual({
		success: true,
	});
	expect(mocks.open).toHaveBeenCalledExactlyOnceWith(url);
});

it.each([
	"mailto:other@example.com",
	"mailto:support@recordly.dev?bcc=other@example.com",
	"mailto:support@recordly.dev.evil.test",
	"mailto:youngchen3442@gmail.com?bcc=other@example.com",
	"mailto:youngchen3442@gmail.com.evil.test",
	"file:///tmp/example",
	"custom:example",
])("blocks unsupported external URL %s", async (url) => {
	expect(await mocks.handlers.get("open-external-url")!(undefined, url)).toMatchObject({
		success: false,
	});
	expect(mocks.open).not.toHaveBeenCalled();
});

it("reports microphone and camera status without requesting access", async () => {
	mocks.status.mockImplementation((device: string) =>
		device === "microphone" ? "denied" : "not-determined",
	);
	expect(await mocks.handlers.get("get-media-permission-status")!()).toEqual({
		success: true,
		microphone: "denied",
		camera: "not-determined",
	});
	expect(mocks.status.mock.calls).toEqual([["microphone"], ["camera"]]);
	expect(mocks.requestMedia).not.toHaveBeenCalled();
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.open).not.toHaveBeenCalled();
});

it.each([
	"win32",
	"linux",
])("reports unknown media access on %s without querying native permissions", async (platform) => {
	Object.defineProperty(process, "platform", { value: platform });
	expect(await mocks.handlers.get("get-media-permission-status")!()).toEqual({
		success: true,
		microphone: "unknown",
		camera: "unknown",
	});
	expect(mocks.status).not.toHaveBeenCalled();
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});

it("reports Windows camera access for diagnostics from the trusted HUD", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const inspect = mocks.handlers.get("get-media-permission-status")!;
	mocks.status.mockReturnValue("denied");
	expect(await inspect(settingsEvent("https://example.com/"), true)).toMatchObject({
		camera: "unknown",
	});
	expect(
		await inspect(settingsEvent("http://127.0.0.1:43820/?windowType=hud-overlay"), true),
	).toEqual({
		success: true,
		microphone: "unknown",
		camera: "denied",
	});
	expect(mocks.status).toHaveBeenCalledExactlyOnceWith("camera");
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});

it("reports permission inspection failures without claiming access is granted", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	mocks.status.mockImplementation(() => {
		throw new Error("Permission service unavailable");
	});
	expect(await mocks.handlers.get("get-media-permission-status")!()).toEqual({
		success: false,
		microphone: "unknown",
		camera: "unknown",
		error: "Error: Permission service unavailable",
	});
	expect(mocks.requestMedia).not.toHaveBeenCalled();
	log.mockRestore();
});

it.each(["microphone", "camera"])("opens %s settings without requesting access", async (device) => {
	expect(
		await mocks.handlers.get("open-media-permission-preferences")!(undefined, device),
	).toEqual({ success: true });
	expect(mocks.open).toHaveBeenCalledWith(`settings:${device}`);
	expect(mocks.status).not.toHaveBeenCalled();
	expect(mocks.requestMedia).not.toHaveBeenCalled();
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.accessory).not.toHaveBeenCalled();
});

it.each([
	undefined,
	null,
	"screen",
	"https://example.com",
	{},
	1,
])("rejects invalid media settings device %j", async (device) => {
	expect(
		await mocks.handlers.get("open-media-permission-preferences")!(undefined, device),
	).toEqual({
		success: false,
		error: "Invalid media permission device",
	});
	expect(mocks.open).not.toHaveBeenCalled();
});

it.each(["win32", "linux"])("rejects opening media settings on %s", async (platform) => {
	Object.defineProperty(process, "platform", { value: platform });
	expect(
		await mocks.handlers.get("open-media-permission-preferences")!(undefined, "camera"),
	).toEqual({
		success: false,
		error: "Media permission settings are unsupported on this platform",
	});
	expect(mocks.open).not.toHaveBeenCalled();
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});

it("reports a failure to open media settings", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	mocks.open.mockRejectedValue(new Error("Unable to open settings"));
	expect(
		await mocks.handlers.get("open-media-permission-preferences")!(undefined, "microphone"),
	).toEqual({
		success: false,
		error: "Error: Unable to open settings",
	});
	log.mockRestore();
});
it("leaves native macOS permission controls unused on other platforms", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	expect(await mocks.handlers.get("open-screen-recording-preferences")!()).toEqual({
		success: true,
	});
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.open).not.toHaveBeenCalled();
	expect(mocks.accessory).not.toHaveBeenCalled();
});

it.each([
	["screen", "open-screen-recording-preferences"],
	["accessibility", "open-accessibility-preferences"],
])("opens %s Settings and shows the drag accessory without requesting first-time access", async (permission, channel) => {
	mocks.status.mockReturnValue("not-determined");
	mocks.accessibility.mockReturnValue(false);
	const sender = {};
	expect(await mocks.handlers.get(channel)!({ sender })).toEqual({ success: true });
	expect(mocks.open).toHaveBeenCalledExactlyOnceWith(`settings:${permission}`);
	expect(mocks.accessory).toHaveBeenCalledExactlyOnceWith(permission, sender, false);
	expect(mocks.open.mock.invocationCallOrder[0]).toBeLessThan(
		mocks.accessory.mock.invocationCallOrder[0],
	);
	expect(mocks.sources).not.toHaveBeenCalled();
	expect(mocks.accessibility).not.toHaveBeenCalledWith(true);
});

it("keeps ordinary System Settings usable if its accessory cannot start", async () => {
	const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
	mocks.accessory.mockRejectedValueOnce(new Error("helper missing"));
	expect(await mocks.handlers.get("open-accessibility-preferences")!()).toEqual({
		success: true,
	});
	expect(mocks.open).toHaveBeenCalledWith("settings:accessibility");
	warning.mockRestore();
});

it.each([
	"screen",
	"accessibility",
])("development %s preview opens real Settings and requests a persistent native accessory", async (permission) => {
	mocks.app.isPackaged = false;
	mocks.status.mockReturnValue("not-determined");
	const sender = {};
	const channel =
		permission === "screen"
			? "open-screen-recording-preferences"
			: "open-accessibility-preferences";
	await mocks.handlers.get(channel)!({ sender }, true);
	expect(mocks.open).toHaveBeenCalledWith(`settings:${permission}`);
	expect(mocks.accessory).toHaveBeenCalledWith(permission, sender, true);
	expect(mocks.sources).not.toHaveBeenCalled();
});

it("packaged apps cannot bypass granted-permission suppression with the dev preview flag", async () => {
	const sender = {};
	await mocks.handlers.get("open-accessibility-preferences")!({ sender }, true);
	expect(mocks.accessory).toHaveBeenCalledWith("accessibility", sender, false);
});

it.each([
	"microphone",
	"camera",
])("requests first-time %s access without starting capture", async (device) => {
	mocks.status.mockReturnValue("not-determined");
	mocks.requestMedia.mockResolvedValue(true);
	expect(await mocks.handlers.get("request-media-permission")!(settingsEvent(), device)).toEqual({
		success: true,
		granted: true,
	});
	expect(mocks.requestMedia).toHaveBeenCalledExactlyOnceWith(device);
	expect(mocks.open).not.toHaveBeenCalled();
	expect(mocks.sources).not.toHaveBeenCalled();
});
it("treats declining the native prompt as a permission result", async () => {
	mocks.status.mockReturnValue("not-determined");
	mocks.requestMedia.mockResolvedValue(false);
	expect(
		await mocks.handlers.get("request-media-permission")!(settingsEvent(), "camera"),
	).toEqual({
		success: true,
		granted: false,
	});
});
it.each([
	"granted",
	"denied",
	"restricted",
])("does not prompt again for %s access", async (status) => {
	mocks.status.mockReturnValue(status);
	expect(
		await mocks.handlers.get("request-media-permission")!(settingsEvent(), "microphone"),
	).toEqual({
		success: true,
		granted: status === "granted",
	});
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});
it.each([null, "screen", {}, 1])("rejects an invalid native media request %j", async (device) => {
	expect(
		await mocks.handlers.get("request-media-permission")!(settingsEvent(), device),
	).toMatchObject({
		success: false,
	});
	expect(mocks.status).not.toHaveBeenCalled();
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});
it.each(["win32", "linux"])("does not request native media permissions on %s", async (platform) => {
	Object.defineProperty(process, "platform", { value: platform });
	expect(
		await mocks.handlers.get("request-media-permission")!(settingsEvent(), "camera"),
	).toMatchObject({ success: false });
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});
it("reports native permission request failure without claiming access", async () => {
	mocks.status.mockReturnValue("not-determined");
	mocks.requestMedia.mockRejectedValue(new Error("Native request unavailable"));
	expect(
		await mocks.handlers.get("request-media-permission")!(settingsEvent(), "camera"),
	).toMatchObject({ success: false });
});

it.each([
	["missing event", () => undefined],
	["missing sender", () => ({ senderFrame: { url: "http://127.0.0.1:43820/" } })],
	["missing frame", () => ({ sender: { mainFrame: {} } })],
	["foreign main frame", () => settingsEvent("https://foreign.test/?windowType=editor")],
	["foreign document path", () => settingsEvent("http://127.0.0.1:43820/foreign.html")],
	[
		"same-URL frame with different identity",
		() => {
			const event = settingsEvent();
			return { ...event, senderFrame: { ...event.senderFrame } };
		},
	],
])("rejects %s before inspecting or requesting native permissions", async (_label, makeEvent) => {
	expect(
		await mocks.handlers.get("request-media-permission")!(makeEvent(), "microphone"),
	).toMatchObject({ success: false });
	expect(mocks.status).not.toHaveBeenCalled();
	expect(mocks.requestMedia).not.toHaveBeenCalled();
});

it("accepts the Settings caller from the development app main frame", async () => {
	vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5173/");
	mocks.status.mockReturnValue("not-determined");
	mocks.requestMedia.mockResolvedValue(true);
	expect(
		await mocks.handlers.get("request-media-permission")!(
			settingsEvent("http://localhost:5173/?windowType=editor"),
			"microphone",
		),
	).toEqual({ success: true, granted: true });
	expect(mocks.requestMedia).toHaveBeenCalledExactlyOnceWith("microphone");
});
