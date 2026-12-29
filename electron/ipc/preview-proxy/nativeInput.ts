import { type ChildProcessByStdio, spawn } from "node:child_process";
import { closeSync } from "node:fs";
import type { Readable } from "node:stream";

export function spawnWithInput(
	binary: string,
	args: string[],
	fd: number,
	options?: { signal: AbortSignal; timeout: number },
) {
	try {
		const child = spawn(binary, args, {
			...options,
			stdio: [fd, "pipe", "pipe"],
			windowsHide: true,
		});
		// A failed launch can report missing pipes before the async error event.
		if (!child.stdout || !child.stderr) {
			child.once("error", () => undefined);
			child.kill();
			throw new Error("Preview pipes unavailable");
		}
		return child as ChildProcessByStdio<null, Readable, Readable>;
	} finally {
		// spawn duplicates stdin into the child before returning.
		closeSync(fd);
	}
}

export async function probeWithInput(
	binary: string,
	args: string[],
	fd: number,
	signal: AbortSignal,
) {
	const child = spawnWithInput(binary, args, fd, { signal, timeout: 15000 });
	child.stderr.resume();
	return new Promise<{ stdout: string }>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > 128 * 1024) {
				child.kill("SIGKILL");
				return;
			}
			chunks.push(chunk);
		});
		child.once("error", reject);
		child.once("close", (code) => {
			if (code !== 0 || size > 128 * 1024) reject(new Error("Preview probe failed"));
			else resolve({ stdout: Buffer.concat(chunks).toString() });
		});
	});
}
