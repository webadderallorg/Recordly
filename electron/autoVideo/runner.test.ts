import { describe, expect, it, vi } from "vitest";

import type { AutoVideoScript, AutoVideoStep } from "../../src/lib/autoVideo/script";
import {
	type AutoVideoDriver,
	AutoVideoRun,
	type AutoVideoRunnerDeps,
	abortableSleep,
	DEFAULT_AUTO_VIDEO_TIMINGS,
	describeStep,
} from "./runner";

function script(steps: AutoVideoStep[], stepDelayMs = 0): AutoVideoScript {
	return { version: 1, stepDelayMs, steps };
}

function createHarness(
	options: {
		hasSource?: boolean;
		recording?: boolean;
		startsRecording?: boolean;
		driver?: Partial<AutoVideoDriver>;
		startDriver?: () => Promise<AutoVideoDriver>;
		/** Caps sleeps so tests run fast. */
		sleepCapMs?: number;
		now?: () => number;
	} = {},
) {
	const calls: string[] = [];
	const driver: AutoVideoDriver = {
		move: vi.fn(async (x: number, y: number) => void calls.push(`move ${x},${y}`)),
		click: vi.fn(async (step) => void calls.push(`click ${step.x},${step.y}`)),
		type: vi.fn(async (text: string) => void calls.push(`type ${text}`)),
		key: vi.fn(async (combo) => void calls.push(`key ${combo.key}`)),
		scroll: vi.fn(async (_dx: number, dy: number) => void calls.push(`scroll ${dy}`)),
		stop: vi.fn(() => void calls.push("driver stop")),
		...options.driver,
	};

	// The run is created below; the deps reach it through this holder.
	const holder: { run?: AutoVideoRun } = {};
	const deps: AutoVideoRunnerDeps = {
		startDriver: options.startDriver ?? (async () => driver),
		hasCaptureSource: () => options.hasSource ?? true,
		requestStartRecording: vi.fn(() => {
			calls.push("start recording");
			if (options.startsRecording ?? true) {
				queueMicrotask(() => holder.run?.setRecordingState(true));
			}
		}),
		requestStopRecording: vi.fn(() => {
			calls.push("stop recording");
			queueMicrotask(() => holder.run?.setRecordingState(false));
		}),
		openUrl: vi.fn(async (url: string) => void calls.push(`open ${url}`)),
		openApp: vi.fn(async (app: string) => void calls.push(`open app ${app}`)),
		addZoomMarker: vi.fn(() => {
			calls.push("zoom");
			return true;
		}),
		onStepsFinished: vi.fn(() => void calls.push("steps finished")),
		sleep: (ms, signal) => abortableSleep(Math.min(ms, options.sleepCapMs ?? 5), signal),
		now: options.now,
	};

	const run = new AutoVideoRun(deps, {
		recording: options.recording,
		timings: {
			recordingStartTimeoutMs: 50,
			recordingStopTimeoutMs: 50,
			leadInMs: 0,
			leadOutMs: 0,
		},
	});
	holder.run = run;
	return { run, deps, driver, calls };
}

describe("AutoVideoRun", () => {
	it("records the script's steps between starting and stopping the recording", async () => {
		const { run, calls } = createHarness();
		const result = await run.run(
			script([
				{ type: "open", url: "https://example.com" },
				{ type: "open", app: "Safari" },
				{ type: "move", x: 1, y: 2, durationMs: 0 },
				{ type: "click", x: 3, y: 4, button: "left", count: 1, moveDurationMs: 0 },
				{ type: "type", text: "hi", delayMs: 0 },
				{ type: "key", combo: { key: "enter", modifiers: [] } },
				{ type: "scroll", dx: 0, dy: 3 },
				{ type: "wait", ms: 1 },
				{ type: "zoom" },
			]),
		);

		expect(result).toEqual({ status: "completed", recorded: true });
		expect(calls).toEqual([
			"start recording",
			"open https://example.com",
			"open app Safari",
			"move 1,2",
			"click 3,4",
			"type hi",
			"key enter",
			"scroll 3",
			"zoom",
			"steps finished",
			"driver stop",
			"stop recording",
		]);
	});

	it("refuses to run without a capture source or while already recording", async () => {
		const noSource = createHarness({ hasSource: false });
		await expect(noSource.run.run(script([{ type: "zoom" }]))).resolves.toMatchObject({
			status: "failed",
			error: "Choose a screen or window to record in Recordly before running a script",
			recorded: false,
		});
		expect(noSource.calls).toEqual([]);

		const busy = createHarness({ recording: true });
		await expect(busy.run.run(script([{ type: "zoom" }]))).resolves.toMatchObject({
			status: "failed",
			error: "Stop the current recording before running a script",
		});
		// The user's own recording is left alone.
		expect(busy.calls).toEqual([]);
	});

	it("does not start recording when the input driver cannot start", async () => {
		const { run, calls } = createHarness({
			startDriver: async () => {
				throw new Error("Recordly needs the Accessibility permission");
			},
		});
		await expect(run.run(script([{ type: "zoom" }]))).resolves.toEqual({
			status: "failed",
			error: "Recordly needs the Accessibility permission",
			recorded: false,
			stepIndex: null,
		});
		expect(calls).toEqual([]);
	});

	it("fails when the recorder never starts", async () => {
		const { run, calls } = createHarness({ startsRecording: false });
		await expect(run.run(script([{ type: "zoom" }]))).resolves.toMatchObject({
			status: "failed",
			error: "Recording did not start. Check Recordly for an error, then try again.",
			recorded: false,
		});
		expect(calls).toEqual(["start recording", "driver stop"]);
	});

	it("stops the recording and reports the step that failed", async () => {
		const { run, calls } = createHarness({
			driver: {
				click: vi.fn(async () => {
					throw new Error("button must be left, right or middle");
				}),
			},
		});
		const result = await run.run(
			script([
				{ type: "zoom" },
				{ type: "click", x: 5, y: 6, button: "left", count: 1, moveDurationMs: 0 },
				{ type: "zoom" },
			]),
		);

		expect(result).toEqual({
			status: "failed",
			error: "Step 2 (left click at 5, 6) failed: button must be left, right or middle",
			recorded: true,
			stepIndex: 1,
		});
		expect(calls).toEqual(["start recording", "zoom", "driver stop", "stop recording"]);
	});

	it("aborts mid-step by stopping the driver, and keeps the partial recording", async () => {
		let rejectTyping!: (error: Error) => void;
		const harness = createHarness({
			driver: {
				type: vi.fn(
					() =>
						new Promise<void>((_resolve, reject) => {
							rejectTyping = reject;
						}),
				),
				stop: vi.fn(() => {
					harness.calls.push("driver stop");
					rejectTyping?.(new Error("Input driver stopped"));
				}),
			},
		});
		const result = harness.run.run(script([{ type: "type", text: "long text", delayMs: 0 }]));
		await vi.waitFor(() => expect(harness.driver.type).toHaveBeenCalled());
		harness.run.abort("Stopped with ⌘⇧Esc");

		await expect(result).resolves.toEqual({
			status: "aborted",
			reason: "Stopped with ⌘⇧Esc",
			recorded: true,
			stepIndex: 0,
		});
		expect(harness.calls).toEqual(["start recording", "driver stop", "stop recording"]);
	});

	it("aborts when someone else stops the recording", async () => {
		const harness = createHarness({ sleepCapMs: 60_000 });
		const result = harness.run.run(script([{ type: "wait", ms: 60_000 }]));
		await vi.waitFor(() => expect(harness.deps.requestStartRecording).toHaveBeenCalled());
		// Let the recorder report that it started, so the run is waiting on the step.
		await new Promise((resolve) => setTimeout(resolve, 10));
		harness.run.setRecordingState(false);

		await expect(result).resolves.toMatchObject({
			status: "aborted",
			reason: "The recording was stopped",
			recorded: true,
		});
		expect(harness.deps.requestStopRecording).not.toHaveBeenCalled();
	});

	it("stops a recording that starts only after the run gave up", async () => {
		const harness = createHarness({ startsRecording: false });
		const result = harness.run.run(script([{ type: "zoom" }]));
		await vi.waitFor(() => expect(harness.deps.requestStartRecording).toHaveBeenCalled());
		harness.run.abort("Stopped with ⌘⇧Esc");
		await expect(result).resolves.toMatchObject({ status: "aborted", recorded: false });
		expect(harness.deps.requestStopRecording).not.toHaveBeenCalled();

		// The countdown finishes and the recorder starts anyway.
		harness.run.setRecordingState(true);
		expect(harness.deps.requestStopRecording).toHaveBeenCalledTimes(1);
	});

	it("leaves a recording alone once the late-start window has passed", async () => {
		let now = 0;
		const harness = createHarness({ startsRecording: false, now: () => now });
		const result = harness.run.run(script([{ type: "zoom" }]));
		await vi.waitFor(() => expect(harness.deps.requestStartRecording).toHaveBeenCalled());
		harness.run.abort("Stopped with ⌘⇧Esc");
		await result;

		now = DEFAULT_AUTO_VIDEO_TIMINGS.lateStartGraceMs + 1;
		harness.run.setRecordingState(true);
		expect(harness.deps.requestStopRecording).not.toHaveBeenCalled();
	});

	it("never stops a later recording when the recorder did not start", async () => {
		const harness = createHarness({ startsRecording: false });
		await expect(harness.run.run(script([{ type: "zoom" }]))).resolves.toMatchObject({
			status: "failed",
		});

		// The user starts recording by hand afterwards.
		harness.run.setRecordingState(true);
		expect(harness.deps.requestStopRecording).not.toHaveBeenCalled();
	});

	it("never stops a later recording when the start request could not be sent", async () => {
		const harness = createHarness();
		vi.mocked(harness.deps.requestStartRecording).mockImplementation(() => {
			throw new Error("Open Recordly's recording controls before running a script");
		});
		await expect(harness.run.run(script([{ type: "zoom" }]))).resolves.toMatchObject({
			status: "failed",
			error: "Open Recordly's recording controls before running a script",
			recorded: false,
		});

		harness.run.setRecordingState(true);
		expect(harness.deps.requestStopRecording).not.toHaveBeenCalled();
	});
});

describe("describeStep", () => {
	it("summarises steps for error messages", () => {
		expect(
			describeStep({ type: "key", combo: { key: "4", modifiers: ["shift", "cmd"] } }),
		).toBe("press shift+cmd+4");
		expect(describeStep({ type: "open", app: "Safari" })).toBe("open Safari");
		expect(describeStep({ type: "type", text: "secret", delayMs: 0 })).toBe("type text");
	});
});
