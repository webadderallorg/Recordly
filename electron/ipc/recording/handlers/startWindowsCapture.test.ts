import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { getTempStorageDir } from "../../../storageLocations";
import { getMonitorHandles, getMonitorLayoutKey } from "../../monitorResolver";
import { setWindowsCaptureProcess } from "../../state";
import { waitForWindowsCaptureStart } from "../windows";
import type { RecordingHandlerContext } from "./handlerContext";
import { startWindowsCapture } from "./startWindowsCapture";

vi.mock("../../../storageLocations", () => ({ getTempStorageDir: vi.fn(async () => "/tmp") }));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));
vi.mock("../../monitorResolver", () => ({
	getMonitorHandles: vi.fn(),
	getMonitorLayoutKey: vi.fn(),
}));
vi.mock("../../paths/binaries", () => ({
	getWindowsCaptureExePath: () => "/tmp/wgc-capture.exe",
}));
vi.mock("../../utils", () => {
	const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
	return {
		getRecordingsDir: async () => "/tmp",
		getScreen: () => ({
			getAllDisplays: () => [display],
			getPrimaryDisplay: () => display,
		}),
	};
});
vi.mock("../diagnostics", () => ({ recordNativeCaptureDiagnostics: vi.fn() }));
vi.mock("../windows", () => ({
	attachWindowsCaptureLifecycle: vi.fn(),
	isNativeWindowsCaptureAvailable: async () => true,
	recoverNativeWindowsCaptureOutput: vi.fn(),
	waitForWindowsCaptureStart: vi.fn(),
}));

it("asks the user to reselect instead of spawning capture with stale display bounds", async () => {
	vi.mocked(getMonitorLayoutKey).mockReturnValueOnce("original").mockReturnValue("changed");
	vi.mocked(getMonitorHandles).mockResolvedValue([
		{ handle: 202, x: 0, y: 0, width: 1920, height: 1080 },
	]);
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: vi.fn() },
	} as unknown as RecordingHandlerContext;

	await expect(
		startWindowsCapture(context, { id: "screen:1:0", display_id: "1", name: "Display 1" }),
	).resolves.toEqual({ success: false, displayChanged: true });
	expect(spawn).not.toHaveBeenCalled();
});

it("keeps the video and both audio tracks together if the temp folder changes during display lookup", async () => {
	const folder = path.resolve("Tạm");
	vi.mocked(getTempStorageDir).mockResolvedValue(folder);
	vi.mocked(getMonitorLayoutKey).mockReturnValue("same");
	vi.mocked(getMonitorHandles).mockImplementationOnce(async () => {
		vi.mocked(getTempStorageDir).mockResolvedValue(path.resolve("new"));
		return [{ handle: 202, x: 0, y: 0, width: 1920, height: 1080 }];
	});
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: (proc: unknown) => proc },
		ownerRecovery: { sessionToken: 1, captureExited: vi.fn() },
	} as unknown as RecordingHandlerContext;
	const proc = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
	});
	vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ReturnType<typeof spawn>);
	vi.mocked(waitForWindowsCaptureStart).mockResolvedValueOnce({
		captureSize: null,
		systemAudioCaptureUnavailable: false,
	});
	vi.stubEnv("RECORDLY_WINDOWS_MIC_CAPTURE", "native");
	try {
		expect(
			await startWindowsCapture(
				context,
				{ id: "screen:1:0", display_id: "1", name: "Display 1" },
				{ capturesMicrophone: true, capturesSystemAudio: true },
			),
		).toMatchObject({ success: true });
		const config = JSON.parse(String(vi.mocked(spawn).mock.lastCall?.[1]?.[0]));
		for (const file of [config.outputPath, config.audioOutputPath, config.micOutputPath])
			expect(path.dirname(file)).toBe(folder);
	} finally {
		proc.stdout.end();
		proc.stderr.end();
		setWindowsCaptureProcess(null);
		vi.mocked(getTempStorageDir).mockResolvedValue("/tmp");
		vi.unstubAllEnvs();
	}
});

it("disables hardware encoding on the next take after repeated sink writer failures", async () => {
	const source = { id: "window:123:0", name: "Editor" };
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: (proc: unknown) => proc },
		ownerRecovery: { sessionToken: 1, captureExited: vi.fn() },
	} as unknown as RecordingHandlerContext;
	vi.mocked(waitForWindowsCaptureStart).mockResolvedValue({
		captureSize: null,
		systemAudioCaptureUnavailable: false,
	});
	async function start(marker: string) {
		const proc = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
		});
		vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ReturnType<typeof spawn>);
		try {
			expect(await startWindowsCapture(context, source)).toMatchObject({ success: true });
			proc.stdout.write(marker.slice(0, 8));
			proc.stdout.end(marker.slice(8) + "\r\n");
			return JSON.parse(String(vi.mocked(spawn).mock.lastCall?.[1]?.[0]));
		} finally {
			proc.stderr.end();
			setWindowsCaptureProcess(null);
		}
	}
	expect(await start("ERROR: WriteSample failed: 0x80004005")).toMatchObject({
		softwareEncoder: false,
	});
	expect(await start("ENCODER_WRITE_FAILED")).toMatchObject({ softwareEncoder: false });
	expect(await start("Recording started")).toMatchObject({
		softwareEncoder: true,
		windowHandle: 123,
	});
});

it("keeps the chosen window and tries software encoding on the next take after a startup crash", async () => {
	vi.resetModules();
	const { startWindowsCapture: start } = await import("./startWindowsCapture");
	const state = await import("../../state");
	const source = { id: "window:123:0", name: "Editor" };
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: (proc: unknown) => proc },
		ownerRecovery: { sessionToken: 1, captureExited: vi.fn() },
	} as unknown as RecordingHandlerContext;
	const calls = vi.mocked(spawn).mock.calls.length;
	const proc = () =>
		Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: vi.fn(),
			exitCode: 3221225477,
		}) as unknown as ReturnType<typeof spawn>;
	vi.mocked(spawn).mockReturnValueOnce(proc()).mockReturnValueOnce(proc());
	vi.mocked(waitForWindowsCaptureStart)
		.mockRejectedValueOnce(new Error("helper crashed"))
		.mockResolvedValueOnce({ captureSize: null, systemAudioCaptureUnavailable: false });
	try {
		expect(await start(context, source)).toMatchObject({
			success: false,
			message: expect.stringContaining("software encoding"),
		});
		expect(spawn).toHaveBeenCalledTimes(calls + 1);
		state.setWindowsCaptureProcess(null);
		expect(await start(context, source)).toMatchObject({ success: true });
		expect(JSON.parse(String(vi.mocked(spawn).mock.lastCall?.[1]?.[0]))).toMatchObject({
			windowHandle: 123,
			softwareEncoder: true,
		});
	} finally {
		state.setWindowsCaptureProcess(null);
	}
});
