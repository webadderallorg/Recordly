import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	windows: vi.fn(),
	show: vi.fn(),
	hide: vi.fn(),
	screenToDipRect: vi.fn(),
	readAppSetting: vi.fn(),
}));
vi.mock("../../appSettingsStore", () => ({ readAppSetting: mocks.readAppSetting }));
vi.mock("../../windows", () => ({
	showRecordingFocus: mocks.show,
	hideRecordingFocus: mocks.hide,
}));
vi.mock("../windowsWindowControl", () => ({ resolveWindowsWindowBounds: mocks.windows }));
vi.mock("../cursor/bounds", () => ({
	resolveLinuxWindowBounds: vi.fn(),
	resolveMacWindowBounds: vi.fn(),
}));
vi.mock("../utils", () => ({
	getScreen: () => ({ screenToDipRect: mocks.screenToDipRect }),
}));
vi.mock("./ffmpeg", () => ({ getDisplayBoundsForSource: vi.fn() }));

import { setWindowsWindowCaptureSize } from "../state";
import { recordingFocus } from "./focus";

const platform = process.platform;
afterEach(() => {
	recordingFocus.stop();
	setWindowsWindowCaptureSize(null);
	Object.defineProperty(process, "platform", { value: platform });
	vi.resetAllMocks();
});

it("keeps a Windows surround visible during recording when the telemetry bounds cache is empty", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const source = { id: "window:101:0", name: "Test window" };
	const bounds = { x: 100, y: 80, width: 800, height: 600 };
	mocks.windows.mockResolvedValue(bounds);
	await recordingFocus.start(source);
	expect(mocks.windows).toHaveBeenCalledWith(source);
	expect(mocks.show).toHaveBeenCalledWith(bounds, 38);
});

it("converts the fixed Windows surround as a single rectangle at a display edge", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const source = { id: "window:101:0", name: "Test window" };
	const rect = { x: 1000, y: 100, width: 920, height: 500 };
	mocks.screenToDipRect.mockReturnValue(rect);
	setWindowsWindowCaptureSize({
		sourceId: source.id,
		width: rect.width,
		height: rect.height,
		physicalOrigin: { x: rect.x, y: rect.y },
	});
	await recordingFocus.start(source);
	expect(mocks.windows).not.toHaveBeenCalled();
	expect(mocks.screenToDipRect).toHaveBeenCalledWith(null, rect);
	expect(mocks.show).toHaveBeenCalledWith(rect, 38);
});

it.each([
	[{ enabled: false, intensity: 25 }, 0],
	[{ enabled: true, intensity: 25 }, 25],
])("uses the saved dimming preference %j when recording starts", async (preference, intensity) => {
	const area = { x: 100, y: 80, width: 800, height: 600 };
	mocks.readAppSetting.mockImplementation((key) =>
		key === "recordingDisplayDimming" ? preference : undefined,
	);
	await recordingFocus.start({ id: "area:1", name: "Area", area });
	expect(mocks.show).toHaveBeenCalledWith(area, intensity);
});

it("respects the saved dimming preference on the next recording", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	mocks.readAppSetting.mockImplementation(
		(key) => key !== "recordly.application.dimOutsideRecording",
	);
	await recordingFocus.start({ id: "window:101:0", name: "Test window" });
	expect(mocks.readAppSetting).toHaveBeenCalledWith("recordly.application.dimOutsideRecording");
	expect(mocks.windows).not.toHaveBeenCalled();
	expect(mocks.show).not.toHaveBeenCalled();
});
