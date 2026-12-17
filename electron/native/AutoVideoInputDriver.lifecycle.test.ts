import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AutoVideoInputDriverClient } from "../autoVideo/inputDriverClient";

// Only commands that never post input run here, so the test cannot move the
// mouse or type, whether or not the test runner has Accessibility access.
describe.skipIf(process.platform !== "darwin")("auto-video input driver helper", () => {
	let directory: string;
	let driver: string;

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), "recordly-input-driver-"));
		driver = join(directory, "driver");
		execFileSync(
			"swiftc",
			[
				"-O",
				fileURLToPath(new URL("AutoVideoInputDriver.swift", import.meta.url)),
				"-o",
				driver,
			],
			{ timeout: 120_000 },
		);
	}, 180_000);

	afterAll(() => {
		if (directory) rmSync(directory, { recursive: true, force: true });
	});

	it("starts, answers read-only commands, and reports errors", async () => {
		const child = spawn(driver, [], { stdio: ["pipe", "pipe", "pipe"] });
		const client = new AutoVideoInputDriverClient(child);
		try {
			const ready = await client.ready();
			expect(typeof ready.trusted).toBe("boolean");
			await expect(client.ping()).resolves.toEqual({ trusted: ready.trusted });

			const position = await client.position();
			expect(Number.isFinite(position.x)).toBe(true);
			expect(Number.isFinite(position.y)).toBe(true);

			if (!ready.trusted) {
				await expect(client.scroll(0, 1)).rejects.toThrow("Accessibility permission");
			}
		} finally {
			client.stop();
		}
	});

	// Recordly stops a run by killing the helper. It must catch the signal so it
	// can release any held mouse button or key before exiting.
	it("handles SIGTERM and exits cleanly", async () => {
		const child = spawn(driver, [], { stdio: ["pipe", "pipe", "pipe"] });
		const client = new AutoVideoInputDriverClient(child);
		await client.ready();
		const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
			child.once("exit", (code, signal) => resolve([code, signal])),
		);
		child.kill("SIGTERM");
		await expect(exited).resolves.toEqual([0, null]);
	});

	it("exits when stdin closes", async () => {
		const child = spawn(driver, [], { stdio: ["pipe", "pipe", "pipe"] });
		const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
		child.stdin.end();
		await expect(exited).resolves.toBe(0);
	});
});
