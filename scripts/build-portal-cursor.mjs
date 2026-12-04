import { spawn, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
	buildPortalCursorInstallInstructions,
	formatCargoBuildFailure,
} from "./portal-cursor-deps.mjs";

const projectRoot = process.cwd();

if (process.platform !== "linux") {
	console.log("[build-portal-cursor] Skipping: host platform is not Linux.");
	process.exit(0);
}

const crateDir = path.join(projectRoot, "electron", "native", "portal-cursor");
const archTag = process.arch === "arm64" ? "linux-arm64" : "linux-x64";
const outputDir = path.join(projectRoot, "electron", "native", "bin", archTag);
const binaryName = "recordly-portal-cursor";
const target = path.join(outputDir, binaryName);
const required = process.env.CI === "true" || process.env.RECORDLY_PORTAL_CURSOR_REQUIRED === "1";

const PKG_CONFIG_MODULES = ["libpipewire-0.3", "gstreamer-1.0", "gstreamer-app-1.0"];

function checkTool(command) {
	const { error, signal, status, stderr, stdout } = spawnSync(command, ["--version"], {
		encoding: "utf8",
	});
	if (error?.code === "ENOENT") return { missing: true };
	if (error) return { available: false, failure: `Could not start ${command}: ${error.message}` };
	if (status === 0) return { available: true };

	const reason = signal ? `signal ${signal}` : `exit code ${status}`;
	const output = stderr.trim() || stdout.trim();
	return {
		available: false,
		failure: [`${command} --version failed (${reason}).`, output].filter(Boolean).join("\n"),
	};
}

const cargo = checkTool("cargo");
const pkgConfig = checkTool("pkg-config");
const missingPkgConfigModules = pkgConfig.available
	? PKG_CONFIG_MODULES.filter(
			(module) =>
				spawnSync("pkg-config", ["--exists", module], { stdio: "ignore" }).status !== 0,
		)
	: [];

const diagnostics = [cargo.failure, pkgConfig.failure];
if (cargo.missing || pkgConfig.missing || missingPkgConfigModules.length > 0) {
	diagnostics.push(
		buildPortalCursorInstallInstructions({
			cargoAvailable: !cargo.missing,
			pkgConfigAvailable: !pkgConfig.missing,
			missingPkgConfigModules,
		}),
	);
}

const diagnostic = diagnostics.filter(Boolean).join("\n");
if (diagnostic) {
	if (required) {
		throw new Error(diagnostic);
	}
	await rm(target, { force: true });
	console.warn(
		`[build-portal-cursor] ${diagnostic}\n[build-portal-cursor] Skipping portal-cursor build; Recordly will fall back to browser capture.`,
	);
	process.exit(0);
}

// Stream cargo's stderr live (a release build takes minutes) while keeping its
// tail, so a failure can repeat the compiler's actual error.
const build = await new Promise((resolve) => {
	const child = spawn(
		"cargo",
		[
			"build",
			"--release",
			"--message-format=json-render-diagnostics",
			"--manifest-path",
			path.join(crateDir, "Cargo.toml"),
		],
		{ stdio: ["inherit", "pipe", "pipe"] },
	);
	let stdout = "";
	let stderrTail = "";
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.on("data", (chunk) => {
		process.stderr.write(chunk);
		stderrTail = (stderrTail + chunk).slice(-16_000);
	});
	child.on("error", (error) => resolve({ status: null, error, stdout, stderrTail }));
	child.on("close", (status) => resolve({ status, error: undefined, stdout, stderrTail }));
});

if (build.status !== 0) {
	throw new Error(
		formatCargoBuildFailure({
			binaryName,
			status: build.status,
			spawnError: build.error,
			stdout: build.stdout,
			stderrTail: build.stderrTail,
		}),
	);
}

let builtExecutable;
for (const line of (build.stdout ?? "").split(/\r?\n/)) {
	if (!line.startsWith("{")) continue;
	try {
		const message = JSON.parse(line);
		if (
			message?.reason === "compiler-artifact" &&
			message?.target?.name === binaryName &&
			typeof message?.executable === "string"
		) {
			builtExecutable = message.executable;
		}
	} catch {
		// Ignore non-JSON lines emitted by cargo or build scripts.
	}
}

await mkdir(outputDir, { recursive: true });
const source = builtExecutable ?? path.join(crateDir, "target", "release", binaryName);
await copyFile(source, target);
await chmod(target, 0o755);
console.log(`[build-portal-cursor] Staged ${binaryName} (${archTag}) -> ${target}`);
