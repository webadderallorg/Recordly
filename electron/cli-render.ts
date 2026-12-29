/** Headless render CLI: electron . --render <project.recordly> [--out <file.mp4>] */
import fs from "node:fs";
import path from "node:path";
import { app, type IpcMainEvent, ipcMain } from "electron";
import {
	parseSmokeExportFps,
	parseSmokeExportQuality,
} from "../src/components/video-editor/smokeExportConfig";
import { isTrustedRendererDocument } from "./trustedRenderer";

export interface CliRenderArgs {
	projectPath: string;
	outPath: string;
	quality?: string;
	fps?: string;
}

export function parseCliRenderArgs(argv: string[]): CliRenderArgs | null {
	const i = argv.indexOf("--render");
	if (i === -1) return null;
	function value(flag: string) {
		const index = argv.indexOf(flag);
		if (index === -1) return undefined;
		const argument = argv[index + 1];
		if (!argument || argument.startsWith("--")) throw new Error(`Missing value for ${flag}`);
		return argument;
	}
	const quality = value("--quality");
	const fps = value("--fps");
	if (quality !== undefined && !parseSmokeExportQuality(quality))
		throw new Error(
			`Unsupported --quality: ${quality}. Expected medium, good, high or source.`,
		);
	if (fps !== undefined && parseSmokeExportFps(fps)?.toString() !== fps)
		throw new Error(`Unsupported --fps: ${fps}. Expected 24, 30 or 60.`);
	return {
		projectPath: path.resolve(value("--render")!),
		outPath: path.resolve(value("--out") ?? "recordly-export.mp4"),
		quality,
		fps,
	};
}

// The editor loads the project itself, including media paths relative to the project.
// Keep both the smoke output and its report private until this invocation succeeds.
export function runCliRender(args: CliRenderArgs): () => void {
	if (!fs.statSync(args.projectPath).isFile()) throw new Error("Expected a project file");
	if (fs.lstatSync(args.outPath, { throwIfNoEntry: false })) {
		throw new Error(`Refusing to overwrite ${args.outPath}`);
	}
	const parent = path.dirname(args.outPath);
	fs.mkdirSync(parent, { recursive: true });
	const directory = fs.mkdtempSync(path.join(parent, ".recordly-render-"));
	const staged = path.join(directory, "output.mp4");
	const reportPath = `${staged}.report.json`;
	process.env.RECORDLY_SMOKE_EXPORT_PROJECT = args.projectPath;
	process.env.RECORDLY_SMOKE_EXPORT_OUTPUT = staged;
	if (args.quality) process.env.RECORDLY_SMOKE_EXPORT_QUALITY = args.quality;
	else delete process.env.RECORDLY_SMOKE_EXPORT_QUALITY;
	if (args.fps) process.env.RECORDLY_SMOKE_EXPORT_FPS = args.fps;
	else delete process.env.RECORDLY_SMOKE_EXPORT_FPS;

	let finished = false;
	function finish(code: number, error?: unknown) {
		finished = true;
		clearInterval(poll);
		clearTimeout(timeout);
		ipcMain.off("cli-render-progress", progress);
		if (error) console.error("[cli-render]", error);
		try {
			fs.rmSync(directory, { recursive: true, force: true });
		} catch (cleanupError) {
			console.warn("[cli-render] Could not remove staging directory", cleanupError);
		}
		app.exit(code);
	}

	function checkReport(closed: boolean) {
		if (finished) return;
		try {
			let report: { success?: boolean; phase?: string; outputPath?: string; error?: string };
			try {
				report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
			} catch (error) {
				// The report may still be in the middle of being written.
				if (
					!closed &&
					(error instanceof SyntaxError ||
						(error as NodeJS.ErrnoException).code === "ENOENT")
				)
					return;
				throw error;
			}
			if (
				report.success !== true ||
				report.phase !== "saved" ||
				report.outputPath !== staged
			) {
				throw new Error(report.error || "Missing or mismatched smoke export result");
			}
			const stat = fs.lstatSync(staged);
			if (!stat.isFile() || !stat.size) throw new Error("Empty or invalid render output");
			// A second render may have created the destination since preflight.
			try {
				fs.linkSync(staged, args.outPath);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
				fs.copyFileSync(staged, args.outPath, fs.constants.COPYFILE_EXCL);
			}
			console.log(`[cli-render] DONE — ${args.outPath}`);
		} catch (error) {
			finish(1, error);
			return;
		}
		finish(0);
	}

	// The editor usually closes immediately after writing the report. A cancelled
	// save can leave the window open, so also observe the report during the run.
	const poll = setInterval(() => checkReport(false), 1000);
	// Bound inactivity, not the duration of a long render.
	const timeout = setTimeout(
		() => finish(124, "No export progress for 20 minutes"),
		20 * 60 * 1000,
	);
	function progress(event: IpcMainEvent) {
		if (
			event.senderFrame &&
			event.senderFrame === event.sender.mainFrame &&
			isTrustedRendererDocument(event.senderFrame.url)
		)
			timeout.refresh();
	}
	ipcMain.on("cli-render-progress", progress);
	return () => checkReport(true);
}
