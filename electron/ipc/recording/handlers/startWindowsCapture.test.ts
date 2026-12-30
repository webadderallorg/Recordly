import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { getMonitorHandles, getMonitorLayoutKey } from "../../monitorResolver";
import { setWindowsCaptureProcess } from "../../state";
import { waitForWindowsCaptureStart } from "../windows";
import type { RecordingHandlerContext } from "./handlerContext";
import { startWindowsCapture } from "./startWindowsCapture";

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

it("reports split loopback failure markers once while video recording continues", async () => {
	const proc = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
	});
	const context = {
		windowsInterruptedRecovery: { current: null },
		recordingProcessGuard: { track: (child: unknown) => child },
		ownerRecovery: { sessionToken: 1, captureExited: vi.fn() },
	} as unknown as RecordingHandlerContext;
	const changed = vi.fn();
	vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ReturnType<typeof spawn>);
	vi.mocked(waitForWindowsCaptureStart).mockResolvedValueOnce({
		captureSize: null,
		systemAudioCaptureUnavailable: false,
	});
	try {
		const started = await startWindowsCapture(
			context,
			{ id: "window:123:0", name: "Editor" },
			{ capturesSystemAudio: true },
			changed,
		);
		expect(started).toMatchObject({ success: true });
		proc.stderr.write("SYSTEM_AUDIO_CAP");
		expect(changed).not.toHaveBeenCalled();
		proc.stderr.write("TURE_FAILED\r\nSYSTEM_AUDIO_CAPTURE_FAILED\n");
		expect(changed).toHaveBeenCalledExactlyOnceWith(false);
		proc.stderr.write("SYSTEM_AUDIO_CAPTURE_RECOVERED\nSYSTEM_AUDIO_CAPTURE_RECOVERED\n");
		proc.stderr.write("SYSTEM_AUDIO_CAPTURE_FAILED\n");
		expect(changed.mock.calls).toEqual([[false], [true], [false]]);
	} finally {
		proc.stdout.end();
		proc.stderr.end();
		setWindowsCaptureProcess(null);
	}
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
