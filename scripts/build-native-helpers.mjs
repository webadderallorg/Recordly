import { spawnSync } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const projectRoot = process.cwd();
const iosBuild = spawnSync(process.execPath, ["scripts/build-ios-device-helper.mjs"], {
	stdio: "inherit",
});
if (iosBuild.status !== 0) throw new Error("iOS device helper build failed");
const nativeRoot = path.join(projectRoot, "electron", "native");
const moduleCacheRoot = path.join(os.tmpdir(), "recordly-swift-module-cache");
const nodeHeaders = path.resolve(path.dirname(process.execPath), "..", "include", "node");

if (process.platform === "linux") {
	const arch = process.arch === "arm64" ? "linux-arm64" : "linux-x64";
	const output = path.join(nativeRoot, "bin", arch);
	await mkdir(output, { recursive: true });
	const build = spawnSync(
		"cc",
		[
			"-std=c11",
			"-O2",
			"-Wall",
			"-Wextra",
			path.join(nativeRoot, "X11ShortcutLayout.c"),
			"-lX11",
			"-o",
			path.join(output, "recordly-x11-shortcut-layout"),
		],
		{ stdio: "inherit" },
	);
	if (build.status !== 0)
		throw build.error ?? new Error("Failed to build X11 shortcut layout helper");
	process.exit(0);
}

if (process.platform !== "darwin") {
	console.log("[build-native-helpers] Skipping: no native helpers for this platform.");
	process.exit(0);
}

function getTargetConfigs() {
	return [
		{
			archTag: "darwin-arm64",
			swiftTarget: "arm64-apple-macos14.0",
		},
		{
			archTag: "darwin-x64",
			swiftTarget: "x86_64-apple-macos14.0",
		},
	];
}

const helpers = [
	{ source: "DockIcon.swift", output: "recordly-dock-icon" },
	{ source: "VisionMasks.swift", output: "recordly-vision-masks" },
	{ source: "MetalVideoExport.swift", output: "recordly-metal-export" },
	{
		source: "PermissionDragHelper.swift",
		output: "recordly-permission-drag-helper",
	},
	{
		source: "ScreenCaptureKitRecorder.swift",
		output: "recordly-screencapturekit-helper",
	},
	{
		source: "ScreenCaptureKitWindowList.swift",
		output: "recordly-window-list",
	},
	{
		source: "SystemCursorAssets.swift",
		output: "recordly-system-cursors",
	},
	{
		source: "NativeCursorMonitor.swift",
		output: "recordly-native-cursor-monitor",
	},
];

const swiftcCheck = spawnSync("swiftc", ["--version"], { encoding: "utf8" });
if (swiftcCheck.status !== 0) {
	const details = [swiftcCheck.stderr, swiftcCheck.stdout].filter(Boolean).join("\n").trim();
	throw new Error(details || "swiftc is unavailable; install Xcode Command Line Tools.");
}

for (const target of getTargetConfigs()) {
	const outputDir = path.join(nativeRoot, "bin", target.archTag);
	await mkdir(outputDir, { recursive: true });

	const addonPath = path.join(outputDir, "recordly-saved-sign-in.node");
	const addon = spawnSync(
		"xcrun",
		[
			"clang",
			"-std=c11",
			"-O2",
			"-Wall",
			"-Wextra",
			"-Werror",
			"-target",
			target.swiftTarget,
			"-I",
			nodeHeaders,
			"-bundle",
			"-undefined",
			"dynamic_lookup",
			"-framework",
			"CoreFoundation",
			"-framework",
			"Security",
			path.join(nativeRoot, "SavedSignInKeychain.c"),
			"-o",
			addonPath,
		],
		{ encoding: "utf8", timeout: 120000 },
	);
	if (addon.status !== 0) {
		const details = [addon.error?.message, addon.stderr, addon.stdout]
			.filter(Boolean)
			.join("\n");
		throw new Error(`Could not build the saved sign-in addon (${target.archTag}): ${details}`);
	}
	console.log(`[build-native-helpers] Built saved sign-in Keychain addon (${target.archTag})`);

	for (const helper of helpers) {
		const sourcePath = path.join(nativeRoot, helper.source);
		const outputPath = path.join(outputDir, helper.output);

		const result = spawnSync(
			"swiftc",
			["-O", "-target", target.swiftTarget, sourcePath, "-o", outputPath],
			{
				encoding: "utf8",
				env: {
					...process.env,
					CLANG_MODULE_CACHE_PATH: path.join(moduleCacheRoot, "clang"),
					SWIFT_MODULECACHE_PATH: path.join(moduleCacheRoot, "swift"),
				},
				timeout: 120000,
			},
		);

		if (result.status !== 0) {
			const details = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
			throw new Error(details || `Failed to compile ${helper.source} for ${target.archTag}`);
		}

		await chmod(outputPath, 0o755);
		console.log(
			`[build-native-helpers] Built ${helper.output} (${target.archTag}) -> ${outputPath}`,
		);
	}
}
