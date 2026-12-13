import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const out = process.argv[2];
if (!existsSync(join(import.meta.dirname, "node_modules"))) {
	// A fresh dev checkout installs the isolated, locked server dependencies once.
	if (!process.env.npm_execpath) throw Error("Run npm ci in services/recordly-mcp");
	execFileSync(
		process.execPath,
		[process.env.npm_execpath, "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
		{ cwd: import.meta.dirname },
	);
}
mkdirSync(out, { recursive: true });
await build({
	entryPoints: ["server.mjs", "probe.mjs", "cli.mjs"].map((file) =>
		join(import.meta.dirname, file),
	),
	platform: "node",
	format: "esm",
	bundle: true,
	outdir: out,
	outExtension: { ".js": ".mjs" },
	banner: {
		js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
	},
});
if (process.platform === "darwin")
	for (const [source, target, flags] of [
		["OpenProject.swift", "open-project", []],
		[
			"WindowCapture.swift",
			"window-capture",
			[
				"-parse-as-library",
				...[
					"-sectcreate",
					"__TEXT",
					"__info_plist",
					join(import.meta.dirname, "WindowCapture.plist"),
				].flatMap((arg) => ["-Xlinker", arg]),
			],
		],
	]) {
		const universal = process.argv.includes("--universal");
		const architectures = universal
			? ["arm64", "x86_64"]
			: [process.arch === "arm64" ? "arm64" : "x86_64"];
		const outputs = [];
		try {
			for (const arch of architectures) {
				const binary = join(out, universal ? target + "-" + arch : target);
				execFileSync("/usr/bin/swiftc", [
					"-target",
					arch + "-apple-macos" + (target === "window-capture" ? "15" : "13"),
					...flags,
					join(import.meta.dirname, source),
					"-o",
					binary,
				]);
				outputs.push(binary);
			}
			if (universal)
				execFileSync("/usr/bin/lipo", [
					"-create",
					...outputs,
					"-output",
					join(out, target),
				]);
		} finally {
			if (universal) for (const file of outputs) unlinkSync(file);
		}
	}
