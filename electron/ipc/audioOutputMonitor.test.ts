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
		process.stdout.write("AUDIO_LEVEL\tdev-1\t0.3\t0.8\n");
		process.stdin.on("data", () => process.emit("close", 0));
		await Promise.all([manager.stop(), manager.stop()]);
		await vi.advanceTimersByTimeAsync(100);
		expect(broadcasts).toHaveLength(1);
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
