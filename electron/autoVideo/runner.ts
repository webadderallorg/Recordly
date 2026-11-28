import type { AutoVideoScript, AutoVideoStep } from "../../src/lib/autoVideo/script";
import type { AutoVideoInputDriverClient } from "./inputDriverClient";

/**
 * Runs an auto-video script: starts a recording through Recordly's normal
 * recorder, performs each step with the input driver, then stops the
 * recording so it opens in the editor like any other recording.
 *
 * The runner has no Electron imports; everything that touches the app is
 * passed in, so it can be tested without a real recorder or input driver.
 */

export type AutoVideoDriver = Pick<
	AutoVideoInputDriverClient,
	"move" | "click" | "type" | "key" | "scroll" | "stop"
>;

export interface AutoVideoRunnerDeps {
	startDriver(): Promise<AutoVideoDriver>;
	hasCaptureSource(): boolean;
	/** Asks the recorder to start, exactly like pressing Record. */
	requestStartRecording(): void;
	/** Asks the recorder to stop, exactly like the tray's Stop Recording. */
	requestStopRecording(): void;
	openUrl(url: string): Promise<void>;
	openApp(app: string): Promise<void>;
	/** Adds a manual zoom marker at the cursor. Returns false if none was added. */
	addZoomMarker(): boolean;
	/**
	 * Called once every step has run, just before the recording is stopped.
	 * Not called when the run fails or is aborted.
	 */
	onStepsFinished?(): void;
	sleep?(ms: number, signal: AbortSignal): Promise<void>;
	now?(): number;
}

export interface AutoVideoRunTimings {
	/** How long the recorder may take to start, including its countdown. */
	recordingStartTimeoutMs: number;
	recordingStopTimeoutMs: number;
	/** Pause after recording starts, before the first step. */
	leadInMs: number;
	/** Pause after the last step, before recording stops. */
	leadOutMs: number;
	/**
	 * After a run is aborted while the recorder is still starting (for example
	 * during its countdown), a recording that starts within this window is
	 * stopped. Later recordings are the user's own and are left alone.
	 */
	lateStartGraceMs: number;
}

export const DEFAULT_AUTO_VIDEO_TIMINGS: AutoVideoRunTimings = {
	recordingStartTimeoutMs: 60_000,
	recordingStopTimeoutMs: 30_000,
	leadInMs: 1_000,
	leadOutMs: 1_500,
	lateStartGraceMs: 15_000,
};

export type AutoVideoRunResult =
	| { status: "completed"; recorded: true }
	| { status: "aborted"; reason: string; recorded: boolean; stepIndex: number | null }
	| { status: "failed"; error: string; recorded: boolean; stepIndex: number | null };

class RunAborted extends Error {}

class StepFailed extends Error {
	constructor(
		readonly stepIndex: number,
		message: string,
	) {
		super(message);
	}
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new RunAborted(String(signal.reason ?? "aborted")));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(new RunAborted(String(signal.reason ?? "aborted")));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function describeError(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function describeStep(step: AutoVideoStep): string {
	switch (step.type) {
		case "open":
			return "url" in step ? `open ${step.url}` : `open ${step.app}`;
		case "move":
			return `move to ${step.x}, ${step.y}`;
		case "click":
			return `${step.button} click at ${step.x}, ${step.y}`;
		case "type":
			return "type text";
		case "key":
			return `press ${[...step.combo.modifiers, step.combo.key].join("+")}`;
		case "scroll":
			return "scroll";
		case "wait":
			return `wait ${step.ms} ms`;
		case "zoom":
			return "zoom";
	}
}

export class AutoVideoRun {
	private readonly controller = new AbortController();
	private readonly timings: AutoVideoRunTimings;
	private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
	private recording: boolean;
	private recordingWaiters: Array<{ recording: boolean; resolve(): void }> = [];
	private driver: AutoVideoDriver | null = null;
	private started = false;
	private finished = false;
	/** Only a recording this run asked for is ever stopped by it. */
	private startRequested = false;
	/** A start was requested but the recording has not started yet. */
	private startUnconfirmed = false;
	/** Until when a recording that starts late still belongs to this run. */
	private lateStartDeadlineMs = Number.NEGATIVE_INFINITY;
	private currentStep: number | null = null;

	constructor(
		private readonly deps: AutoVideoRunnerDeps,
		options: { recording?: boolean; timings?: Partial<AutoVideoRunTimings> } = {},
	) {
		this.recording = options.recording ?? false;
		this.timings = { ...DEFAULT_AUTO_VIDEO_TIMINGS, ...options.timings };
		this.sleep = deps.sleep ?? abortableSleep;
	}

	/** Called whenever Recordly's recording state changes. */
	setRecordingState(recording: boolean) {
		const wasRecording = this.recording;
		this.recording = recording;
		if (recording && this.startUnconfirmed) {
			this.startUnconfirmed = false;
			// The recorder started after the run was aborted while it was still
			// starting (for example, during the countdown). Don't leave it recording.
			if (this.finished) {
				if (this.now() <= this.lateStartDeadlineMs) this.deps.requestStopRecording();
				return;
			}
		}
		this.recordingWaiters = this.recordingWaiters.filter((waiter) => {
			if (waiter.recording !== recording) return true;
			waiter.resolve();
			return false;
		});
		// Someone stopped the recording (tray, HUD) while the script was running.
		if (wasRecording && !recording && this.started && !this.controller.signal.aborted) {
			this.abort("The recording was stopped");
		}
	}

	/** Stops the run as soon as possible. The partial recording is kept. */
	abort(reason = "Stopped by user") {
		if (this.controller.signal.aborted) return;
		this.controller.abort(reason);
		// Killing the helper interrupts a long move or typing command.
		this.driver?.stop();
		this.driver = null;
	}

	get aborted() {
		return this.controller.signal.aborted;
	}

	async run(script: AutoVideoScript): Promise<AutoVideoRunResult> {
		const signal = this.controller.signal;
		let recorded = false;
		try {
			if (this.recording) {
				throw new Error("Stop the current recording before running a script");
			}
			if (!this.deps.hasCaptureSource()) {
				throw new Error(
					"Choose a screen or window to record in Recordly before running a script",
				);
			}

			this.driver = await this.deps.startDriver();
			this.throwIfAborted();

			this.startRequested = true;
			this.startUnconfirmed = true;
			try {
				this.deps.requestStartRecording();
				await this.waitForRecording(
					true,
					this.timings.recordingStartTimeoutMs,
					"Recording did not start. Check Recordly for an error, then try again.",
				);
			} catch (error) {
				if (signal.aborted || error instanceof RunAborted) {
					// The recorder may still be counting down; stop it if it starts soon.
					this.lateStartDeadlineMs = this.now() + this.timings.lateStartGraceMs;
				} else {
					// The request was never sent or the recorder never started. A later
					// recording is the user's own.
					this.startUnconfirmed = false;
					this.startRequested = false;
				}
				throw error;
			}
			this.started = true;
			recorded = true;

			await this.sleep(this.timings.leadInMs, signal);
			for (const [index, step] of script.steps.entries()) {
				this.throwIfAborted();
				this.currentStep = index;
				try {
					await this.runStep(step, signal);
				} catch (error) {
					if (signal.aborted || error instanceof RunAborted) throw error;
					throw new StepFailed(
						index,
						`Step ${index + 1} (${describeStep(step)}) failed: ${describeError(error)}`,
					);
				}
				await this.sleep(script.stepDelayMs, signal);
			}
			this.currentStep = null;
			await this.sleep(this.timings.leadOutMs, signal);
			this.throwIfAborted();
			this.deps.onStepsFinished?.();
			return { status: "completed", recorded: true };
		} catch (error) {
			if (signal.aborted || error instanceof RunAborted) {
				return {
					status: "aborted",
					reason: String(signal.reason ?? describeError(error)),
					recorded,
					stepIndex: this.currentStep,
				};
			}
			return {
				status: "failed",
				error: describeError(error),
				recorded,
				stepIndex: error instanceof StepFailed ? error.stepIndex : null,
			};
		} finally {
			this.started = false;
			this.finished = true;
			this.driver?.stop();
			this.driver = null;
			if (this.startRequested && this.recording) {
				this.deps.requestStopRecording();
				await this.waitForRecording(
					false,
					this.timings.recordingStopTimeoutMs,
					"Recording did not stop",
				).catch((error) => console.warn("[auto-video]", describeError(error)));
			}
		}
	}

	private now() {
		return this.deps.now?.() ?? Date.now();
	}

	private throwIfAborted() {
		if (this.controller.signal.aborted) {
			throw new RunAborted(String(this.controller.signal.reason));
		}
	}

	private async runStep(step: AutoVideoStep, signal: AbortSignal) {
		const driver = this.driver;
		if (!driver) throw new Error("Input driver is not running");

		switch (step.type) {
			case "open":
				if ("url" in step) await this.deps.openUrl(step.url);
				else await this.deps.openApp(step.app);
				return;
			case "move":
				await driver.move(step.x, step.y, step.durationMs);
				return;
			case "click":
				await driver.click(step);
				return;
			case "type":
				await driver.type(step.text, step.delayMs);
				return;
			case "key":
				await driver.key(step.combo);
				return;
			case "scroll":
				await driver.scroll(step.dx, step.dy);
				return;
			case "wait":
				await this.sleep(step.ms, signal);
				return;
			case "zoom":
				if (!this.deps.addZoomMarker()) {
					console.warn("[auto-video] Could not add a zoom marker at this point");
				}
				return;
		}
	}

	private waitForRecording(recording: boolean, timeoutMs: number, timeoutMessage: string) {
		if (this.recording === recording) return Promise.resolve();
		const signal = this.controller.signal;
		// Waiting for the stop must still work after an abort.
		const abortable = recording;

		return new Promise<void>((resolve, reject) => {
			const waiter = {
				recording,
				resolve: () => {
					cleanup();
					resolve();
				},
			};
			const onAbort = () => {
				cleanup();
				reject(new RunAborted(String(signal.reason)));
			};
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error(timeoutMessage));
			}, timeoutMs);
			const cleanup = () => {
				clearTimeout(timer);
				this.recordingWaiters = this.recordingWaiters.filter((entry) => entry !== waiter);
				if (abortable) signal.removeEventListener("abort", onAbort);
			};

			this.recordingWaiters.push(waiter);
			if (abortable) {
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}
		});
	}
}
