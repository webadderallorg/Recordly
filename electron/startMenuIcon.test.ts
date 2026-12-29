import { existsSync } from "node:fs";
import { shell } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { startMenuIconUpdate, syncStartMenuIcon } from "./startMenuIcon";

vi.mock("node:fs", () => ({ existsSync: vi.fn() }));
vi.mock("electron", () => ({
	app: { isPackaged: true, getPath: () => "C:\\UserData" },
	shell: { readShortcutLink: vi.fn(), writeShortcutLink: vi.fn() },
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.resetAllMocks();
});

const exe = "C:\\Apps\\Recordly\\Recordly.exe";
const icon = "C:\\Apps\\Recordly\\resources\\recordly-december.ico";
const shortcut = { target: exe, args: "--open", appUserModelId: "dev.recordly.app" };

it("changes only the icon on the existing shortcut and restores the executable icon", () => {
	const holiday = startMenuIconUpdate(shortcut, exe, icon, true);
	expect(holiday).toEqual({ ...shortcut, icon, iconIndex: 0 });
	expect(startMenuIconUpdate(holiday!, exe, icon, true)).toBeUndefined();
	const restored = startMenuIconUpdate(holiday!, exe, icon, false);
	expect(restored).toEqual({ ...shortcut, icon: exe, iconIndex: 0 });
	expect(startMenuIconUpdate(restored!, exe, icon, false)).toBeUndefined();
	expect(startMenuIconUpdate(restored!, exe.toUpperCase(), icon, true)).toEqual(holiday);
});

it.each([
	{ target: "D:\\Other\\Recordly.exe" },
	{ target: exe, icon: "D:\\Custom.ico" },
	{ target: exe, icon: exe, iconIndex: 2 },
])("preserves another install or custom artwork %o", (link) => {
	for (const december of [true, false]) {
		expect(startMenuIconUpdate(link, exe, icon, december)).toBeUndefined();
	}
});

const shared = "D:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Recordly.lnk";
function mockSharedInstall() {
	vi.stubGlobal("process", {
		...process,
		platform: "win32",
		windowsStore: false,
		execPath: exe,
		resourcesPath: "C:\\Apps\\Recordly\\resources",
		env: { ...process.env, ProgramData: "D:\\ProgramData" },
	});
	vi.mocked(existsSync).mockImplementation((file) => file === shared || file === icon);
	vi.mocked(shell.readShortcutLink).mockReturnValue(shortcut);
}

it("applies and restores the seasonal icon on an all-users installation", () => {
	mockSharedInstall();
	vi.mocked(shell.writeShortcutLink).mockReturnValue(true);
	syncStartMenuIcon(true);
	const holiday = { ...shortcut, icon, iconIndex: 0 };
	expect(shell.writeShortcutLink).toHaveBeenCalledWith(shared, "update", holiday);
	vi.mocked(shell.readShortcutLink).mockReturnValue(holiday);
	syncStartMenuIcon(false);
	expect(shell.writeShortcutLink).toHaveBeenLastCalledWith(shared, "update", {
		...shortcut,
		icon: exe,
		iconIndex: 0,
	});
});

it("leaves a read-only common shortcut alone when Windows refuses the update", () => {
	mockSharedInstall();
	const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.mocked(shell.writeShortcutLink).mockReturnValue(false);
	syncStartMenuIcon(true);
	expect(shell.writeShortcutLink).toHaveBeenCalledTimes(1);
	expect(warning).toHaveBeenCalledOnce();
});
