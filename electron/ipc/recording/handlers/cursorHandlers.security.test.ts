import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	trusted: vi.fn(() => true),
	pauseCursorCaptureAtBoundary: vi.fn(),
	resumeCursorCapture: vi.fn(),
	sampleCursorPoint: vi.fn(),
	writeCursorTelemetry: vi.fn(),
	normalizeCursorTelemetrySamples: vi.fn((value: unknown) => (Array.isArray(value) ? value : [])),
	getSystemCursorAssets: vi.fn(async () => ({
		default: { dataUrl: "data:image/png;base64,abc" },
	})),
	realpath: vi.fn(),
	allowed: vi.fn(),
	lstat: vi.fn(),
	readFile: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
	default: {
		realpath: mocks.realpath,
		lstat: mocks.lstat,
		readFile: mocks.readFile,
	},
}));

vi.mock("electron", () => ({
	app: {
		getPath: () => "/recordly-test",
		getAppPath: () => "/recordly-test",
	},
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
			mocks.handlers.set(channel, handler);
		},
	},
}));

vi.mock("../../../trustedRenderer", () => ({
	isTrustedRenderer: mocks.trusted,
}));

vi.mock("../../project/manager", () => ({ isAllowedLocalReadPath: mocks.allowed }));
vi.mock("../../cursor/telemetry", () => ({
	normalizeCursorTelemetrySamples: mocks.normalizeCursorTelemetrySamples,
	pauseCursorCaptureAtBoundary: mocks.pauseCursorCaptureAtBoundary,
	resumeCursorCapture: mocks.resumeCursorCapture,
	sampleCursorPoint: mocks.sampleCursorPoint,
	writeCursorTelemetry: mocks.writeCursorTelemetry,
}));

vi.mock("./systemCursorAssets", () => ({
	getSystemCursorAssets: mocks.getSystemCursorAssets,
}));

import { trackTypingWrite } from "../../cursor/typing";
import { setCurrentVideoPath } from "../../state";
import { registerCursorHandlers } from "./cursorHandlers";

const invoke = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!(...args);

describe("cursorHandlers IPC security and validation", () => {
	beforeEach(() => {
		mocks.handlers.clear();
		vi.clearAllMocks();
		mocks.trusted.mockReturnValue(true);
		setCurrentVideoPath(null);
		registerCursorHandlers();
	});

	it("allows the exact sidecar of an approved custom recording but rejects redirected files", async () => {
		const video = "/custom/recording.mp4";
		const sidecar = video + ".typing.json";
		const request = () => invoke("get-typing-telemetry", { sender: { id: 1 } }, video);
		mocks.allowed.mockImplementation((file: string) => file === video);
		mocks.realpath.mockImplementation(async (file: string) => file);
		mocks.lstat.mockResolvedValue({ isFile: () => true, size: 120 });
		const samples = [{ timeMs: 1000, cx: 0.2, cy: 0.4 }];
		mocks.readFile.mockResolvedValueOnce(JSON.stringify({ version: 2, samples }));
		await expect(request()).resolves.toEqual({ success: true, samples });
		expect(mocks.readFile).toHaveBeenCalledWith(sidecar, "utf8");
		mocks.realpath.mockImplementation(async (file: string) =>
			file === sidecar ? "/outside/activity.json" : file,
		);
		await expect(request()).resolves.toMatchObject({ success: false, samples: [] });
		expect(mocks.readFile).toHaveBeenCalledTimes(1);
	});
	it("waits for the recording's own activity write before resolving a missing sidecar", async () => {
		const video = "/custom/late.mp4";
		const samples = [{ timeMs: 1000, cx: 0.2, cy: 0.4 }];
		let ready = false;
		let finish!: () => void;
		const saving = trackTypingWrite(
			video,
			new Promise<void>((resolve) => {
				finish = () => {
					ready = true;
					resolve();
				};
			}),
		);
		mocks.allowed.mockReturnValue(true);
		mocks.realpath.mockImplementation(async (file: string) => {
			if (file.endsWith(".typing.json") && !ready)
				throw Object.assign(new Error("Missing"), { code: "ENOENT" });
			return file;
		});
		mocks.lstat.mockResolvedValue({ isFile: () => true, size: 120 });
		mocks.readFile.mockResolvedValueOnce(JSON.stringify({ version: 2, samples }));
		const read = invoke("get-typing-telemetry", {}, video);
		await expect(invoke("get-typing-telemetry", {}, "/custom/other.mp4")).resolves.toEqual({
			success: true,
			samples: [],
		});
		finish();
		await saving;
		await expect(read).resolves.toEqual({ success: true, samples });
	});
	it("rejects untrusted callers across all cursor IPC handlers", async () => {
		mocks.trusted.mockReturnValue(false);
		const untrustedEvent = { sender: { id: 99 } };

		await expect(invoke("get-system-cursor-assets", untrustedEvent)).rejects.toThrow(
			/Untrusted/,
		);
		expect(() => invoke("pause-cursor-capture", untrustedEvent, 100)).toThrow(/Untrusted/);
		expect(() => invoke("resume-cursor-capture", untrustedEvent, 200)).toThrow(/Untrusted/);
		await expect(
			invoke("get-cursor-telemetry", untrustedEvent, "/tmp/demo.mp4"),
		).rejects.toThrow(/Untrusted/);
		await expect(
			invoke("set-cursor-telemetry", untrustedEvent, "/tmp/demo.mp4", []),
		).rejects.toThrow(/Untrusted/);

		expect(mocks.getSystemCursorAssets).not.toHaveBeenCalled();
		expect(mocks.pauseCursorCaptureAtBoundary).not.toHaveBeenCalled();
		expect(mocks.resumeCursorCapture).not.toHaveBeenCalled();
		expect(mocks.sampleCursorPoint).not.toHaveBeenCalled();
		expect(mocks.readFile).not.toHaveBeenCalled();
		expect(mocks.writeCursorTelemetry).not.toHaveBeenCalled();
	});

	it("rejects non-array samples and non-string videoPath in set-cursor-telemetry without erasing telemetry", async () => {
		const trustedEvent = { sender: { id: 1 } };

		for (const badSamples of [null, undefined, "invalid", { length: 1 }, 42]) {
			await expect(
				invoke("set-cursor-telemetry", trustedEvent, "/tmp/demo.mp4", badSamples),
			).resolves.toMatchObject({
				success: false,
				samples: [],
				error: "Expected an array of cursor samples",
			});
		}

		await expect(
			invoke("set-cursor-telemetry", trustedEvent, { path: "/tmp/demo.mp4" }, []),
		).resolves.toMatchObject({
			success: false,
			samples: [],
			error: "Invalid video path",
		});

		expect(mocks.writeCursorTelemetry).not.toHaveBeenCalled();
	});

	it("rejects non-string videoPath in get-cursor-telemetry while preserving valid fallback and writes", async () => {
		const trustedEvent = { sender: { id: 1 } };

		await expect(invoke("get-cursor-telemetry", trustedEvent, 12345)).resolves.toMatchObject({
			success: false,
			samples: [],
			error: "Invalid video path",
		});
		expect(mocks.readFile).not.toHaveBeenCalled();

		setCurrentVideoPath("/tmp/recording.mp4");
		mocks.readFile.mockResolvedValueOnce(JSON.stringify([{ timeMs: 10, cx: 0.5, cy: 0.5 }]));
		await expect(invoke("get-cursor-telemetry", trustedEvent)).resolves.toEqual({
			success: true,
			samples: [{ timeMs: 10, cx: 0.5, cy: 0.5 }],
		});
		expect(mocks.readFile).toHaveBeenCalledWith("/tmp/recording.mp4.cursor.json", "utf-8");

		mocks.writeCursorTelemetry.mockResolvedValueOnce([]);
		await expect(invoke("set-cursor-telemetry", trustedEvent, undefined, [])).resolves.toEqual({
			success: true,
			samples: [],
		});
		expect(mocks.writeCursorTelemetry).toHaveBeenCalledWith("/tmp/recording.mp4", []);
	});
});
