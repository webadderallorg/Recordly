import { globalShortcut } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureRecordingMistakeMarker } from "../cursor/telemetry";
import { isLinuxPortalCaptureActive } from "./linuxPortal";
import {
	RECORDING_MISTAKE_ACCELERATOR,
	setRecordingMistakeShortcutActive,
} from "./mistakeShortcut";

vi.mock("electron", () => ({ globalShortcut: { register: vi.fn(), unregister: vi.fn() } }));
vi.mock("../cursor/telemetry", () => ({ captureRecordingMistakeMarker: vi.fn() }));
vi.mock("./linuxPortal", () => ({ isLinuxPortalCaptureActive: vi.fn() }));

beforeEach(() => {
	vi.mocked(globalShortcut.register).mockReturnValue(true);
});

afterEach(() => {
	setRecordingMistakeShortcutActive(false);
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

it("registers the shortcut only while recording", () => {
	setRecordingMistakeShortcutActive(true);
	setRecordingMistakeShortcutActive(true);
	expect(globalShortcut.register).toHaveBeenCalledOnce();
	expect(vi.mocked(globalShortcut.register).mock.calls[0][0]).toBe(RECORDING_MISTAKE_ACCELERATOR);

	setRecordingMistakeShortcutActive(false);
	expect(globalShortcut.unregister).toHaveBeenCalledWith(RECORDING_MISTAKE_ACCELERATOR);
});

it("captures mistake markers with a cooldown against key repeat", () => {
	vi.mocked(isLinuxPortalCaptureActive).mockReturnValue(false);
	vi.mocked(captureRecordingMistakeMarker).mockReturnValue(true);
	const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
	setRecordingMistakeShortcutActive(true);
	const onPress = vi.mocked(globalShortcut.register).mock.calls[0][1];

	onPress();
	clock.mockReturnValue(1250);
	onPress();
	clock.mockReturnValue(1500);
	onPress();

	expect(vi.mocked(captureRecordingMistakeMarker).mock.calls).toEqual([[1000], [1500]]);
});

it("ignores the shortcut during Wayland portal recording", () => {
	vi.mocked(isLinuxPortalCaptureActive).mockReturnValue(true);
	setRecordingMistakeShortcutActive(true);

	vi.mocked(globalShortcut.register).mock.calls[0][1]();

	expect(captureRecordingMistakeMarker).not.toHaveBeenCalled();
});
