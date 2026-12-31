import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	trusted: vi.fn(() => true),
	execFile: vi.fn(),
	nearest: vi.fn(() => ({ id: 1 })),
}));
vi.mock("electron", () => ({
	systemPreferences: { isTrustedAccessibilityClient: mocks.trusted },
	screen: { getDisplayNearestPoint: mocks.nearest, getDisplayMatching: () => ({ id: 1 }) },
}));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
vi.mock("./ipc/paths/binaries", () => ({ ensureDockIconBinary: async () => "/helper" }));

import { getDockIconInWindow } from "./dockIcon";

const win = {
	isDestroyed: () => false,
	getContentBounds: () => ({ x: 0, y: 33, width: 1470, height: 923 }),
} as never;
const reply = (stdout: string) =>
	mocks.execFile.mockImplementation((_file, _args, _options, done) => done(null, { stdout }));

describe("getDockIconInWindow", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.trusted.mockReturnValue(true);
		mocks.nearest.mockReturnValue({ id: 1 });
		vi.stubGlobal("process", {
			...process,
			platform: "darwin",
			execPath: "/A.app/Contents/MacOS/A",
		});
		reply('{"x":1341,"y":961,"width":30,"height":42}');
	});

	it("converts the tile to window coordinates", async () => {
		expect(await getDockIconInWindow(win)).toEqual({
			left: 1341,
			top: 928,
			width: 30,
			height: 42,
		});
		expect(mocks.execFile.mock.calls[0][1]).toEqual([path.resolve("/A.app")]);
	});

	it("does not ask for Accessibility or run without it", async () => {
		mocks.trusted.mockReturnValue(false);
		expect(await getDockIconInWindow(win)).toBeNull();
		expect(mocks.trusted).toHaveBeenCalledWith(false);
		expect(mocks.execFile).not.toHaveBeenCalled();
	});

	it("falls back for another display, bad output or a slow Dock", async () => {
		mocks.nearest.mockReturnValue({ id: 2 });
		expect(await getDockIconInWindow(win)).toBeNull();
		mocks.nearest.mockReturnValue({ id: 1 });
		reply("");
		expect(await getDockIconInWindow(win)).toBeNull();
		mocks.execFile.mockImplementation(() => undefined);
		expect(await getDockIconInWindow(win)).toBeNull();
	});
});
