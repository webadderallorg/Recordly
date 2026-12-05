import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	AutoVideoInputDriverClient,
	INPUT_DRIVER_TIMEOUT_SLACK_MS,
	InputDriverError,
} from "./inputDriverClient";

class FakeDriverProcess extends EventEmitter {
	stdin = new PassThrough();
	stdout = new PassThrough();
	killed = false;
	commands: Record<string, unknown>[] = [];

	constructor() {
		super();
		this.stdin.setEncoding("utf8");
		this.stdin.on("data", (chunk: string) => {
			for (const line of chunk.split("\n")) {
				if (line.trim()) this.commands.push(JSON.parse(line));
			}
		});
	}

	reply(message: Record<string, unknown>) {
		this.stdout.write(`${JSON.stringify(message)}\n`);
	}

	kill() {
		this.killed = true;
		return true;
	}
}

async function flush() {
	await new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
	vi.useRealTimers();
});

describe("AutoVideoInputDriverClient", () => {
	it("resolves ready with the helper's Accessibility status", async () => {
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);
		child.reply({ ready: true, trusted: true });
		await expect(client.ready()).resolves.toEqual({ trusted: true });
	});

	it("sends commands with increasing ids and matches replies by id", async () => {
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);

		const position = client.position();
		const click = client.click({ x: 10, y: 20, button: "left", count: 2, moveDurationMs: 300 });
		const key = client.key({ key: "4", modifiers: ["shift", "cmd"] });
		await flush();

		expect(child.commands).toEqual([
			{ cmd: "position", id: 1 },
			{ cmd: "click", x: 10, y: 20, button: "left", count: 2, moveDurationMs: 300, id: 2 },
			{ cmd: "key", key: "4", modifiers: ["shift", "cmd"], id: 3 },
		]);

		// Replies may be split across chunks and arrive in any order.
		child.stdout.write('{"id":3,"ok":true}\n{"id":1,"ok":true,"x":');
		child.stdout.write('5.5,"y":-20}\n');
		child.reply({ id: 2, ok: false, error: "button must be left, right or middle" });

		await expect(key).resolves.toBeUndefined();
		await expect(position).resolves.toEqual({ x: 5.5, y: -20 });
		await expect(click).rejects.toThrow("button must be left, right or middle");
	});

	it("rejects pending and later commands when the helper exits", async () => {
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);
		const typing = client.type("hello", 50);
		child.emit("exit", 1);

		await expect(typing).rejects.toThrow("Input driver exited (code 1)");
		await expect(client.ready()).rejects.toBeInstanceOf(InputDriverError);
		await expect(client.scroll(0, 3)).rejects.toThrow("Input driver exited (code 1)");
	});

	it("gives long commands time to finish before timing out", async () => {
		vi.useFakeTimers();
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);
		child.reply({ ready: true, trusted: true });

		const typing = client.type("abcd", 1000);
		const result = typing.then(
			() => "done",
			(error: Error) => error.message,
		);

		// 4 characters × (1000 + 25) ms plus slack.
		await vi.advanceTimersByTimeAsync(4 * 1025 + INPUT_DRIVER_TIMEOUT_SLACK_MS - 1);
		child.reply({ id: 1, ok: true });
		await vi.advanceTimersByTimeAsync(0);
		await expect(result).resolves.toBe("done");

		const moving = client.move(0, 0, 0).catch((error: Error) => error.message);
		await vi.advanceTimersByTimeAsync(INPUT_DRIVER_TIMEOUT_SLACK_MS);
		await expect(moving).resolves.toBe('Input driver did not answer "move" in time');
	});

	it("rejects ready when the helper never starts", async () => {
		vi.useFakeTimers();
		const client = new AutoVideoInputDriverClient(new FakeDriverProcess());
		const ready = client.ready().catch((error: Error) => error.message);
		await vi.advanceTimersByTimeAsync(INPUT_DRIVER_TIMEOUT_SLACK_MS);
		await expect(ready).resolves.toBe("Input driver did not start in time");
	});

	it("turns a broken pipe to the helper into a rejected command, not a crash", async () => {
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);
		const pending = client.ping();
		// What Node emits when writing to a helper that has exited.
		child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));

		await expect(pending).rejects.toThrow("Input driver stopped responding: write EPIPE");
		await expect(client.key({ key: "a", modifiers: [] })).rejects.toThrow("write EPIPE");
		// Stopping a helper whose pipe is already broken must not throw either.
		child.stdin.destroy();
		expect(() => client.stop()).not.toThrow();
	});

	it("stops the helper and rejects pending commands", async () => {
		const child = new FakeDriverProcess();
		const client = new AutoVideoInputDriverClient(child);
		const pending = client.ping();
		client.stop();

		await expect(pending).rejects.toThrow("Input driver stopped");
		expect(child.killed).toBe(true);
	});
});
