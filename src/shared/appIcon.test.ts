import { afterEach, expect, it, vi } from "vitest";
import { appIconFilename, watchChristmasIcons } from "./appIcon";

afterEach(() => {
	vi.useRealTimers();
});

it.each([
	[19, false],
	[31, true],
] as const)("switches once at local midnight after December %i", (day, before) => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 11, day, 23, 59, 59));
	const change = vi.fn();
	const watcher = watchChristmasIcons(change);
	vi.advanceTimersByTime(999);
	expect(change.mock.calls).toEqual([[before]]);
	vi.advanceTimersByTime(1);
	watcher.refresh();
	expect(change.mock.calls).toEqual([[before], [!before]]);
	watcher.stop();
	expect(vi.getTimerCount()).toBe(0);
});

it("catches up on resume across New Year and repeats next December", () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 11, 24));
	const change = vi.fn();
	const watcher = watchChristmasIcons(change);
	vi.setSystemTime(new Date(2027, 0, 2));
	watcher.refresh();
	vi.setSystemTime(new Date(2027, 11, 1));
	watcher.refresh();
	expect(change.mock.calls).toEqual([[true], [false]]);
	vi.setSystemTime(new Date(2027, 11, 20));
	watcher.refresh();
	expect(change.mock.calls).toEqual([[true], [false], [true]]);
	watcher.stop();
});

it.each([
	["darwin", "mac", "recordlymac"],
	["win32", "windows", "recordly"],
	["linux", "linux", "recordly"],
])("uses the %s variant and restores the usual tray icon", (platform, variant, base) => {
	expect(appIconFilename(platform, true)).toBe(`recordly-december-${variant}.png`);
	expect(appIconFilename(platform, false, 32)).toBe(`${base}-32.png`);
});
