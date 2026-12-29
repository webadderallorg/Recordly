import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, ipcMain } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseCliRenderArgs, runCliRender } from "./cli-render";
import * as streams from "./ipc/export/exportStream";
import { nativeVideoExportSessions } from "./ipc/export/nativeVideo/sessions";
import type { NativeVideoExportSession } from "./ipc/export/nativeVideo/types";

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	return { app: { exit: vi.fn(), getPath: () => directory }, ipcMain: new EventEmitter() };
});
vi.mock("./trustedRenderer", () => ({
	isTrustedRendererDocument: (url: string) => url === "app://editor",
}));

let directory: string;
let args: NonNullable<ReturnType<typeof parseCliRenderArgs>>;
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	for (const key of Object.keys(process.env)) {
		if (key.startsWith("RECORDLY_SMOKE_EXPORT_")) vi.stubEnv(key, undefined);
	}
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_INPUT", "other.mp4");
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_SHADOW_INTENSITY", "0");
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_FPS", "60");
	vi.stubEnv("RECORDLY_SMOKE_EXPORT_QUALITY", "source");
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

it.each([
	["--quality", "hgh"],
	["--fps", "25"],
	["--fps", "30fps"],
	["--fps", "60.5"],
])("rejects unsupported %s %s", (flag, value) => {
	expect(() => parseCliRenderArgs(["--render", args.projectPath, flag, value])).toThrow(flag);
});

it("clears inherited overrides when render options are omitted", () => {
	const close = runCliRender(args);
	expect(process.env.RECORDLY_SMOKE_EXPORT_QUALITY).toBeUndefined();
	expect(process.env.RECORDLY_SMOKE_EXPORT_FPS).toBeUndefined();
	expect(process.env.RECORDLY_SMOKE_EXPORT_INPUT).toBeUndefined();
	expect(process.env.RECORDLY_SMOKE_EXPORT_SHADOW_INTENSITY).toBeUndefined();
	close();
});

it("honors explicit quality and frame rate", () => {
	const close = runCliRender(
		parseCliRenderArgs([
			"--render",
			args.projectPath,
			"--out",
			args.outPath,
			"--quality",
			"high",
			"--fps",
			"24",
		])!,
	);
	expect(process.env.RECORDLY_SMOKE_EXPORT_QUALITY).toBe("high");
	expect(process.env.RECORDLY_SMOKE_EXPORT_FPS).toBe("24");
	close();
});

it("allows renders longer than 20 minutes but stops after 20 minutes without progress", () => {
	runCliRender(args);
	const minute = 60_000;
	const frame = { url: "app://editor" };
	const event = { senderFrame: frame, sender: { mainFrame: frame } };
	vi.advanceTimersByTime(15 * minute);
	ipcMain.emit("cli-render-progress", event);
	vi.advanceTimersByTime(15 * minute);
	expect(app.exit).not.toHaveBeenCalled();
	ipcMain.emit("cli-render-progress", { ...event, senderFrame: { ...frame } });
	vi.advanceTimersByTime(5 * minute);
	expect(app.exit).toHaveBeenCalledWith(124);
	expect(ipcMain.listenerCount("cli-render-progress")).toBe(0);
});

it("removes an interrupted export stream before exiting on quit", async () => {
	vi.useRealTimers();
	const { tempPath } = await streams.openExportStream();
	const close = runCliRender(args);
	const staging = path.dirname(process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!);
	close();
	close();
	expect(app.exit).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(app.exit).toHaveBeenCalledWith(1));
	expect(app.exit).toHaveBeenCalledTimes(1);
	expect(fs.existsSync(path.dirname(tempPath))).toBe(false);
	expect(fs.existsSync(staging)).toBe(false);
});

it("bounds the wait for stalled stream cleanup", async () => {
	vi.spyOn(streams, "cleanupAllExportStreams").mockReturnValue(new Promise<void>(() => {}));
	const close = runCliRender(args);
	close();
	expect(app.exit).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(3000);
	expect(app.exit).toHaveBeenCalledWith(1);
});

it("never exposes a partial copy when atomic publication is unsupported", () => {
	const close = runCliRender(args);
	const outputPath = process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!;
	fs.writeFileSync(outputPath, "movie");
	fs.writeFileSync(
		`${outputPath}.report.json`,
		JSON.stringify({ success: true, phase: "saved", outputPath }),
	);
	vi.spyOn(fs, "linkSync").mockImplementation(() => {
		throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
	});
	close();
	expect(app.exit).toHaveBeenCalledWith(1);
	expect(fs.existsSync(args.outPath)).toBe(false);
	expect(fs.existsSync(path.dirname(outputPath))).toBe(false);
});

it("rejects a volume without hard links before launching an export", () => {
	const before = fs.readdirSync(directory);
	vi.spyOn(fs, "linkSync").mockImplementation(() => {
		throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
	});
	expect(() => runCliRender(args)).toThrow("hard links");
	expect(fs.readdirSync(directory)).toEqual(before);
	expect(process.env.RECORDLY_SMOKE_EXPORT_OUTPUT).toBeUndefined();
	expect(ipcMain.listenerCount("cli-render-progress")).toBe(0);
});

it("removes a reserved export even if its save callback never runs", async () => {
	vi.useRealTimers();
	const temp = path.join(directory, "pending.mp4");
	fs.writeFileSync(temp, "movie");
	streams.registerOwnedExportPath(temp);
	const finishSave = streams.reserveExportForSave(temp)!;
	expect(finishSave).toBeTypeOf("function");
	const close = runCliRender(args);
	close();
	await vi.waitFor(() => expect(app.exit).toHaveBeenCalledWith(1));
	expect(fs.existsSync(temp)).toBe(false);
	expect(streams.isOwnedExportPath(temp, finishSave)).toBe(false);
});

it("waits for a cancelled native encoder and removes its output before exiting", async () => {
	vi.useRealTimers();
	const outputPath = path.join(directory, "encoder.mp4");
	fs.writeFileSync(outputPath, "partial");
	const kill = vi.fn();
	let complete!: () => void;
	const completionPromise = new Promise<void>((resolve) => {
		complete = resolve;
	});
	nativeVideoExportSessions.set("cli", {
		ffmpegProcess: { kill, stdin: { destroy: vi.fn() } },
		completionPromise,
		outputPath,
	} as unknown as NativeVideoExportSession);
	try {
		const close = runCliRender(args);
		close();
		expect(kill).toHaveBeenCalledWith("SIGKILL");
		expect(app.exit).not.toHaveBeenCalled();
		complete();
		await vi.waitFor(() => expect(app.exit).toHaveBeenCalledWith(1));
		expect(fs.existsSync(outputPath)).toBe(false);
		expect(nativeVideoExportSessions.has("cli")).toBe(false);
	} finally {
		complete();
		nativeVideoExportSessions.delete("cli");
	}
});

it.each([
	"output.mp4",
	".recordly-partial-output-123.mp4",
])("keeps the watchdog alive only while %s grows during a long save", (name) => {
	runCliRender(args);
	const file = path.join(path.dirname(process.env.RECORDLY_SMOKE_EXPORT_OUTPUT!), name);
	for (let i = 0; i < 3; ++i) {
		vi.advanceTimersByTime(10 * 60_000);
		fs.appendFileSync(file, "chunk");
	}
	vi.advanceTimersByTime(19 * 60_000);
	expect(app.exit).not.toHaveBeenCalled();
	vi.advanceTimersByTime(2 * 60_000);
	expect(app.exit).toHaveBeenCalledWith(124);
	expect(fs.existsSync(file)).toBe(false);
});
