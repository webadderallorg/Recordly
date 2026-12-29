import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseCliRenderArgs, runCliRender } from "./cli-render";

vi.mock("electron", () => ({ app: { exit: vi.fn() } }));

let directory: string;
let args: NonNullable<ReturnType<typeof parseCliRenderArgs>>;
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_PROJECT", undefined);
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_OUTPUT", undefined);
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "recordly-cli-test-"));
	const project = path.join(directory, "test.recordly");
	fs.writeFileSync(project, JSON.stringify({ videoPath: "relative.mp4" }));
	args = { projectPath: project, outPath: path.join(directory, "movie.mp4") };
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	fs.rmSync(directory, { recursive: true, force: true });
});

it("rejects missing flag values instead of writing to an option name", () => {
	expect(parseCliRenderArgs([])).toBeNull();
	expect(() => parseCliRenderArgs(["--render", "test.recordly", "--out", "--fps", "30"])).toThrow(
		"--out",
	);
});

it("refuses to overwrite an existing file, even the project itself", () => {
	const previous = fs.readFileSync(args.projectPath);
	expect(() => runCliRender({ ...args, outPath: args.projectPath })).toThrow("overwrite");
	expect(fs.readFileSync(args.projectPath)).toEqual(previous);
});

it("waits for a matching saved report and publishes the render on window close", () => {
	fs.writeFileSync(`${args.outPath}.report.json`, "old report");
	const closed = runCliRender(args);
	const outputPath = process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!;
	fs.writeFileSync(outputPath, "movie");
	fs.writeFileSync(`${outputPath}.report.json`, "{");
	vi.advanceTimersByTime(10000);
	expect(app.exit).not.toHaveBeenCalled();
	expect(fs.existsSync(args.outPath)).toBe(false);
	fs.writeFileSync(
		`${outputPath}.report.json`,
		JSON.stringify({ success: true, phase: "saved", outputPath }),
	);
	closed();
	expect(app.exit).toHaveBeenCalledWith(0);
	expect(fs.readFileSync(args.outPath, "utf8")).toBe("movie");
	expect(fs.readFileSync(`${args.outPath}.report.json`, "utf8")).toBe("old report");
	expect(fs.existsSync(path.dirname(outputPath))).toBe(false);
});

it("protects a destination created during rendering", () => {
	const closed = runCliRender(args);
	const outputPath = process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!;
	fs.writeFileSync(outputPath, "movie");
	fs.writeFileSync(
		`${outputPath}.report.json`,
		JSON.stringify({ success: true, phase: "saved", outputPath }),
	);
	fs.writeFileSync(args.outPath, "keep");
	closed();
	expect(app.exit).toHaveBeenCalledWith(1);
	expect(fs.readFileSync(args.outPath, "utf8")).toBe("keep");
});

it.each([
	undefined,
	{ success: false, error: "load failed" },
	{ success: true, phase: "saved", outputPath: "another.mp4" },
])("fails closed for an absent, failed or mismatched report %j", (report) => {
	const closed = runCliRender(args);
	const staged = process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!;
	fs.writeFileSync(staged, "partial");
	if (report) fs.writeFileSync(`${staged}.report.json`, JSON.stringify(report));
	closed();
	expect(app.exit).toHaveBeenCalledWith(1);
	expect(fs.existsSync(args.outPath)).toBe(false);
});

it("observes a cancelled save even when the editor stays open", () => {
	runCliRender(args);
	fs.writeFileSync(
		`${process.env.RECORDLY_SMOKE_EXPORT_OUTPUT}.report.json`,
		JSON.stringify({ success: false, phase: "save", error: "Save canceled" }),
	);
	vi.advanceTimersByTime(1000);
	expect(app.exit).toHaveBeenCalledWith(1);
});
