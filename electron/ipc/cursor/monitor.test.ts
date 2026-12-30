import { beforeEach, expect, it, vi } from "vitest";

vi.mock("./telemetry", () => ({ captureShortcut: vi.fn() }));

import { captureShortcut } from "./telemetry";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("../paths/binaries", () => ({
	ensureNativeCursorMonitorBinary: vi.fn(),
	getCursorMonitorExePath: vi.fn(),
}));
vi.mock("./interaction", () => ({ recordCursorMouseDown: vi.fn(), recordCursorMouseUp: vi.fn() }));

import { ensureNativeCursorMonitorBinary } from "../paths/binaries";
import { currentCursorVisualType, setNativeCursorMonitorOutputBuffer } from "../state";
import { recordCursorMouseDown, recordCursorMouseUp } from "./interaction";
import {
	handleCursorMonitorStdout,
	startNativeCursorMonitor,
	stopNativeCursorMonitor,
} from "./monitor";

beforeEach(() => {
	vi.clearAllMocks();
	setNativeCursorMonitorOutputBuffer("");
});

it("preserves left/right/middle button transitions across fragmented native output", () => {
	handleCursorMonitorStdout(Buffer.from("INTERACTION:mousedown:1\nINTERACTION:mouse"));
	handleCursorMonitorStdout(
		Buffer.from(
			"up:1\nINTERACTION:mousedown:2\nINTERACTION:mouseup:2\nINTERACTION:mousedown:3\nINTERACTION:mouseup:3\n",
		),
	);
	expect(vi.mocked(recordCursorMouseDown).mock.calls).toEqual([[1], [2], [3]]);
	expect(vi.mocked(recordCursorMouseUp).mock.calls).toEqual([[1], [2], [3]]);
});

it("retains compatibility with native helpers that omit button identity", () => {
	handleCursorMonitorStdout(Buffer.from("INTERACTION:mousedown\nINTERACTION:mouseup\n"));
	expect(recordCursorMouseDown).toHaveBeenCalledWith(1);
	expect(recordCursorMouseUp).toHaveBeenCalledWith(undefined);
});

it.each(["move", "resize-nwse", "resize-nesw"])("keeps native %s cursor state", (type) => {
	handleCursorMonitorStdout(Buffer.from(`STATE:${type}\nSTATE:unsupported\n`));
	expect(currentCursorVisualType).toBe(type);
});

it("ignores commands unless this recording opted in", () => {
	handleCursorMonitorStdout(Buffer.from("COMMAND:paste\nCOMMAND:CapsLockOn\n"));
	expect(captureShortcut).not.toHaveBeenCalled();
	handleCursorMonitorStdout(Buffer.from("COMMAND:co"), true);
	handleCursorMonitorStdout(Buffer.from("py\n"), true);
	handleCursorMonitorStdout(Buffer.from("COMMAND:CapsLockOff\nCOMMAND:CapsLockOn\n"), true);
	const primary = process.platform === "win32" ? "Ctrl" : "Cmd";
	expect(vi.mocked(captureShortcut).mock.calls).toEqual([
		["copy", primary],
		["CapsLockOff", primary],
		["CapsLockOn", primary],
	]);
});

it.runIf(process.platform === "darwin")(
	"ignores helper failures from an obsolete capture",
	async () => {
		vi.mocked(ensureNativeCursorMonitorBinary).mockRejectedValueOnce(
			new Error("obsolete helper"),
		);
		const startup = startNativeCursorMonitor(true);
		stopNativeCursorMonitor();
		handleCursorMonitorStdout(Buffer.from("STATE:move\n"));
		await startup;
		expect(currentCursorVisualType).toBe("move");
	},
);
