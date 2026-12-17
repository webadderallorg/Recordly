import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closedCaptureStatus, prepareAgentCapture, registerCaptureReceipts } from "./agentCapture";

const mocks = vi.hoisted(() => ({
	on: vi.fn(),
	permission: vi.fn(() => "granted"),
	state: {
		isCursorCaptureActive: false,
		nativeScreenRecordingActive: false,
		windowsNativeCaptureActive: false,
		ffmpegScreenRecordingActive: false,
		setSelectedSource: vi.fn(),
	},
	selection: vi.fn(async (source: unknown) => source),
	sources: vi.fn(async () => [
		{ id: "screen:2:0", display_id: "2", name: "Screen", thumbnail: "secret" },
	]),
}));
vi.mock("electron", () => ({
	ipcMain: { on: mocks.on },
	systemPreferences: { getMediaAccessStatus: mocks.permission },
}));
vi.mock("./trustedRenderer", () => ({ isTrustedRenderer: () => true }));
vi.mock("./windows", () => ({ getHudOverlayWindow: () => ({ webContents: "hud" }) }));
vi.mock("./ipc/capturePickerSources", () => ({ listCapturePickerWindows: async () => [] }));
vi.mock("./ipc/captureSelection", () => ({ validateCaptureSource: mocks.selection }));
vi.mock("./ipc/cursor/bounds", () => ({ stopWindowBoundsCapture: vi.fn() }));
vi.mock("./ipc/register/sources", () => ({
	broadcastSelectedSourceChange: vi.fn(),
	getDesktopSources: mocks.sources,
}));
vi.mock("./ipc/state", () => mocks.state);
vi.mock("./ipc/utils", () => ({
	getScreen: () => ({
		getAllDisplays: () => [{ id: 2, bounds: { x: 0, y: 0, width: 1024, height: 768 } }],
	}),
}));

const platform = process.platform;
beforeEach(() => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.clearAllMocks();
});
afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
	mocks.state.isCursorCaptureActive = false;
});

async function list() {
	const request = { op: "list", sources: [] as { sourceId: string; region: boolean }[] };
	await prepareAgentCapture(request);
	expect(JSON.stringify(request.sources)).not.toContain("secret");
	return request.sources[0];
}

it("rejects unavailable permissions before enumeration", async () => {
	mocks.permission.mockReturnValueOnce("denied");
	await expect(list()).rejects.toThrow(/System Settings/);
	expect(mocks.sources).not.toHaveBeenCalled();
});
it("revalidates the exact source and never broadens rejected areas", async () => {
	const { sourceId } = await list();
	const area = { x: 2, y: 4, width: 50, height: 60 };
	await prepareAgentCapture({ op: "start", sourceId, area });
	expect(mocks.state.setSelectedSource).toHaveBeenCalledWith(
		expect.objectContaining({ id: "area:2", area }),
	);
	mocks.selection.mockResolvedValueOnce(null);
	await expect(prepareAgentCapture({ op: "start", sourceId, area })).rejects.toThrow(
		/unavailable/,
	);
	expect(mocks.state.setSelectedSource).toHaveBeenCalledTimes(1);
});
it("guards busy, disconnected and stale starts", async () => {
	const { sourceId } = await list();
	const start = { op: "start", sourceId };
	await expect(prepareAgentCapture(start, () => false)).rejects.toThrow(/disconnected/);
	mocks.sources.mockResolvedValueOnce([]);
	await expect(prepareAgentCapture(start)).rejects.toThrow(/changed/);
	mocks.state.isCursorCaptureActive = true;
	await expect(prepareAgentCapture(start)).rejects.toThrow(/already active/);
	expect(mocks.state.setSelectedSource).not.toHaveBeenCalled();
});
it("offers fractional crop only for non-Mac displays", async () => {
	const region = { x: 0, y: 0, width: 0.5, height: 0.5 };
	const { sourceId } = await list();
	await expect(prepareAgentCapture({ op: "start", sourceId, region })).rejects.toThrow(/Region/);
	for (const platform of ["win32", "linux"]) {
		Object.defineProperty(process, "platform", { value: platform });
		expect((await list()).region).toBe(true);
		for (const invalid of [null, false, {}, { ...region, x: 0.9 }])
			await expect(
				prepareAgentCapture({ op: "start", sourceId, region: invalid }),
			).rejects.toThrow(/region/);
		expect(mocks.state.setSelectedSource).not.toHaveBeenCalled();
		await expect(prepareAgentCapture({ op: "start", sourceId, area: region })).rejects.toThrow(
			/Mac/,
		);
	}
});

it("retains the last trusted main-video receipt after the HUD closes", async () => {
	registerCaptureReceipts();
	const onReceipt = mocks.on.mock.calls[0][1];
	const completed = { recordingId: crypto.randomUUID(), fileName: "take.mp4" };
	onReceipt({ sender: "foreign" }, completed);
	onReceipt({ sender: "hud" }, { ...completed, fileName: "/private/take.mp4" });
	expect(closedCaptureStatus().completed).toBeUndefined();
	onReceipt({ sender: "hud" }, completed);
	expect(closedCaptureStatus().completed).toEqual(completed);
	const status = { op: "status" };
	await prepareAgentCapture(status);
	expect(status).toMatchObject({ lastReceipt: completed });
	onReceipt({ sender: "hud" }, { recordingId: crypto.randomUUID(), fileName: "second.mp4" });
	expect(closedCaptureStatus(completed.recordingId).completed).toEqual(completed);
	const prior = { op: "status", recordingId: completed.recordingId };
	await prepareAgentCapture(prior);
	expect(prior).toMatchObject({ lastReceipt: completed });
});
