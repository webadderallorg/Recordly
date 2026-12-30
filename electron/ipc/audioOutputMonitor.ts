import { type SpawnOptions, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import { ipcMain } from "electron";
import { getWindowsCaptureExePath } from "./paths/binaries";

export type AudioOutputLevelEvent = {
	deviceId: string;
	rms: number;
	peak: number;
	level: number;
	unavailable?: true;
};

type MonitorChildProcess = {
	stdin: {
		write: (chunk: string) => unknown;
		once: (event: "error", listener: (error: Error) => void) => unknown;
	};
	stdout: { on: (event: "data", listener: (chunk: Buffer | string) => void) => unknown };
	stderr: { on: (event: "data", listener: (chunk: Buffer | string) => void) => unknown };
	once: {
		(event: "close", listener: (code: number | null) => void): unknown;
		(event: "error", listener: (error: Error) => void): unknown;
	};
	kill: () => unknown;
};

type AudioOutputMonitorDependencies = {
	isWindows?: () => boolean;
	getHelperPath?: () => string;
	access?: (path: string, mode: number) => Promise<void>;
	spawn?: (
		helperPath: string,
		args: string[],
		options: SpawnOptions & { windowsHide: boolean },
	) => MonitorChildProcess;
	broadcast?: (events: AudioOutputLevelEvent[]) => void;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function parseAudioOutputLevelLine(line: string): AudioOutputLevelEvent | null {
	const fields = line.split("\t");
	if (fields.length === 2 && fields[0] === "AUDIO_UNAVAILABLE" && fields[1].trim()) {
		return { deviceId: fields[1].trim(), unavailable: true, rms: 0, peak: 0, level: 0 };
	}
	if (fields.length !== 4 || fields[0] !== "AUDIO_LEVEL") {
		return null;
	}

	const deviceId = fields[1]?.trim();
	const rms = Number(fields[2]);
	const peak = Number(fields[3]);
	if (
		!deviceId ||
		!fields[2].trim() ||
		!fields[3].trim() ||
		!Number.isFinite(rms) ||
		!Number.isFinite(peak)
	) {
		return null;
	}

	const normalizedRms = clamp(rms, 0, 1);
	const normalizedPeak = clamp(peak, 0, 1);
	return {
		deviceId,
		rms: normalizedRms,
		peak: normalizedPeak,
		level: clamp(Math.max(normalizedRms * 200, normalizedPeak * 100), 0, 100),
	};
}

export function splitAudioOutputMonitorLines(input: string): {
	events: AudioOutputLevelEvent[];
	remainder: string;
} {
	const lines = input.split(/\r?\n/u);
	const remainder = lines.pop() ?? "";
	const events = lines
		.map((line) => parseAudioOutputLevelLine(line))
		.filter((event): event is AudioOutputLevelEvent => event !== null);
	return { events, remainder };
}

type MonitorOwner = Pick<Electron.WebContents, "send" | "isDestroyed"> &
	Pick<NodeJS.EventEmitter, "on" | "removeListener">;

export function createAudioOutputLevelMonitorManager(
	dependencies: AudioOutputMonitorDependencies = {},
) {
	const isWindows = dependencies.isWindows ?? (() => process.platform === "win32");
	const getHelperPath = dependencies.getHelperPath ?? getWindowsCaptureExePath;
	const access = dependencies.access ?? ((path, mode) => fs.access(path, mode));
	const spawnMonitor =
		dependencies.spawn ??
		((helperPath, args, options) =>
			spawn(helperPath, args, options) as unknown as MonitorChildProcess);
	const owners = new Map<MonitorOwner, () => void>();
	const broadcast =
		dependencies.broadcast ??
		((events: AudioOutputLevelEvent[]) => {
			for (const owner of owners.keys()) {
				if (!owner.isDestroyed()) owner.send("audio-output-level", events);
			}
		});

	let monitorProcess: MonitorChildProcess | null = null;
	let outputBuffer = "";
	// Preserve request order across overlapping effect cleanups and restarts.
	let tail: Promise<void> = Promise.resolve();
	function enqueue<T>(operation: () => Promise<T>) {
		const result = tail.then(operation);
		tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	// Keep the loudest sample per device while draining WASAPI at its native cadence.
	const pending = new Map<string, AudioOutputLevelEvent>();
	let flush: ReturnType<typeof setTimeout> | undefined;

	const clearProcess = (processToClear: MonitorChildProcess) => {
		if (monitorProcess !== processToClear) return;
		clearTimeout(flush);
		flush = undefined;
		pending.clear();
		monitorProcess = null;
		outputBuffer = "";
	};

	// A kill request does not confirm exit. Bound the wait, but keep a failed
	// shutdown visible to subsequent starts until the child actually closes.
	let closing: Promise<boolean> | undefined;
	function shutdown(child: MonitorChildProcess, immediate: boolean) {
		clearProcess(child);
		let finish!: (closed: boolean) => void;
		closing = new Promise<boolean>((resolve) => {
			finish = resolve;
		});
		let timer: ReturnType<typeof setTimeout>;
		let forcedOrClosed = false;
		const forceStop = () => {
			if (forcedOrClosed) return;
			forcedOrClosed = true;
			clearTimeout(timer);
			timer = setTimeout(() => finish(false), 1000);
			try {
				child.kill();
			} catch {
				// Only close can confirm that the helper is gone.
			}
		};
		child.once("close", () => {
			forcedOrClosed = true;
			clearTimeout(timer);
			closing = undefined;
			finish(true);
		});
		if (immediate) {
			forceStop();
			return;
		}
		timer = setTimeout(forceStop, 1000);
		// A broken pipe can emit asynchronously, even after the child closes.
		child.stdin.once("error", forceStop);
		try {
			child.stdin.write("stop\n");
		} catch {
			forceStop();
		}
	}

	const stop = async (): Promise<{ success: boolean }> => {
		if (monitorProcess) shutdown(monitorProcess, false);
		return { success: closing ? await closing : true };
	};

	const start = async (): Promise<{ success: boolean; error?: string }> => {
		if (monitorProcess) return { success: true };
		if (closing && !(await closing)) {
			return { success: false, error: "Previous audio output monitor is still closing" };
		}

		if (!isWindows()) {
			return { success: false, error: "System audio level monitoring is Windows-only" };
		}

		const helperPath = getHelperPath();
		try {
			await access(helperPath, fsConstants.F_OK);
		} catch {
			console.warn("Windows audio output level monitor helper missing:", helperPath);
			return {
				success: false,
				error: "Audio output level monitor helper is unavailable",
			};
		}

		let child: MonitorChildProcess;
		try {
			child = spawnMonitor(helperPath, ["--monitor-audio-outputs"], {
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (error) {
			console.warn("Failed to spawn audio output level monitor:", error);
			return { success: false, error: String(error) };
		}

		// A successful spawn does not mean WASAPI opened an output. Bound the
		// handshake so a stuck helper cannot block the serialized stop queue.
		let finishStartup: ((error?: string) => void) | undefined;
		const ready = new Promise<{ success: boolean; error?: string }>((resolve) => {
			const timer = setTimeout(() => {
				finishStartup?.("Audio output monitor timed out before its first reading");
				shutdown(child, true);
			}, 3000);
			finishStartup = (error) => {
				clearTimeout(timer);
				finishStartup = undefined;
				resolve(error ? { success: false, error } : { success: true });
			};
		});
		monitorProcess = child;
		outputBuffer = "";
		child.stdout.on("data", (chunk) => {
			if (monitorProcess !== child) return;
			outputBuffer += chunk.toString();
			const result = splitAudioOutputMonitorLines(outputBuffer);
			outputBuffer = result.remainder;
			for (const event of result.events) {
				if (!event.unavailable) finishStartup?.();
				const previous = pending.get(event.deviceId);
				if (!previous || event.unavailable || event.level >= previous.level)
					pending.set(event.deviceId, event);
			}
			if (!flush && pending.size) {
				flush = setTimeout(() => {
					flush = undefined;
					const events = Array.from(pending.values());
					pending.clear();
					broadcast(events);
				}, 50);
			}
		});
		let diagnostic = "";
		child.stderr.on("data", (chunk) => {
			diagnostic = (diagnostic + chunk.toString()).slice(-512);
		});
		const exited = (reason: string) => {
			if (monitorProcess !== child) return;
			clearProcess(child);
			if (finishStartup) finishStartup(reason);
			// Only an unexpected exit after startup sends an empty batch. The HUD
			// drops every reading, including endpoints absent from the last batch.
			else broadcast([]);
		};
		child.once("error", (error) => exited(String(error)));
		child.once("close", (code) => {
			exited(diagnostic.trim() || `Audio output monitor closed (${code})`);
		});

		return ready;
	};

	function unsubscribe(owner: MonitorOwner) {
		const detach = owners.get(owner);
		if (!detach) return Promise.resolve({ success: true });
		detach();
		owners.delete(owner);
		return owners.size ? Promise.resolve({ success: true }) : enqueue(stop);
	}

	function subscribe(owner: MonitorOwner) {
		if (owner.isDestroyed()) return Promise.resolve({ success: false });
		owners.get(owner)?.();
		const gone = () => {
			if (owners.get(owner) === detach) void unsubscribe(owner);
		};
		const navigation = (
			event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
		) => {
			if (event.isMainFrame && !event.isSameDocument) gone();
		};
		const detach = () => {
			owner.removeListener("destroyed", gone);
			owner.removeListener("render-process-gone", gone);
			owner.removeListener("did-start-navigation", navigation);
		};
		owners.set(owner, detach);
		owner.on("destroyed", gone);
		owner.on("render-process-gone", gone);
		owner.on("did-start-navigation", navigation);
		return enqueue(start).then((result) => {
			if (!result.success) gone();
			return result;
		});
	}

	return { start: () => enqueue(start), stop: () => enqueue(stop), subscribe, unsubscribe };
}

const defaultMonitorManager = createAudioOutputLevelMonitorManager();
let handlersRegistered = false;

export function registerAudioOutputMonitorHandlers() {
	if (handlersRegistered) return;
	handlersRegistered = true;
	ipcMain.handle("start-audio-output-level-monitor", ({ sender }) =>
		defaultMonitorManager.subscribe(sender),
	);
	ipcMain.handle("stop-audio-output-level-monitor", ({ sender }) =>
		defaultMonitorManager.unsubscribe(sender),
	);
}
