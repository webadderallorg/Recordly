import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.resetModules();
});

it("defers announcements after a failed read until a valid focus update arrives", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	let broadcast: (value: FocusModeResult) => void = () => {};
	vi.stubGlobal("window", {
		electronAPI: {
			getFocusModeStatus: async () => ({
				success: false,
				enabled: false,
				error: "unavailable",
			}),
			onFocusModeChanged: (fn: typeof broadcast) => {
				broadcast = fn;
				return () => {};
			},
		},
	});
	const { shouldDeferAnnouncements, isFocusModeEnabled } = await import("./focusMode");
	const { watchFocusMode, subscribeToFocusMode } = await import("./focusModeSync");
	const updates: boolean[] = [];
	const stop = subscribeToFocusMode(() => updates.push(shouldDeferAnnouncements()));
	const close = watchFocusMode();
	await vi.waitFor(() => expect(log).toHaveBeenCalled());
	expect(shouldDeferAnnouncements()).toBe(true);
	expect(isFocusModeEnabled()).toBe(false);
	broadcast({ success: true, supported: true, enabled: false });
	expect(updates).toEqual([false]);
	stop();
	close();
});

it("resumes deferred announcements only after a successful retry", async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	const getFocusModeStatus = vi
		.fn()
		.mockRejectedValueOnce(new Error("IPC unavailable"))
		.mockResolvedValueOnce({ success: false, enabled: false })
		.mockResolvedValueOnce({ success: true, enabled: false, supported: true });
	vi.stubGlobal("window", { electronAPI: { getFocusModeStatus } });
	const { shouldDeferAnnouncements } = await import("./focusMode");
	const { watchFocusMode } = await import("./focusModeSync");
	const close = watchFocusMode();
	await vi.advanceTimersByTimeAsync(500);
	expect(shouldDeferAnnouncements()).toBe(true);
	await vi.advanceTimersByTimeAsync(2000);
	expect(shouldDeferAnnouncements()).toBe(false);
	expect(getFocusModeStatus).toHaveBeenCalledTimes(3);
	close();
});
it("bounds retries, stays gated on failure and reads again on remount", async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	const getFocusModeStatus = vi.fn().mockResolvedValue({ success: false, enabled: false });
	vi.stubGlobal("window", { electronAPI: { getFocusModeStatus } });
	const { shouldDeferAnnouncements } = await import("./focusMode");
	const { watchFocusMode } = await import("./focusModeSync");
	const close = watchFocusMode();
	await vi.advanceTimersByTimeAsync(30000);
	expect(getFocusModeStatus).toHaveBeenCalledTimes(4);
	expect(shouldDeferAnnouncements()).toBe(true);
	close();
	getFocusModeStatus.mockResolvedValue({ success: true, enabled: false, supported: true });
	const stop = watchFocusMode();
	await vi.advanceTimersByTimeAsync(0);
	expect(shouldDeferAnnouncements()).toBe(false);
	stop();
});
it("cancels pending retries after a broadcast or unmount", async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	let broadcast: (value: FocusModeResult) => void = () => {};
	const getFocusModeStatus = vi.fn().mockResolvedValue({ success: false, enabled: false });
	vi.stubGlobal("window", {
		electronAPI: {
			getFocusModeStatus,
			onFocusModeChanged: (fn: typeof broadcast) => {
				broadcast = fn;
			},
		},
	});
	const { isFocusModeEnabled } = await import("./focusMode");
	const { watchFocusMode } = await import("./focusModeSync");
	const close = watchFocusMode();
	await vi.advanceTimersByTimeAsync(0);
	broadcast({ success: true, supported: true, enabled: true });
	await vi.advanceTimersByTimeAsync(10000);
	expect(isFocusModeEnabled()).toBe(true);
	expect(getFocusModeStatus).toHaveBeenCalledOnce();
	close();
	const stop = watchFocusMode();
	await vi.advanceTimersByTimeAsync(0);
	stop();
	await vi.advanceTimersByTimeAsync(10000);
	expect(getFocusModeStatus).toHaveBeenCalledTimes(2);
});

it("allows studio drafts without waiting for a native preference", async () => {
	const preview = { fetch: vi.fn() };
	Object.assign(preview, { parent: preview });
	vi.stubGlobal("window", preview);
	vi.stubGlobal("document", { documentElement: { dataset: {} } });
	await import("../dev/preview-bridge");
	const { shouldDeferAnnouncements } = await import("./focusMode");
	expect(shouldDeferAnnouncements()).toBe(false);
});
