import { spawnSync } from "node:child_process";
import {
	constants,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function getElectronDevArgs(): string[] {
	const args = [".", "--no-sandbox"];
	if (process.platform === "darwin" && Number.parseInt(os.release(), 10) >= 27) {
		// macOS registers Chromium's camera utility as a foreground app, even
		// when it just enumerates devices. In-process capture uses shared memory.
		args.push(
			"--enable-features=RunVideoCaptureServiceInBrowserProcess",
			"--disable-video-capture-use-gpu-memory-buffer",
		);
	}
	return args;
}

// npm can replace node_modules while Vite still owns a running Electron.
// macOS needs the executable on disk to evaluate the Keychain ACL. Publish
// the entire bundle atomically so concurrent launches never see a partial copy.
export function stageMacRuntime(bundle: string, destination: string): string {
	const entry = path.join(destination, "index.cjs");
	if (!existsSync(entry)) {
		const parent = path.dirname(destination);
		mkdirSync(parent, { recursive: true, mode: 0o700 });
		const staging = mkdtempSync(path.join(parent, ".install-"));
		try {
			cpSync(bundle, path.join(staging, "Electron.app"), {
				recursive: true,
				verbatimSymlinks: true,
				mode: constants.COPYFILE_FICLONE,
			});
			// vite-plugin-electron accepts a module exporting the executable path.
			writeFileSync(
				path.join(staging, "index.cjs"),
				'module.exports = require("node:path").join(__dirname, "Electron.app/Contents/MacOS/Electron");\n',
			);
			renameSync(staging, destination);
		} catch (error) {
			rmSync(staging, { recursive: true, force: true });
			if (!existsSync(entry)) throw error;
		}
	}
	return pathToFileURL(entry).href;
}

export function prepareElectronDevRuntime(projectRoot: string): string | undefined {
	if (process.platform !== "darwin") return;
	const require = createRequire(path.join(projectRoot, "package.json"));
	const executable = require("electron") as string;
	restoreLaunchMetadata(executable);
	if (process.env.ELECTRON_OVERRIDE_DIST_PATH) return;
	const version = require("electron/package.json").version;
	const destination = path.join(
		os.homedir(),
		"Library",
		"Caches",
		"Recordly-dev",
		"electron",
		`${version}-${process.arch}`,
	);
	return stageMacRuntime(path.resolve(path.dirname(executable), "../.."), destination);
}

/** Restore the launch metadata changed by earlier Recordly dev runs. */
function restoreLaunchMetadata(executable: string): void {
	const infoPlist = path.resolve(path.dirname(executable), "..", "Info.plist");
	const current = spawnSync(
		"/usr/bin/plutil",
		["-extract", "LSUIElement", "raw", "-o", "-", infoPlist],
		{
			encoding: "utf8",
		},
	);
	if (current.status !== 0 || current.stdout.trim() !== "true") return;
	const result = spawnSync("/usr/bin/plutil", ["-remove", "LSUIElement", infoPlist], {
		encoding: "utf8",
	});
	if (result.status !== 0) {
		throw new Error(
			`Could not configure macOS Electron launch identity: ${result.stderr || result.error}`,
		);
	}
}
