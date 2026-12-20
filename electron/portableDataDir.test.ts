import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PORTABLE_MARKER_NAME, portableDataPaths, resolvePortableDataDir } from "./portableDataDir";

const roots: string[] = [];

function workspace() {
	const root = mkdtempSync(path.join(tmpdir(), "recordly-portable-"));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("portable data directory (#1469)", () => {
	it("leaves an installed or non-Windows copy on the default AppData path", () => {
		const root = workspace();
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath: path.join(root, "Recordly.exe"),
				devServer: true,
			}),
		).toBeNull();
		expect(
			resolvePortableDataDir({
				platform: "darwin",
				packaged: true,
				portableExecutableDir: path.join(root, "Recordly
c"),
			}),
		).toBeNull();
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				windowsStore: true,
				portableExecutableDir: path.join(root, "Recordly"),
			}),
		).toBeNull();
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: false,
				portableExecutableDir: path.join(root, "Recordly"),
			}),
		).toBeNull();
	});

	it("keeps a portable copy beside the program, not in AppData", () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		mkdirSync(portable);
		const resolved = resolvePortableDataDir({
			platform: "win32",
			packaged: true,
			portableExecutableDir: portable,
		});
		expect(resolved).toBe(path.join(portable, "data"));
		expect(path.isAbsolute(resolved ?? "")).toBe(true);
		expect(resolved?.includes("AppData")).toBe(false);
		expect(portableDataPaths(resolved ?? "").sessionData).toBe(
			path.join(portable, "data", "session"),
		);
		expect(portableDataPaths(resolved ?? "").logs).toBe(path.join(portable, "data", "logs"));
	});

	it("treats an unpacked Windows ZIP the same way when the builder env var is absent", () => {
		const root = workspace();
		const unpacked = path.join(root, "Recordly");
		mkdirSync(unpacked);
		const executablePath = path.join(unpacked, "Recordly.exe");
		writeFileSync(executablePath, "");
		writeFileSync(path.join(unpacked, PORTABLE_MARKER_NAME), "");
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath,
			}),
		).toBe(path.join(unpacked, "data"));
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath: path.join(root, "custom-install", "Recordly.exe"),
				markerExists: () => false,
			}),
		).toBeNull();
	});

	it("stays on AppData when the folder next to the program cannot be written", () => {
		const root = workspace();
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				portableExecutableDir: path.join(root, "read-only"),
				canWrite: () => false,
			}),
		).toBeNull();
	});

	it("does not leave an empty data folder when the launch folder cannot be written", () => {
		if (typeof process.getuid === "function" && process.getuid() === 0) return;
		const root = workspace();
		const blocked = path.join(root, "read-only");
		mkdirSync(blocked);
		chmodSync(blocked, 0o555);
		try {
			expect(
				resolvePortableDataDir({
					platform: "win32",
					packaged: true,
					portableExecutableDir: blocked,
				}),
			).toBeNull();
			expect(existsSync(path.join(blocked, "data"))).toBe(false);
		} finally {
			chmodSync(blocked, 0o755);
		}
	});
});
