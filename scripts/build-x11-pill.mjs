import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

if (process.platform !== "linux") process.exit(0);

const arch = process.arch === "arm64" ? "linux-arm64" : "linux-x64";
const dir = path.join("electron", "native", "bin", arch);
const target = path.join(dir, "recordly-x11-pill");
const source = path.join("electron", "native", "x11-pill", "main.cpp");

await mkdir(dir, { recursive: true });
const build = spawnSync(
	process.env.CXX || "c++",
	["-std=c++17", "-Wall", "-Wextra", "-O2", source, "-o", target, "-lX11", "-lXext", "-lXrandr"],
	{ stdio: "inherit" },
);
if (build.status !== 0) {
	await rm(target, { force: true });
	const message =
		"[x11-pill] Requires a C++17 compiler and X11, Xext and Xrandr development packages.";
	if (process.env.CI === "true" || process.env.RECORDLY_X11_RECORDING_PILL === "1") {
		throw new Error(message, { cause: build.error });
	}
	console.warn(message, "Using the standard Electron HUD.");
}
