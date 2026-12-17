import type { Readable, Writable } from "node:stream";
import type { KeyCombo, MouseButton } from "../../src/lib/autoVideo/script";

/**
 * Talks to the AutoVideoInputDriver Swift helper over its line-delimited JSON
 * protocol (see electron/native/AutoVideoInputDriver.swift). Commands are
 * answered in order; each one resolves with the helper's reply or rejects
 * with its error.
 */

export interface InputDriverProcess {
	stdin: Writable;
	stdout: Readable;
	kill(): unknown;
	once(event: "exit", listener: (code: number | null) => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
}

export interface InputDriverReply {
	id: number;
	ok: boolean;
	error?: string;
	[field: string]: unknown;
}

interface PendingCommand {
	resolve(reply: InputDriverReply): void;
	reject(error: Error): void;
	timer: ReturnType<typeof setTimeout>;
}

/** Slack added to every command's expected duration before it times out. */
export const INPUT_DRIVER_TIMEOUT_SLACK_MS = 10_000;

export class InputDriverError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InputDriverError";
	}
}

export class AutoVideoInputDriverClient {
	private nextId = 1;
	private buffer = "";
	private readonly pending = new Map<number, PendingCommand>();
	private closedError: Error | null = null;
	private readonly readyPromise: Promise<{ trusted: boolean }>;
	private resolveReady!: (value: { trusted: boolean }) => void;
	private rejectReady!: (error: Error) => void;

	constructor(private readonly child: InputDriverProcess) {
		this.readyPromise = new Promise((resolve, reject) => {
			this.resolveReady = resolve;
			this.rejectReady = reject;
		});
		// Avoid an unhandled rejection when nobody awaits ready().
		this.readyPromise.catch(() => undefined);
		const readyTimer = setTimeout(
			() => this.rejectReady(new InputDriverError("Input driver did not start in time")),
			INPUT_DRIVER_TIMEOUT_SLACK_MS,
		);
		this.readyPromise.then(
			() => clearTimeout(readyTimer),
			() => clearTimeout(readyTimer),
		);

		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => this.onData(chunk));
		child.once("exit", (code) =>
			this.close(new InputDriverError(`Input driver exited (code ${code ?? "unknown"})`)),
		);
		child.once("error", (error) =>
			this.close(new InputDriverError(`Input driver failed: ${error.message}`)),
		);
		// Writing to a helper that has exited raises EPIPE on stdin. Without a
		// listener that would be an uncaught exception in the main process.
		child.stdin.on("error", (error: Error) =>
			this.close(new InputDriverError(`Input driver stopped responding: ${error.message}`)),
		);
	}

	/** Resolves once the helper has started, with its Accessibility status. */
	ready(): Promise<{ trusted: boolean }> {
		return this.readyPromise;
	}

	async ping(): Promise<{ trusted: boolean }> {
		const reply = await this.send({ cmd: "ping" });
		return { trusted: reply.trusted === true };
	}

	async position(): Promise<{ x: number; y: number }> {
		const reply = await this.send({ cmd: "position" });
		return { x: Number(reply.x), y: Number(reply.y) };
	}

	async move(x: number, y: number, durationMs: number): Promise<void> {
		await this.send({ cmd: "move", x, y, durationMs }, durationMs);
	}

	async click(options: {
		x: number;
		y: number;
		button: MouseButton;
		count: number;
		moveDurationMs: number;
	}): Promise<void> {
		await this.send({ cmd: "click", ...options }, options.moveDurationMs + options.count * 200);
	}

	async type(text: string, delayMs: number): Promise<void> {
		// Each character also takes a few milliseconds to post.
		await this.send({ cmd: "type", text, delayMs }, Array.from(text).length * (delayMs + 25));
	}

	async key(combo: KeyCombo): Promise<void> {
		await this.send({ cmd: "key", key: combo.key, modifiers: combo.modifiers });
	}

	async scroll(dx: number, dy: number): Promise<void> {
		await this.send({ cmd: "scroll", dx, dy }, Math.max(Math.abs(dx), Math.abs(dy)) * 25);
	}

	/** Stops the helper. Pending commands reject. */
	stop(): void {
		this.close(new InputDriverError("Input driver stopped"));
		try {
			if (!this.child.stdin.destroyed) this.child.stdin.end();
		} catch {
			// The helper may already be gone.
		}
		try {
			this.child.kill();
		} catch {
			// The helper may already be gone.
		}
	}

	private send(command: Record<string, unknown>, expectedMs = 0): Promise<InputDriverReply> {
		if (this.closedError) {
			return Promise.reject(this.closedError);
		}

		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(
					new InputDriverError(`Input driver did not answer "${command.cmd}" in time`),
				);
			}, expectedMs + INPUT_DRIVER_TIMEOUT_SLACK_MS);
			this.pending.set(id, { resolve, reject, timer });
			try {
				this.child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
			} catch (error) {
				this.close(
					new InputDriverError(
						`Input driver stopped responding: ${error instanceof Error ? error.message : String(error)}`,
					),
				);
			}
		});
	}

	private onData(chunk: string) {
		this.buffer += chunk;
		let newline = this.buffer.indexOf("\n");
		while (newline >= 0) {
			const line = this.buffer.slice(0, newline).trim();
			this.buffer = this.buffer.slice(newline + 1);
			if (line) {
				this.onLine(line);
			}
			newline = this.buffer.indexOf("\n");
		}
	}

	private onLine(line: string) {
		let message: Record<string, unknown>;
		try {
			message = JSON.parse(line);
		} catch {
			console.warn("[auto-video] Ignoring unreadable input driver output:", line);
			return;
		}

		if (message.ready === true) {
			this.resolveReady({ trusted: message.trusted === true });
			return;
		}

		const id = message.id;
		const pending = typeof id === "number" ? this.pending.get(id) : undefined;
		if (!pending || typeof id !== "number") {
			return;
		}
		this.pending.delete(id);
		clearTimeout(pending.timer);
		if (message.ok === true) {
			pending.resolve(message as InputDriverReply);
		} else {
			pending.reject(
				new InputDriverError(String(message.error ?? "Input driver command failed")),
			);
		}
	}

	private close(error: Error) {
		if (this.closedError) {
			return;
		}
		this.closedError = error;
		this.rejectReady(error);
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(error);
		}
		this.pending.clear();
	}
}
