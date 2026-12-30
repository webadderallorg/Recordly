import { afterEach, expect, it, vi } from "vitest";

const exec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: exec }));
vi.mock("node:util", () => ({ promisify: () => exec }));
vi.mock("../paths/binaries", () => ({ ensureNativeWindowListBinary: vi.fn() }));
vi.mock("../utils", () => ({
	parseWindowId: (id: string) =>
		id.startsWith("window:") ? Number(id.split(":")[1]) || null : null,
}));
vi.mock("../windowsWindowControl", () => ({ resolveWindowsWindowBounds: vi.fn() }));

import {
	selectedWindowBounds,
	setCachedNativeMacWindowSources,
	setCachedNativeMacWindowSourcesAtMs,
	setSelectedSource,
} from "../state";
import { resolveWindowsWindowBounds } from "../windowsWindowControl";
import {
	getNativeMacWindowSources,
	getNativeMacWindowsFrontToBack,
	resolveLinuxWindowBounds,
	startWindowBoundsCapture,
	stopWindowBoundsCapture,
} from "./bounds";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const macWindow = { id: "window:101:0", name: "Document", x: 10, y: 20, width: 640, height: 480 };
const windowList = { stdout: JSON.stringify([macWindow]) };

afterEach(() => {
	stopWindowBoundsCapture();
	setCachedNativeMacWindowSources(null);
	setCachedNativeMacWindowSourcesAtMs(0);
	setSelectedSource(null);
	Object.defineProperty(process, "platform", platform);
	vi.useRealTimers();
});

it("shares a pending macOS window list and allows a fresh lookup after it settles", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	let finish!: (output: typeof windowList) => void;
	const pending = new Promise<typeof windowList>((resolve) => {
		finish = resolve;
	});
	exec.mockReset().mockReturnValueOnce(pending).mockResolvedValue(windowList);
	const first = getNativeMacWindowSources();
	const second = getNativeMacWindowSources({ maxAgeMs: 250 });
	await Promise.resolve();
	const callsWhilePending = exec.mock.calls.length;
	finish(windowList);

	expect(await Promise.all([first, second])).toEqual([[macWindow], [macWindow]]);
	expect(callsWhilePending).toBe(1);
	await getNativeMacWindowSources({ maxAgeMs: 0 });
	expect(exec).toHaveBeenCalledTimes(2);
});

it("notifies drawings only after verified bounds have been published", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.useFakeTimers();
	setSelectedSource(macWindow);
	exec.mockReset().mockResolvedValueOnce({ stdout: "[]" }).mockResolvedValue(windowList);
	const ready = vi.fn(() => selectedWindowBounds);
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1);
	expect(ready).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(500);
	expect(ready).toHaveReturnedWith(expect.objectContaining({ x: 10, y: 20, width: 640 }));
});

it.each([
	0, 5_000,
])("keeps drawings pending when a shared lookup fails with a %i ms old cache", async (age) => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.useFakeTimers();
	setSelectedSource(macWindow);
	const stale = { ...macWindow, x: 100 };
	setCachedNativeMacWindowSources([stale]);
	setCachedNativeMacWindowSourcesAtMs(Date.now() - age);
	exec.mockReset()
		.mockRejectedValueOnce(new Error("helper failed"))
		.mockResolvedValue({ stdout: JSON.stringify([{ ...macWindow, x: 300 }]) });
	const ready = vi.fn(() => selectedWindowBounds?.x);
	const picker = getNativeMacWindowSources({ maxAgeMs: 0 });
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1);
	expect(await picker).toEqual([stale]);
	expect(exec).toHaveBeenCalledOnce();
	expect(selectedWindowBounds).toMatchObject({ x: 100, cursorOnly: true });
	expect(ready).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(250);
	expect(ready).toHaveBeenCalledOnce();
	expect(ready).toHaveReturnedWith(300);
	expect(selectedWindowBounds?.cursorOnly).not.toBe(true);
});

it("keeps cursor geometry through a failed refresh but clears it after a verified disappearance", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.useFakeTimers();
	setSelectedSource(macWindow);
	exec.mockReset()
		.mockResolvedValueOnce(windowList)
		.mockRejectedValueOnce(new Error("transient"))
		.mockResolvedValueOnce({ stdout: "{}" })
		.mockResolvedValueOnce({ stdout: "[]" });
	const ready = vi.fn();
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1);
	expect(selectedWindowBounds).toMatchObject({ x: 10 });
	await vi.advanceTimersByTimeAsync(250);
	expect(selectedWindowBounds).toMatchObject({ x: 10, cursorOnly: true });
	await vi.advanceTimersByTimeAsync(250);
	expect(selectedWindowBounds).toMatchObject({ x: 10, cursorOnly: true });
	await vi.advanceTimersByTimeAsync(250);
	expect(selectedWindowBounds).toBeNull();
	expect(ready).toHaveBeenCalledOnce();
});

it("does not recover through a title-only Windows match", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	vi.useFakeTimers();
	setSelectedSource({ ...macWindow, id: "window:0:0" });
	const ready = vi.fn();
	const lookup = vi
		.mocked(resolveWindowsWindowBounds)
		.mockClear()
		.mockResolvedValueOnce(macWindow);
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1);
	expect(lookup).toHaveBeenCalledOnce();
	expect(ready).not.toHaveBeenCalled();
	expect(selectedWindowBounds).toMatchObject({ x: 10, cursorOnly: true });
});

it("rejects incomplete geometry from a Windows fallback before notifying drawings", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	vi.useFakeTimers();
	setSelectedSource(macWindow);
	vi.mocked(resolveWindowsWindowBounds)
		.mockResolvedValueOnce({ ...macWindow, x: Number.NaN })
		.mockResolvedValueOnce(macWindow);
	const ready = vi.fn();
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1);
	expect(selectedWindowBounds).toBeNull();
	expect(ready).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(250);
	expect(ready).toHaveBeenCalledOnce();
});

it("limits bounds polling while a lookup stalls and ignores the result after Stop", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.useFakeTimers();
	setSelectedSource(macWindow);
	let finish!: (output: typeof windowList) => void;
	const pending = new Promise<typeof windowList>((resolve) => {
		finish = resolve;
	});
	exec.mockReset().mockReturnValue(pending);

	const ready = vi.fn();
	startWindowBoundsCapture(ready);
	await vi.advanceTimersByTimeAsync(1_250);
	const callsWhilePending = exec.mock.calls.length;
	stopWindowBoundsCapture();
	finish(windowList);
	await vi.advanceTimersByTimeAsync(0);

	expect(ready).not.toHaveBeenCalled();
	expect(selectedWindowBounds).toBeNull();
	expect(callsWhilePending).toBe(1);
});

it("does not track a different same-title X11 window after the selected window disappears", async () => {
	exec.mockReset().mockRejectedValue(new Error("No such window"));
	expect(await resolveLinuxWindowBounds({ id: "window:101:0", name: "Document" })).toBeNull();
	expect(exec).toHaveBeenCalledExactlyOnceWith("xwininfo", ["-id", "101"], { timeout: 1500 });
});
it("returns live X11 bounds by ID", async () => {
	exec.mockReset().mockResolvedValue({
		stdout: "Absolute upper-left X: -100\nAbsolute upper-left Y: 50\nWidth: 640\nHeight: 480",
	});
	expect(await resolveLinuxWindowBounds({ id: "window:101:0", name: "Document" })).toEqual({
		x: -100,
		y: 50,
		width: 640,
		height: 480,
	});
});

it("restarts a stalled window picker helper once and returns fresh z-order", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	setCachedNativeMacWindowSources([{ ...macWindow, id: "window:222:0" }]);
	exec.mockReset().mockRejectedValueOnce({ killed: true }).mockResolvedValueOnce(windowList);
	expect(await getNativeMacWindowsFrontToBack({ strict: true })).toEqual([macWindow]);
	expect(exec).toHaveBeenCalledTimes(2);
});

it.each([
	[{ code: "ETIMEDOUT" }, 2],
	[{ code: "EACCES" }, 1],
] as const)("fails closed on persistent window picker failure %j", async (failure, attempts) => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	exec.mockReset().mockRejectedValue(failure);
	await expect(getNativeMacWindowsFrontToBack({ strict: true })).rejects.toThrow(
		"Unable to detect windows",
	);
	expect(exec).toHaveBeenCalledTimes(attempts);
});
