import { spawn } from "node:child_process";
import { expect, it, vi } from "vitest";
import { getMonitorHandles, getMonitorLayoutKey } from "../../monitorResolver";
import type { RecordingHandlerContext } from "./handlerContext";
import { startWindowsCapture } from "./startWindowsCapture";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));
vi.mock("../../monitorResolver", () => ({
	getMonitorHandles: vi.fn(),
	getMonitorLayoutKey: vi.fn(),
}));
vi.mock("../../paths/binaries", () => ({
	getWindowsCaptureExePath: () => "/tmp/wgc-capture.exe",
}));
vi.mock("../../utils", () => {
	const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
	return {
		getRecordingsDir: async () => "/tmp",
		getScreen: () => ({
			getAllDisplays: () => [display],
			getPrimaryDisplay: () => display,
		}),
	};
});
vi.mock("../diagnostics", () => ({ recordNativeCaptureDiagnostics: vi.fn() }));
vi.mock("../windows", () => ({
	attachWindowsCaptureLifecycle: vi.fn(),
	isNativeWindowsCaptureAvailable: async () => true,
	recoverNativeWindowsCaptureOutput: vi.fn(),
	waitForWindowsCaptureStart: vi.fn(),
}));

it("asks the user to reselect instead of spawning capture with stale display bounds", async () => {
	vi.mocked(getMonitorLayoutKey).mockReturnValueOnce("original").mockReturnValue("changed");
	vi.mocked(getMonitorHandles).mockResolvedValue([
		{ handle: 202, x: 0, y: 0, width: 1920, height: 1080 },
	]);
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: vi.fn() },
	} as unknown as RecordingHandlerContext;

	await expect(
		startWindowsCapture(context, { id: "screen:1:0", display_id: "1", name: "Display 1" }),
	).resolves.toEqual({ success: false, displayChanged: true });
	expect(spawn).not.toHaveBeenCalled();
});
