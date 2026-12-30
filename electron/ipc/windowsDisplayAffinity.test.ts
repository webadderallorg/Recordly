import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirmWindowsDisplayAffinity } from "./windowsDisplayAffinity";

const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async () => {
	const { promisify } = await import("node:util");
	return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});

const hud = {
	getNativeWindowHandle: vi.fn<() => Buffer>(),
	isDestroyed: vi.fn(() => false),
};

beforeEach(() => {
	vi.stubEnv("SystemRoot", "D:\\Windows");
	run.mockReset();
	hud.getNativeWindowHandle.mockReset().mockReturnValue(Buffer.from([42, 0, 0, 0]));
	hud.isDestroyed.mockReturnValue(false);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("queries the exact native handle via a bounded system PowerShell process", async () => {
	const handle = Buffer.alloc(8);
	handle.writeBigInt64LE(9007199254740993n);
	hud.getNativeWindowHandle.mockReturnValue(handle);
	run.mockResolvedValue({ stdout: "17\r\n" });
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(true);
	expect(run).toHaveBeenCalledExactlyOnceWith(
		"D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			expect.stringContaining("GetWindowDisplayAffinity"),
		],
		expect.objectContaining({
			env: expect.objectContaining({ RECORDLY_WINDOW_ID: "9007199254740993" }),
			windowsHide: true,
			timeout: 15_000,
		}),
	);
});

it.each([
	["0", false, true],
	["0", true, false],
	["1", true, false],
	["17", false, false],
	["17\n0", true, false],
	["", false, false],
] as const)("checks reported affinity %j for protection %s", async (stdout, active, confirmed) => {
	run.mockResolvedValue({ stdout });
	await expect(confirmWindowsDisplayAffinity(hud, active)).resolves.toBe(confirmed);
});

it("fails closed when the probe fails or the native handle changes", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	run.mockRejectedValueOnce(new Error("timeout"));
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(false);
	run.mockResolvedValue({ stdout: "17" });
	hud.getNativeWindowHandle.mockReturnValueOnce(Buffer.from([99, 0, 0, 0]));
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(false);
	const pending = confirmWindowsDisplayAffinity(hud, true);
	hud.isDestroyed.mockReturnValue(true);
	await expect(pending).resolves.toBe(false);
});

it("does not launch PowerShell for invalid handles or a relative system root", async () => {
	hud.getNativeWindowHandle
		.mockReturnValueOnce(Buffer.alloc(8))
		.mockReturnValueOnce(Buffer.alloc(3));
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(false);
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(false);
	vi.stubEnv("SystemRoot", "Windows");
	await expect(confirmWindowsDisplayAffinity(hud, true)).resolves.toBe(false);
	expect(run).not.toHaveBeenCalled();
});
