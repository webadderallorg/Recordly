import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { stageMacRuntime } from "../scripts/electronDevRuntime";

it("keeps the running Mac bundle intact across dependency removal and repeated launches", () => {
	const root = mkdtempSync(path.join(tmpdir(), "recordly-runtime-"));
	try {
		const source = path.join(root, "node_modules", "Electron.app");
		const target = path.join(root, "runtime");
		const binary = path.join(source, "Contents", "MacOS", "Electron");
		mkdirSync(path.dirname(binary), { recursive: true });
		writeFileSync(binary, "runtime", { mode: 0o755 });
		const entry = stageMacRuntime(source, target);
		const executable = createRequire(import.meta.url)(fileURLToPath(entry));
		const before = statSync(executable);
		rmSync(source, { recursive: true });
		expect(stageMacRuntime(source, target)).toBe(entry);
		expect(statSync(executable).ino).toBe(before.ino);
		expect(readFileSync(executable, "utf8")).toBe("runtime");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
