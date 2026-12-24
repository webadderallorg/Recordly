import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
				portableExecutableDir: path.join(root, "Recordly"),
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

	it("uses the marker to allow writable ZIP copies under Program Files", () => {
		const root = workspace();
		const programFiles = path.join(root, "Program Files");
		const marked = path.join(programFiles, "RecordlyPortable");
		mkdirSync(marked, { recursive: true });
		const executablePath = path.join(marked, "Recordly.exe");
		writeFileSync(executablePath, "");
		writeFileSync(path.join(marked, PORTABLE_MARKER_NAME), "");
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath,
			}),
		).toBe(path.join(marked, "data"));
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath,
				canWrite: () => false,
			}),
		).toBeNull();
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				executablePath: path.join(programFiles, "Recordly", "Recordly.exe"),
				markerExists: () => false,
			}),
		).toBeNull();
	});

	it.skipIf(process.platform === "win32")(
		"does not leave an empty data folder when the launch folder cannot be written",
		() => {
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
		},
	);

	it("removes an empty data folder when probe write fails after mkdir", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		mkdirSync(portable);
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				writeFileSync: () => {
					throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
			expect(existsSync(path.join(portable, "data"))).toBe(false);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("falls back instead of throwing or wiping concurrent files when cleanup fails", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		const dataDir = path.join(portable, "data");
		const concurrentFile = path.join(dataDir, "settings.json");
		mkdirSync(portable);
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				writeFileSync: () => {
					// Simulate another launch populating data before the probe fails.
					actual.writeFileSync(concurrentFile, '{"ok":true}');
					throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" });
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
			expect(existsSync(concurrentFile)).toBe(true);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("swallows rmdirSync errors so startup still falls back cleanly", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		mkdirSync(portable);
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				writeFileSync: () => {
					throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" });
				},
				rmdirSync: () => {
					throw Object.assign(new Error("EACCES: delete denied"), { code: "EACCES" });
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("falls back to AppData when data/session is a regular file", () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		const dataDir = path.join(portable, "data");
		const sessionPath = path.join(dataDir, "session");
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(sessionPath, "not-a-directory");
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				portableExecutableDir: portable,
			}),
		).toBeNull();
		expect(readFileSync(sessionPath, "utf8")).toBe("not-a-directory");
	});

	it("falls back to AppData when data/session is a broken symlink", (ctx) => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		const dataDir = path.join(portable, "data");
		const sessionPath = path.join(dataDir, "session");
		mkdirSync(dataDir, { recursive: true });
		try {
			symlinkSync(path.join(root, "missing-target"), sessionPath);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
				ctx.skip();
				return;
			}
			throw error;
		}
		expect(
			resolvePortableDataDir({
				platform: "win32",
				packaged: true,
				portableExecutableDir: portable,
			}),
		).toBeNull();
	});

	it("removes empty ancestor folders created when the launch folder is missing and probe fails", async () => {
		const root = workspace();
		const missingParent = path.join(root, "missing-parent");
		const portable = path.join(missingParent, "RecordlyPortable");
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				writeFileSync: () => {
					throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
			expect(existsSync(path.join(portable, "data"))).toBe(false);
			expect(existsSync(portable)).toBe(false);
			expect(existsSync(missingParent)).toBe(false);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("falls back to AppData when data is writable but data/session is unwritable", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		const sessionDir = path.join(portable, "data", "session");
		mkdirSync(sessionDir, { recursive: true });
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				writeFileSync: (
					target: Parameters<typeof actual.writeFileSync>[0],
					data: Parameters<typeof actual.writeFileSync>[1],
					options?: Parameters<typeof actual.writeFileSync>[2],
				) => {
					if (path.dirname(String(target)) === sessionDir) {
						throw Object.assign(new Error("EACCES: session denied"), {
							code: "EACCES",
						});
					}
					return actual.writeFileSync(target, data, options);
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
			expect(existsSync(sessionDir)).toBe(true);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("removes a newly created data folder when creating data/session fails", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		const sessionPath = path.join(portable, "data", "session");
		mkdirSync(portable);
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				mkdirSync: (
					target: Parameters<typeof actual.mkdirSync>[0],
					options?: Parameters<typeof actual.mkdirSync>[1],
				) => {
					if (String(target) === sessionPath) {
						throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" });
					}
					return actual.mkdirSync(target, options);
				},
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBeNull();
			expect(existsSync(path.join(portable, "data"))).toBe(false);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});

	it("swallows probe file delete errors after a successful write", async () => {
		const root = workspace();
		const portable = path.join(root, "RecordlyPortable");
		mkdirSync(portable);
		const rmSyncMock = vi.fn(() => {
			throw Object.assign(new Error("EACCES: delete denied"), { code: "EACCES" });
		});
		vi.resetModules();
		vi.doMock("node:fs", async (importOriginal) => {
			const actual = await importOriginal<typeof import("node:fs")>();
			return {
				...actual,
				rmSync: rmSyncMock,
			};
		});
		try {
			const { resolvePortableDataDir: resolveMocked } = await import("./portableDataDir");
			expect(
				resolveMocked({
					platform: "win32",
					packaged: true,
					portableExecutableDir: portable,
				}),
			).toBe(path.join(portable, "data"));
			expect(rmSyncMock).toHaveBeenCalledTimes(2);
		} finally {
			vi.doUnmock("node:fs");
			vi.resetModules();
		}
	});
});
