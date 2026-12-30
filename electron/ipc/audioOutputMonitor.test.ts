import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createAudioOutputLevelMonitorManager,
	parseAudioOutputLevelLine,
	splitAudioOutputMonitorLines,
} from "./audioOutputMonitor";

class FakeMonitorProcess extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	killed = false;

	constructor(ready = true) {
		super();
		if (ready) this.stdout.write("AUDIO_LEVEL\tdev-1\t0\t0\n");
	}

	kill() {
		this.killed = true;
		this.emit("close", null);
		return true;
	}
}

describe("audio output level protocol", () => {
	it("parses and normalizes RMS and peak values", () => {
		expect(parseAudioOutputLevelLine("AUDIO_LEVEL\tdev-1\t0.2\t0.4")).toEqual({
			deviceId: "dev-1",
			rms: 0.2,
			peak: 0.4,
			level: 40,
		});
		expect(parseAudioOutputLevelLine("AUDIO_LEVEL\tdev-1\t2\t-1")?.level).toBe(100);
		expect(parseAudioOutputLevelLine("AUDIO_LEVEL\t\tbad\t0")).toBeNull();
	});

	it("keeps a trailing partial line for the next stdout chunk", () => {
		const result = splitAudioOutputMonitorLines("AUDIO_LEVEL\tdev\t0.1\t0.2\nAUDIO_");

		expect(result.events).toEqual([{ deviceId: "dev", rms: 0.1, peak: 0.2, level: 20 }]);
		expect(result.remainder).toBe("AUDIO_");
	});
});

describe("audio output level monitor lifecycle", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => vi.useRealTimers());

	function launchPendingMonitor() {
		const child = new FakeMonitorProcess(false);
		let spawned!: () => void;
		const launched = new Promise<void>((resolve) => {
			spawned = resolve;
		});
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: async () => undefined,
			spawn: () => {
				spawned();
				return child;
			},
		});
		return { child, launched, manager };
	}

	it("does not report success before the first complete valid reading", async () => {
		const { child, launched, manager } = launchPendingMonitor();
		const resolved = vi.fn();
		const startup = manager.start().then(resolved);
		await launched;
		child.stdout.write(
			"AUDIO_UNAVAILABLE\tdev-1\nAUDIO_LEVEL\tdev-1\t\t\nAUDIO_LEVEL\tdev-1\t0",
		);
		await new Promise((resolve) => setImmediate(resolve));
		expect(resolved).not.toHaveBeenCalled();
		child.stdout.write("\t0\n");
		await startup;
		expect(resolved).toHaveBeenCalledWith({ success: true });
		child.emit("close", 0);
	});

	it("allows a temporarily unavailable endpoint to recover during startup", async () => {
		vi.useFakeTimers();
		const { manager, child, launched } = launchPendingMonitor();
		const owner = new FakeOwner();
		const startup = manager.subscribe(owner);
		await launched;
		child.stdout.write("AUDIO_UNAVAILABLE\tdefault\n");
		await vi.advanceTimersByTimeAsync(500);
		child.stdout.write("AUDIO_LEVEL\tusb\t0.1\t0.3\n");
		await expect(startup).resolves.toEqual({ success: true });
		await vi.advanceTimersByTimeAsync(50);
		expect(owner.send).toHaveBeenLastCalledWith("audio-output-level", [
			expect.objectContaining({ deviceId: "usb", level: 30 }),
		]);
		child.stdin.on("data", () => child.emit("close", 0));
		await manager.unsubscribe(owner);
	});

	it("returns the startup diagnostic and releases the subscription on early exit", async () => {
		const { child, launched, manager } = launchPendingMonitor();
		const owner = new FakeOwner();
		const startup = manager.subscribe(owner);
		await launched;
		child.stderr.write("No output initialized\n");
		child.emit("close", 1);
		await expect(startup).resolves.toEqual({ success: false, error: "No output initialized" });
		expect(owner.eventNames()).toEqual([]);
	});

	it("bounds a stalled startup and lets a queued stop finish", async () => {
		vi.useFakeTimers();
		const { child, launched, manager } = launchPendingMonitor();
		const startup = manager.start();
		await launched;
		const stop = manager.stop();
		await vi.advanceTimersByTimeAsync(3000);
		await expect(startup).resolves.toMatchObject({ success: false });
		await expect(stop).resolves.toEqual({ success: true });
		expect(child.killed).toBe(true);
	});

	it.each([
		"startup timeout",
		"forced stop",
	])("waits for close before restarting after a %s", async (scenario) => {
		vi.useFakeTimers();
		const first = new FakeMonitorProcess(scenario === "forced stop");
		const second = new FakeMonitorProcess();
		const kill = vi.spyOn(first, "kill").mockReturnValue(true);
		const spawn = vi.fn(() => second).mockReturnValueOnce(first);
		const broadcast = vi.fn();
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: async () => undefined,
			spawn,
			broadcast,
		});
		const startup = manager.start();
		const stop = manager.stop();
		const restart = manager.start();
		await vi.advanceTimersByTimeAsync(scenario === "forced stop" ? 1000 : 3000);
		expect(kill).toHaveBeenCalledOnce();
		first.stdout.write("AUDIO_LEVEL\told\t0.3\t0.5\n");
		await vi.advanceTimersByTimeAsync(100);
		expect(broadcast).not.toHaveBeenCalled();
		expect(spawn).toHaveBeenCalledOnce();
		first.emit("close", null);
		await expect(startup).resolves.toMatchObject({ success: scenario === "forced stop" });
		await expect(stop).resolves.toEqual({ success: true });
		await expect(restart).resolves.toEqual({ success: true });
		expect(spawn).toHaveBeenCalledTimes(2);
		second.emit("close", 0);
	});

	it("bounds failed termination but blocks new helpers until a late close", async () => {
		vi.useFakeTimers();
		const first = new FakeMonitorProcess(false);
		const second = new FakeMonitorProcess();
		vi.spyOn(first, "kill").mockReturnValue(false);
		const spawn = vi.fn(() => second).mockReturnValueOnce(first);
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: async () => undefined,
			spawn,
		});
		const startup = manager.start();
		const stop = manager.stop();
		const restart = manager.start();
		await vi.advanceTimersByTimeAsync(4000);
		await expect(startup).resolves.toMatchObject({ success: false });
		await expect(stop).resolves.toEqual({ success: false });
		await expect(restart).resolves.toMatchObject({ success: false });
		expect(spawn).toHaveBeenCalledOnce();
		first.emit("close", null);
		await expect(manager.start()).resolves.toEqual({ success: true });
		expect(spawn).toHaveBeenCalledTimes(2);
		second.emit("close", 0);
	});

	it("restarts after a stop queued during an in-flight launch", async () => {
		const first = new FakeMonitorProcess();
		const second = new FakeMonitorProcess();
		first.stdin.on("data", () => first.emit("close", 0));
		second.stdin.on("data", () => second.emit("close", 0));
		const spawn = vi.fn(() => second).mockReturnValueOnce(first);
		let allowLaunch!: () => void;
		const ready = new Promise<void>((resolve) => {
			allowLaunch = resolve;
		});
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: () => ready,
			spawn,
		});
		const start = manager.start();
		await Promise.resolve();
		const stop = manager.stop();
		const restart = manager.start();
		allowLaunch();
		await Promise.all([start, stop, restart]);
		expect(spawn).toHaveBeenCalledTimes(2);
		await manager.start();
		expect(spawn).toHaveBeenCalledTimes(2);
		await manager.stop();
	});

	it("batches peak levels and stops once without sending stale updates", async () => {
		vi.useFakeTimers();
		const process = new FakeMonitorProcess();
		const spawn = vi.fn(() => process);
		const write = vi.spyOn(process.stdin, "write");
		const broadcasts: unknown[] = [];
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: async () => undefined,
			spawn,
			broadcast: (event) => broadcasts.push(event),
		});

		expect(await manager.start()).toEqual({ success: true });
		expect(await manager.start()).toEqual({ success: true });
		expect(spawn).toHaveBeenCalledTimes(1);

		process.stdout.write("AUDIO_LEVEL\tdev-1\t0.2\t0.4\n");
		process.stdout.write("AUDIO_LEVEL\tdev-1\t0.1\t0.1\nAUDIO_LEVEL\tdefault\t0.2\t0.4\n");
		await vi.advanceTimersByTimeAsync(49);
		expect(broadcasts).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(broadcasts).toEqual([
			[
				{ deviceId: "dev-1", rms: 0.2, peak: 0.4, level: 40 },
				{ deviceId: "default", rms: 0.2, peak: 0.4, level: 40 },
			],
		]);
		process.stdout.write("AUDIO_LEVEL\tdev-1\t0.3\t0.8\nAUDIO_UNAVAILABLE\tdev-1\n");
		await vi.advanceTimersByTimeAsync(50);
		expect(broadcasts[1]).toMatchObject([{ deviceId: "dev-1", unavailable: true }]);
		process.stdout.write("AUDIO_LEVEL\tdev-1\t0.3\t0.8\n");
		process.stdin.on("data", () => process.emit("close", 0));
		await Promise.all([manager.stop(), manager.stop()]);
		await vi.advanceTimersByTimeAsync(100);
		expect(broadcasts).toHaveLength(2);
		expect(write).toHaveBeenCalledTimes(1);
		expect(write).toHaveBeenCalledWith("stop\n");
	});

	it("serializes overlapping starts and waits before stopping", async () => {
		const process = new FakeMonitorProcess();
		const spawn = vi.fn(() => process);
		const write = vi.spyOn(process.stdin, "write");
		let resolveAccess!: () => void;
		const accessPromise = new Promise<void>((resolve) => {
			resolveAccess = resolve;
		});
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: () => accessPromise,
			spawn,
		});

		process.stdin.on("data", () => process.emit("close", 0));
		const firstStart = manager.start();
		const secondStart = manager.start();
		const stop = manager.stop();

		resolveAccess();
		await expect(Promise.all([firstStart, secondStart, stop])).resolves.toEqual([
			{ success: true },
			{ success: true },
			{ success: true },
		]);

		expect(spawn).toHaveBeenCalledTimes(1);
		expect(write).toHaveBeenCalledWith("stop\n");
	});
});

class FakeOwner extends EventEmitter {
	isDestroyed = () => false;
	send = vi.fn();
}

describe("audio monitor owner cleanup", () => {
	function setup() {
		const child = new FakeMonitorProcess();
		const manager = createAudioOutputLevelMonitorManager({
			isWindows: () => true,
			getHelperPath: () => "helper.exe",
			access: async () => undefined,
			spawn: () => child,
		});
		return { child, manager };
	}

	it("resets all meters once on helper failure and discards pending readings", async () => {
		vi.useFakeTimers();
		try {
			const { child, manager } = setup();
			const owner = new FakeOwner();
			await manager.subscribe(owner);
			child.stdout.write("AUDIO_LEVEL\tusb\t0.1\t0.4\n");
			await vi.advanceTimersByTimeAsync(50);
			expect(owner.send).toHaveBeenCalledTimes(1);
			child.stdout.write("AUDIO_LEVEL\tusb\t0.2\t0.5\n");
			child.emit("error", new Error("helper failure"));
			child.emit("close", 1);
			await vi.advanceTimersByTimeAsync(100);
			expect(owner.send).toHaveBeenCalledTimes(2);
			expect(owner.send).toHaveBeenLastCalledWith("audio-output-level", []);
			await manager.unsubscribe(owner);
		} finally {
			vi.useRealTimers();
		}
	});

	it("clears stale levels when the helper exits without an error event", async () => {
		const { child, manager } = setup();
		const owner = new FakeOwner();
		await manager.subscribe(owner);
		child.emit("close", 1);
		expect(owner.send).toHaveBeenCalledExactlyOnceWith("audio-output-level", []);
		await manager.unsubscribe(owner);
	});

	it("handles an asynchronous broken pipe without waiting for the timeout", async () => {
		vi.useFakeTimers();
		try {
			const { child, manager } = setup();
			await manager.start();
			child.stdin.on("data", () => {
				void Promise.resolve().then(() => child.stdin.emit("error", new Error("EPIPE")));
			});
			await expect(manager.stop()).resolves.toEqual({ success: true });
			expect(child.killed).toBe(true);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		"destroyed",
		"render-process-gone",
		"did-start-navigation",
	])("stops on %s only for the last subscribing document", async (event) => {
		const { child, manager } = setup();
		const first = new FakeOwner();
		const second = new FakeOwner();
		const write = vi.spyOn(child.stdin, "write");
		child.stdin.on("data", () => child.emit("close", 0));
		await manager.subscribe(first);
		await manager.subscribe(second);
		first.emit("destroyed");
		second.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
		second.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
		await Promise.resolve();
		expect(write).not.toHaveBeenCalled();
		second.emit(event, { isMainFrame: true, isSameDocument: false });
		await new Promise((resolve) => setImmediate(resolve));
		expect(write).toHaveBeenCalledExactlyOnceWith("stop\n");
		expect(second.eventNames()).toEqual([]);
	});

	it("ignores old cleanup after the same WebContents subscribes again", async () => {
		const { child, manager } = setup();
		const owner = new FakeOwner();
		const write = vi.spyOn(child.stdin, "write");
		child.stdin.on("data", () => child.emit("close", 0));
		await manager.subscribe(owner);
		const old = owner.listeners("destroyed")[0];
		await manager.subscribe(owner);
		old();
		await Promise.resolve();
		expect(write).not.toHaveBeenCalled();
		await manager.unsubscribe(owner);
		expect(owner.eventNames()).toEqual([]);
		expect(write).toHaveBeenCalledTimes(1);
	});
});
