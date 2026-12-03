import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as state from "../state";
import {
	attachWindowsCaptureLifecycle,
	waitForWindowsCaptureStart,
	waitForWindowsCaptureStop,
} from "./windows";

const { setWindowsCaptureOutputBuffer, setWindowsCaptureTargetPath } = state;

const windowsCaptureSource = readFileSync(
	fileURLToPath(new URL("../../native/wgc-capture/src/wgc_session.cpp", import.meta.url)),
	"utf8",
);
const windowsCaptureMain = readFileSync(
	new URL("../../native/wgc-capture/src/main.cpp", import.meta.url),
	"utf8",
);

vi.mock("electron", () => ({
	app: {
		getPath: () => "C:\\RecordlyTest",
	},
	BrowserWindow: {
		getAllWindows: () => [],
	},
}));
vi.mock("../register/exportDiagnostics", () => ({
	recordNativeCaptureProcessDiagnostic: vi.fn(),
}));

class FakeCaptureProcess extends EventEmitter {
	stdout = new PassThrough();
	stderr = new PassThrough();
	stdin = new PassThrough();
	killed = false;

	kill = vi.fn(() => {
		this.killed = true;
		return true;
	});
}

describe("waitForWindowsCaptureStart", () => {
	it("reads the encoded dimensions before the split start marker", async () => {
		const proc = new FakeCaptureProcess();
		const started = waitForWindowsCaptureStart(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStart>[0],
		);
		proc.stdout.write("CAPTURE_SIZE:764x");
		proc.stdout.write("562\r\nRecording star");
		proc.stdout.write("ted\r\n");
		await expect(started).resolves.toEqual({
			captureSize: { width: 764, height: 562 },
			systemAudioCaptureUnavailable: false,
		});
	});

	it("reads the fixed recording origin on a display with negative screen coordinates", async () => {
		const proc = new FakeCaptureProcess();
		const started = waitForWindowsCaptureStart(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStart>[0],
		);
		proc.stdout.write("CAPTURE_ORIGIN:-1801,");
		proc.stdout.write("50\r\nCAPTURE_SIZE:1702x652\r\nRecording started\r\n");
		await expect(started).resolves.toEqual({
			captureSize: { width: 1702, height: 652, physicalOrigin: { x: -1801, y: 50 } },
			systemAudioCaptureUnavailable: false,
		});
	});

	it("accepts legacy start events without dimensions", async () => {
		const proc = new FakeCaptureProcess();
		const started = waitForWindowsCaptureStart(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStart>[0],
		);
		proc.stdout.write("Recording started\r\n");
		await expect(started).resolves.toEqual({
			captureSize: null,
			systemAudioCaptureUnavailable: false,
		});
	});

	it("reports a split system audio marker from stdout before recording starts", async () => {
		const proc = new FakeCaptureProcess();
		const started = waitForWindowsCaptureStart(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStart>[0],
		);
		proc.stdout.write("SYSTEM_AUDIO_CAPTURE_UN");
		proc.stderr.write("WASAPI did not start\r\n");
		proc.stdout.write("AVAILABLE\r\nRecording started\r\n");
		await expect(started).resolves.toEqual({
			captureSize: null,
			systemAudioCaptureUnavailable: true,
		});
	});

	it("includes stderr flushed after exit when the selected window handle is stale", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer("");
		const started = waitForWindowsCaptureStart(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStart>[0],
		);
		proc.emit("exit", 1);
		setWindowsCaptureOutputBuffer("ERROR: Invalid window handle 42\n");
		proc.emit("close", 1);
		await expect(started).rejects.toThrow("Invalid window handle");
		setWindowsCaptureOutputBuffer("");
	});
});

describe("waitForWindowsCaptureStop", () => {
	beforeEach(() => {
		setWindowsCaptureOutputBuffer("");
		setWindowsCaptureTargetPath(null);
	});

	it("resolves the helper output path when the process closes cleanly", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer("Recording stopped. Output path: C:\\Recordly\\capture.mp4");

		const stopped = waitForWindowsCaptureStop(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
			1000,
		);
		proc.emit("close", 0);

		await expect(stopped).resolves.toBe("C:\\Recordly\\capture.mp4");
		expect(proc.kill).not.toHaveBeenCalled();
	});

	it("accepts a finalized interrupted take even though the helper exits with an error", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer(
			"CAPTURE_INTERRUPTED: WGC source failed\nRecording interrupted. Output path: C:\\Recordly\\capture.mp4\n",
		);
		const stopped = waitForWindowsCaptureStop(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
			1000,
		);
		proc.emit("close", 1);
		await expect(stopped).resolves.toBe("C:\\Recordly\\capture.mp4");
	});

	it("resolves the fallback target path when the helper closes cleanly without output path", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer("Recording stopped without output path");
		setWindowsCaptureTargetPath("C:\\Recordly\\fallback.mp4");

		const stopped = waitForWindowsCaptureStop(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
			1000,
		);
		proc.emit("close", 0);

		await expect(stopped).resolves.toBe("C:\\Recordly\\fallback.mp4");
		expect(proc.kill).not.toHaveBeenCalled();
	});

	it("rejects with helper output when the helper exits with a non-zero code", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer("Encoder error: insufficient memory");

		const stopped = waitForWindowsCaptureStop(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
			1000,
		);
		proc.emit("close", 1);

		await expect(stopped).rejects.toThrow("Encoder error: insufficient memory");
		expect(proc.kill).not.toHaveBeenCalled();
	});

	it("rejects when the helper emits an error", async () => {
		const proc = new FakeCaptureProcess();
		const error = new Error("spawn failed");

		const stopped = waitForWindowsCaptureStop(
			proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
			1000,
		);
		proc.emit("error", error);

		await expect(stopped).rejects.toBe(error);
		expect(proc.kill).not.toHaveBeenCalled();
	});

	it("kills the helper and rejects when stop never completes", async () => {
		const proc = new FakeCaptureProcess();

		await expect(
			waitForWindowsCaptureStop(
				proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
				5,
			),
		).rejects.toThrow("Timed out waiting for native Windows capture to stop");
		expect(proc.kill).toHaveBeenCalledTimes(1);
	});

	it("includes the latest recognized helper stage in stop timeout diagnostics", async () => {
		const proc = new FakeCaptureProcess();
		setWindowsCaptureOutputBuffer(
			"WGC_STAGE: resuming\r\nWGC_STAGE: closing frame pool\r\nWGC_STAGE: unexpected output\r\n",
		);

		await expect(
			waitForWindowsCaptureStop(
				proc as unknown as Parameters<typeof waitForWindowsCaptureStop>[0],
				5,
			),
		).rejects.toThrow(
			"Timed out waiting for native Windows capture to stop (last helper stage: closing frame pool)",
		);
		expect(proc.kill).toHaveBeenCalledTimes(1);
	});
});

it("records an unexpected helper exit before attempting to recover its recording", () => {
	const proc = new FakeCaptureProcess();
	const capture = proc as unknown as Parameters<typeof attachWindowsCaptureLifecycle>[0];
	state.setWindowsCaptureProcess(capture);
	state.setWindowsNativeCaptureActive(true);
	state.setNativeScreenRecordingActive(true);
	state.setWindowsCaptureStopRequested(false);
	setWindowsCaptureOutputBuffer("WGC_STAGE: closing frame pool\n");
	try {
		const interrupted = vi.fn(() => {
			expect(state.lastNativeCaptureDiagnostics).toMatchObject({
				backend: "windows-wgc",
				phase: "stop",
				helperClosed: true,
				helperExitCode: 7,
				processOutput: "WGC_STAGE: closing frame pool",
			});
		});
		attachWindowsCaptureLifecycle(capture, interrupted);
		proc.emit("close", 7, null);
		expect(state.nativeScreenRecordingActive).toBe(false);
		expect(interrupted).toHaveBeenCalledOnce();
	} finally {
		state.setWindowsCaptureProcess(null);
		state.setWindowsNativeCaptureActive(false);
		state.setNativeScreenRecordingActive(false);
		state.setLastNativeCaptureDiagnostics(null);
		setWindowsCaptureOutputBuffer("");
	}
});

describe("native Windows window capture", () => {
	it("uses a capture item for the selected window", () => {
		expect(windowsCaptureSource).toContain("interop->CreateForWindow(");
		expect(windowsCaptureSource).not.toContain("MonitorFromWindow(");
	});

	it("polls for auxiliary popup frames only during native capture", () => {
		const loop = windowsCaptureMain.slice(
			windowsCaptureMain.indexOf("while (!session.hasFatalError())"),
			windowsCaptureMain.indexOf("session.stopCapture();"),
		);
		expect(loop).toContain("session.pollWindowPopups();");
		const popupSession = windowsCaptureSource.slice(
			windowsCaptureSource.indexOf("void WgcSession::startPopupCapture()"),
			windowsCaptureSource.indexOf("void WgcSession::stopPopupCapture()"),
		);
		expect(popupSession).toContain("createCaptureItemForMonitor(popupGeometry_.monitor)");
		expect(popupSession).not.toContain("IsBorderRequired(false)");
	});

	it("recreates the frame pool for the captured window size", () => {
		expect(windowsCaptureSource).toContain("recreateFramePoolIfNeeded(contentSize)");
		expect(windowsCaptureSource).toContain(
			"frameCallback_(texture.Get(), contentSize.Width, contentSize.Height, frameTimeHns, {})",
		);
	});

	it("does not wait for the encoder while the capture session holds live frames", () => {
		const captureClosed = windowsCaptureMain.indexOf("session.stopCapture();");
		expect(captureClosed).toBeGreaterThan(0);
		const beforeClose = windowsCaptureMain.slice(0, captureClosed);
		expect(beforeClose).not.toMatch(/encoder\.(?:writeFrameSync|drain|finalize)\(/);
		expect(windowsCaptureMain.slice(captureClosed)).toContain("encoder.drain();");
	});

	it("finishes any pending clean window frame after draining live frames and before final padding", () => {
		const captureClosed = windowsCaptureMain.indexOf("session.stopCapture();");
		const drain = windowsCaptureMain.indexOf("encoder.drain();", captureClosed);
		const finishCleanFrame = windowsCaptureMain.indexOf("session.finishPendingWindowFrame(");
		const pad = windowsCaptureMain.indexOf("encoder.extendLastFrameTo(");
		expect(drain).toBeGreaterThan(captureClosed);
		expect(finishCleanFrame).toBeGreaterThan(drain);
		expect(pad).toBeGreaterThan(finishCleanFrame);
	});
});
