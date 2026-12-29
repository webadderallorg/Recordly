/** Headless render CLI: electron . --render <project.recordly> [--out <file.mp4>] */
import fs from "node:fs";
import path from "node:path";
import { app, type IpcMainEvent, ipcMain } from "electron";
import {
	parseSmokeExportFps,
	parseSmokeExportQuality,
} from "../src/components/video-editor/smokeExportConfig";
import { cleanupAllExportStreams } from "./ipc/export/exportStream";
import { cleanupNativeVideoExportSessions } from "./ipc/export/nativeVideo/sessions";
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
	// Check on the output volume before spending time encoding. Both probe
	// names stay inside the private staging directory, never at the destination.
	try {
		const probe = path.join(directory, "probe");
		const link = path.join(directory, "probe-link");
		fs.writeFileSync(probe, "", { flag: "wx" });
		fs.linkSync(probe, link);
		fs.unlinkSync(link);
		fs.unlinkSync(probe);
	} catch (error) {
		fs.rmSync(directory, { recursive: true, force: true });
		throw new Error(`Cannot verify hard links in the output folder. ${String(error)}`);
	}
	const staged = path.join(directory, "output.mp4");
	const reportPath = `${staged}.report.json`;
	// A shell used for smoke testing may carry media and encoder overrides.
	for (const key of Object.keys(process.env)) {
		if (key.startsWith("RECORDLY_SMOKE_EXPORT_")) delete process.env[key];
	}
	process.env.RECORDLY_SMOKE_EXPORT_PROJECT = args.projectPath;
	process.env.RECORDLY_SMOKE_EXPORT_OUTPUT = staged;
	if (args.quality) process.env.RECORDLY_SMOKE_EXPORT_QUALITY = args.quality;
	if (args.fps) process.env.RECORDLY_SMOKE_EXPORT_FPS = args.fps;

	let finished = false;
	function finish(code: number, error?: unknown) {
		finished = true;
		clearInterval(poll);
		clearInterval(saveProgress);
		clearTimeout(timeout);
		ipcMain.off("cli-render-progress", progress);
		if (error) console.error("[cli-render]", error);
		try {
			fs.rmSync(directory, { recursive: true, force: true });
		} catch (cleanupError) {
			console.warn("[cli-render] Could not remove staging directory", cleanupError);
		}
		// app.exit skips the normal will-quit cleanup. Never let a stuck
		// stream defeat the watchdog or fire a second exit after the deadline.
		const streams = cleanupAllExportStreams({ discardPendingSaves: true });
		const native = cleanupNativeVideoExportSessions();
		if (!streams && !native) return app.exit(code);
		let deadline: NodeJS.Timeout;
		const cleanupTimeout = new Promise<void>((resolve) => {
			deadline = setTimeout(resolve, 3000);
		});
		void Promise.race([Promise.all([streams, native]), cleanupTimeout])
			.catch((error) => {
				console.warn("[cli-render] Stream cleanup failed", error);
			})
			.finally(() => {
				clearTimeout(deadline);
				app.exit(code);
			});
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
			// Only a hard link publishes atomically without replacing a concurrent
			// writer. Fail closed on filesystems without hard-link support.
			fs.linkSync(staged, args.outPath);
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
	// Saving no longer reports frames. Cross-volume exports copy to a
	// private partial MP4 before renaming it to the staged file.
	let savedBytes = 0;
	const saveProgress = setInterval(() => {
		try {
			for (const name of fs.readdirSync(directory)) {
				if (!name.endsWith(".mp4")) continue;
				const file = fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false });
				if (file?.isFile() && file.size > savedBytes) {
					savedBytes = file.size;
					timeout.refresh();
				}
			}
		} catch (error) {
			finish(1, error);
		}
	}, 30_000);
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
