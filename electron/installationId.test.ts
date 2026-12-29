/** @vitest-environment node */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readInstallationId } from "./installationId";

const link = vi.hoisted(() => vi.fn());
const write = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	write.mockImplementation(fs.writeFileSync);
	return { ...fs, linkSync: link, writeFileSync: write };
});

let directory = "";
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "recordly-installation-test-"));
	link.mockReset();
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it.each(["EPERM", "ENOTSUP"])("creates a stable ID when hard links fail with %s", (code) => {
	link.mockImplementation(() => {
		throw Object.assign(new Error(code), { code });
	});
	const id = readInstallationId(directory);
	expect(id).toMatch(/^[a-f0-9]{64}$/);
	expect(readInstallationId(directory)).toBe(id);
	expect(readdirSync(directory)).toEqual(["installation"]);
});

it("keeps an ID another process created before the fallback write", () => {
	const existing = "a".repeat(64);
	link.mockImplementation(() => {
		writeFileSync(join(directory, "installation"), existing);
		throw Object.assign(new Error("EPERM"), { code: "EPERM" });
	});
	expect(readInstallationId(directory)).toBe(existing);
});

it("still reports unrelated link failures", () => {
	link.mockImplementation(() => {
		throw Object.assign(new Error("EIO"), { code: "EIO" });
	});
	expect(() => readInstallationId(directory)).toThrow("EIO");
});

it("removes a partial ID when the fallback write fails", () => {
	link.mockImplementation(() => {
		const writeFile = write.getMockImplementation()!;
		write.mockImplementationOnce((file, _contents, options) => {
			writeFile(file, "partial", options);
			throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
		});
		throw Object.assign(new Error("EPERM"), { code: "EPERM" });
	});
	expect(() => readInstallationId(directory)).toThrow("ENOSPC");
	expect(readdirSync(directory)).toEqual([]);
	link.mockImplementation(() => {
		throw Object.assign(new Error("EPERM"), { code: "EPERM" });
	});
	expect(readInstallationId(directory)).toMatch(/^[a-f0-9]{64}$/);
});
