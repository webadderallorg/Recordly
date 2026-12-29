import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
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
