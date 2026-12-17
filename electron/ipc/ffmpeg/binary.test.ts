import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	accessSync: vi.fn(),
	closeSync: vi.fn(),
	commandResult: vi.fn(),
	existsSync: vi.fn(),
	fstatSync: vi.fn(),
	openSync: vi.fn(),
	readSync: vi.fn(),
	recordAppProcessDiagnostic: vi.fn(),
	statSync: vi.fn(),
	require: vi.fn(),
}));
vi.mock("node:child_process", async () => {
	const { promisify } = await import("node:util");
	return {
		execFile: Object.assign(vi.fn(), {
			// Native execFile's custom promisifier still lets synchronous spawn throws escape.
			[promisify.custom](file: string, args: string[], options: unknown) {
				return Promise.resolve(mocks.commandResult(file, args, options)).then((result) => {
					if (result.error) throw result.error;
					if (result.status !== 0) {
						throw Object.assign(new Error("command failed"), {
							code: result.status,
							signal: result.signal,
						});
					}
					return { stdout: result.stdout ?? "" };
				});
			},
		}),
	};
});
vi.mock("node:fs", () => ({
	accessSync: mocks.accessSync,
	closeSync: mocks.closeSync,
	constants: { X_OK: 1 },
	existsSync: mocks.existsSync,
	fstatSync: mocks.fstatSync,
	openSync: mocks.openSync,
	readSync: mocks.readSync,
	statSync: mocks.statSync,
}));
vi.mock("../register/exportDiagnostics", () => ({
	recordAppProcessDiagnostic: mocks.recordAppProcessDiagnostic,
}));
vi.mock("node:module", () => ({ createRequire: () => mocks.require }));
vi.mock("electron", () => ({
	app: { isPackaged: true, getAppPath: () => "/installed/app.asar" },
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const bundledFfmpeg = "/installed/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg";
const bundledFfprobe = "/installed/app.asar.unpacked/node_modules/ffprobe-static/ffprobe";
const systemFfmpeg = "/usr/bin/ffmpeg";
const linuxEncoderList = ["libx264", "aac", "gif", "png", "mjpeg", "h264_nvenc"]
	.map((encoder) => ` V..... ${encoder}`)
	.join("\n");
const linuxFilterList = ["scale", "palettegen", "paletteuse"]
	.map((filter) => ` ... ${filter} V->V`)
	.join("\n");
const installed = new Set<string>();

beforeEach(() => {
	vi.resetModules();
	vi.stubEnv("RECORDLY_FFMPEG_PATH", undefined);
	Object.defineProperty(process, "platform", { value: "linux" });
	installed.clear();
	mocks.existsSync.mockImplementation((filePath: string) => installed.has(filePath));
	mocks.statSync.mockReset().mockImplementation((filePath: string) => ({
		isFile: () => installed.has(filePath),
	}));
	mocks.accessSync.mockReset();
	mocks.openSync.mockReset().mockImplementation(() => {
		throw new Error("Executable could not be read");
	});
	mocks.closeSync.mockReset();
	mocks.fstatSync.mockReset();
	mocks.readSync.mockReset();
	mocks.recordAppProcessDiagnostic.mockReset();
	mocks.require.mockImplementation((pkg: string) => {
		if (pkg === "ffmpeg-static") return bundledFfmpeg.replace(".asar.unpacked", ".asar");
		return { path: bundledFfprobe.replace(".asar.unpacked", ".asar") };
	});
	mocks.commandResult.mockReset().mockReturnValue({ status: 0 });
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	Object.defineProperty(process, "platform", platform);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it.each(["win32", "darwin"])("probes bundled FFmpeg once and uses it first on %s", async (os) => {
	Object.defineProperty(process, "platform", { value: os });
	installed.add(bundledFfmpeg);
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	expect(mocks.commandResult).toHaveBeenCalledExactlyOnceWith(
		bundledFfmpeg,
		["-version"],
		expect.objectContaining({ timeout: expect.any(Number), killSignal: "SIGKILL" }),
	);
});

it("tries system FFmpeg when the existing bundled executable cannot start", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	installed.add(bundledFfmpeg);
	installed.add(systemFfmpeg);
	mocks.commandResult
		.mockReturnValueOnce({
			error: Object.assign(new Error("permission denied"), { code: "EACCES" }),
		})
		.mockReturnValue({ status: 0, stdout: "/usr/bin/ffmpeg\n" });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe("/usr/bin/ffmpeg");
	await expect(getFfmpegBinaryPath()).resolves.toBe("/usr/bin/ffmpeg");
	expect(mocks.commandResult.mock.calls.filter(([file]) => file === bundledFfmpeg)).toHaveLength(
		1,
	);
});

it("handles a synchronous Windows spawn UNKNOWN and tests system candidates until one launches", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const brokenSystemFfmpeg = "C:\\Broken\\ffmpeg.exe";
	const workingSystemFfmpeg = "C:\\Tools\\ffmpeg.exe";
	for (const binary of [bundledFfmpeg, brokenSystemFfmpeg, workingSystemFfmpeg]) {
		installed.add(binary);
	}
	mocks.commandResult.mockImplementation((binary: string) => {
		if (binary === bundledFfmpeg) {
			throw Object.assign(new Error("spawn UNKNOWN private-installation"), {
				code: "UNKNOWN",
				errno: -4094,
				syscall: "spawn",
				path: "C:\\Private\\ffmpeg.exe",
			});
		}
		if (binary === "where") {
			return { status: 0, stdout: `${brokenSystemFfmpeg}\r\n${workingSystemFfmpeg}\r\n` };
		}
		return { status: binary === brokenSystemFfmpeg ? 127 : 0 };
	});
	mocks.openSync.mockReturnValueOnce(9);
	mocks.fstatSync.mockReturnValueOnce({ size: 4096 });
	mocks.readSync
		.mockImplementationOnce((_fd, buffer: Buffer) => {
			buffer.write("MZ");
			buffer.writeUInt32LE(128, 0x3c);
			return 64;
		})
		.mockImplementationOnce((_fd, buffer: Buffer) => {
			buffer.writeUInt32LE(0x4550, 0);
			buffer.writeUInt16LE(0x8664, 4);
			return 6;
		});

	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(workingSystemFfmpeg);
	expect(mocks.commandResult.mock.calls.map(([binary, args]) => [binary, args])).toEqual([
		[bundledFfmpeg, ["-version"]],
		["where", ["ffmpeg"]],
		[brokenSystemFfmpeg, ["-version"]],
		[workingSystemFfmpeg, ["-version"]],
	]);
	expect(mocks.closeSync).toHaveBeenCalledExactlyOnceWith(9);
	const entries = mocks.recordAppProcessDiagnostic.mock.calls.map(([, message]) =>
		JSON.parse(message.slice("[media-tool] ".length)),
	);
	expect(entries).toMatchObject([
		{
			tool: "ffmpeg",
			stage: "version-probe",
			source: "bundled",
			code: "UNKNOWN",
			errno: -4094,
			syscall: "spawn",
			fileBytes: 4096,
			peMachine: "0x8664",
			platform: "win32",
		},
		{ stage: "version-probe", source: "system", code: 127 },
		{ stage: "system-fallback", outcome: "selected" },
	]);
	expect(JSON.stringify(entries)).not.toMatch(/private-installation|Private|Broken|Tools/);
});

it("excludes a previously selected binary from the bundled and PATH candidates", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const fallback = "C:\\Tools\\ffmpeg.exe";
	installed.add(bundledFfmpeg);
	installed.add(bundledFfmpeg.toUpperCase());
	installed.add(fallback);
	mocks.commandResult.mockImplementation((binary: string) => ({
		status: 0,
		stdout: binary === "where" ? `${bundledFfmpeg.toUpperCase()}\r\n${fallback}\r\n` : "",
	}));
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath(bundledFfmpeg)).resolves.toBe(fallback);
	expect(mocks.commandResult.mock.calls.map(([binary]) => binary)).toEqual(["where", fallback]);
});

it("checks the Windows PATH directly when where.exe also throws", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	const fallback = "C:\\System Tools\\ffmpeg.exe";
	installed.add(bundledFfmpeg);
	installed.add(fallback);
	vi.stubEnv("PATH", '"C:\\System Tools";relative');
	mocks.commandResult.mockImplementation((binary: string) => {
		if (binary === fallback) return { status: 0 };
		throw Object.assign(new Error("spawn UNKNOWN"), {
			code: "UNKNOWN",
			errno: -4094,
			syscall: "spawn",
		});
	});
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(fallback);
	expect(mocks.commandResult.mock.calls.map(([binary]) => binary)).toEqual([
		bundledFfmpeg,
		"where",
		fallback,
	]);
	expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledWith(
		"warn",
		expect.stringContaining('"stage":"system-lookup","source":"system","code":"UNKNOWN"'),
	);
});

it.each([
	{ killed: true },
	{ code: "ETIMEDOUT" },
	{ code: "UNKNOWN", syscall: "spawn" },
])("shares one longer bundled retry when no system binary can replace a transient failure %j", async (failure) => {
	Object.defineProperty(process, "platform", { value: "win32" });
	installed.add(bundledFfmpeg);
	let attempts = 0;
	mocks.commandResult.mockImplementation((binary: string) => {
		if (binary === "where") return { status: 1 };
		if (++attempts === 1) throw Object.assign(new Error("Launch failed"), failure);
		return { status: 0 };
	});
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(Promise.all([getFfmpegBinaryPath(), getFfmpegBinaryPath()])).resolves.toEqual([
		bundledFfmpeg,
		bundledFfmpeg,
	]);
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	const probes = mocks.commandResult.mock.calls.filter(([binary]) => binary === bundledFfmpeg);
	expect(probes).toHaveLength(2);
	expect(probes[1][2].timeout).toBeGreaterThan(probes[0][2].timeout);
});

it("bounds repeated failed probes during recovery and checks again on a later recording", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	installed.add(bundledFfmpeg);
	const now = vi.spyOn(Date, "now").mockReturnValue(1000);
	let attempts = 0;
	mocks.commandResult.mockImplementation((binary: string) => {
		if (binary === "where") return { status: 1 };
		if (++attempts <= 2)
			return { error: Object.assign(new Error("Timeout"), { killed: true }) };
		return { status: 0 };
	});
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).rejects.toThrow(/ETIMEDOUT/);
	await expect(getFfmpegBinaryPath()).rejects.toThrow(/ETIMEDOUT/);
	expect(attempts).toBe(2);
	now.mockReturnValue(61_000);
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	expect(attempts).toBe(3);
});

it("reports the bundled failure if there is no system fallback", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	installed.add(bundledFfmpeg);
	mocks.commandResult
		.mockReturnValueOnce({
			error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
		})
		.mockReturnValue({ status: 1 });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).rejects.toThrow(
		/Bundled FFmpeg.*ETIMEDOUT.*no system FFmpeg/,
	);
});

it.each([
	"...",
	"..",
])("prefers a compatible system FFmpeg on Linux with %s filter flags", async (filterFlags) => {
	installed.add(bundledFfmpeg);
	installed.add(systemFfmpeg);
	mocks.commandResult.mockImplementation((_file, args: string[]) => {
		if (args.includes("-encoders")) return { status: 0, stdout: linuxEncoderList };
		if (args.includes("-filters")) {
			return { status: 0, stdout: linuxFilterList.replaceAll("...", filterFlags) };
		}
		return { status: 0, stdout: `${systemFfmpeg}\n` };
	});
	const { getFfmpegBinaryPath, getFfmpegFilterNames } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(systemFfmpeg);
	await expect(getFfmpegBinaryPath()).resolves.toBe(systemFfmpeg);
	await expect(getFfmpegFilterNames(systemFfmpeg)).resolves.toEqual(
		new Set(["scale", "palettegen", "paletteuse"]),
	);
	expect(mocks.commandResult.mock.calls.filter(([file]) => file === systemFfmpeg)).toHaveLength(
		2,
	);
	expect(mocks.commandResult.mock.calls.some(([file]) => file === bundledFfmpeg)).toBe(false);
});

it.each([
	["H.264 software fallback", linuxEncoderList.replace("libx264", "mpeg4"), linuxFilterList],
	["GIF palette support", linuxEncoderList, linuxFilterList.replace("paletteuse", "pad")],
])("keeps the Linux bundle if system FFmpeg lacks %s", async (_feature, encoders, filters) => {
	installed.add(bundledFfmpeg);
	installed.add(systemFfmpeg);
	mocks.commandResult
		.mockReturnValueOnce({ status: 0, stdout: `${systemFfmpeg}\n` })
		.mockReturnValueOnce({ status: 0, stdout: encoders })
		.mockReturnValue({ status: 0, stdout: filters });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
});

it("uses a working system binary as the fallback when no Linux bundle is installed", async () => {
	installed.add(systemFfmpeg);
	mocks.commandResult
		.mockReturnValueOnce({ status: 0, stdout: `${systemFfmpeg}\n` })
		.mockReturnValueOnce({ status: 0, stdout: "" })
		.mockReturnValue({ status: 0 });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(systemFfmpeg);
});

it("reports a bundled failure when system FFmpeg also cannot run", async () => {
	installed.add(bundledFfmpeg);
	installed.add(systemFfmpeg);
	mocks.commandResult
		.mockReturnValueOnce({ status: 0, stdout: `${systemFfmpeg}\n` })
		.mockReturnValue({ status: 127 });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).rejects.toThrow(/Bundled FFmpeg.*127.*no system FFmpeg/);
});

it.each([
	"win32",
	"darwin",
	"linux",
])("uses a working explicit override first on %s", async (os) => {
	Object.defineProperty(process, "platform", { value: os });
	installed.add(bundledFfmpeg);
	const override = path.resolve("custom-ffmpeg");
	installed.add(override);
	vi.stubEnv("RECORDLY_FFMPEG_PATH", " custom-ffmpeg ");
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(override);
	expect(mocks.commandResult).toHaveBeenCalledExactlyOnceWith(
		override,
		["-version"],
		expect.anything(),
	);
});

it("continues with the bundle when an override points to a directory", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	installed.add(bundledFfmpeg);
	vi.stubEnv("RECORDLY_FFMPEG_PATH", process.cwd());
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("RECORDLY_FFMPEG_PATH"));
});

it("continues with the bundle when an executable override cannot run", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	installed.add(bundledFfmpeg);
	const override = path.resolve("broken-ffmpeg");
	installed.add(override);
	vi.stubEnv("RECORDLY_FFMPEG_PATH", override);
	mocks.commandResult.mockReturnValueOnce({ status: 127 });
	const { getFfmpegBinaryPath } = await import("./binary");
	await expect(getFfmpegBinaryPath()).resolves.toBe(bundledFfmpeg);
	expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("RECORDLY_FFMPEG_PATH"));
});

it("prefers the packaged macOS companion probe over the npm binary", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	const nativeProbe = path.join("/installed", "ffprobe");
	installed.add(nativeProbe);
	installed.add(bundledFfprobe);
	const { getFfprobeBinaryPath } = await import("./binary");
	await expect(getFfprobeBinaryPath()).resolves.toBe(nativeProbe);
	expect(mocks.commandResult).toHaveBeenCalledTimes(1);
});

it("falls through a broken source-built Linux FFprobe to the bundled alternative", async () => {
	const sourceBuilt = path.join(
		"/installed/app.asar.unpacked",
		"node_modules",
		"ffmpeg-static",
		"ffprobe-recordly",
	);
	installed.add(sourceBuilt);
	installed.add(bundledFfprobe);
	mocks.commandResult.mockReturnValueOnce({ status: null, signal: "SIGSEGV" });
	const { getFfprobeBinaryPath } = await import("./binary");
	await expect(getFfprobeBinaryPath()).resolves.toBe(bundledFfprobe);
	expect(mocks.commandResult.mock.calls.map(([file]) => file)).toEqual([
		sourceBuilt,
		bundledFfprobe,
	]);
});

it("keeps a stalled FFprobe check pending without blocking callers and shares it", async () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	installed.add(bundledFfprobe);
	installed.add("/usr/bin/ffprobe");
	const startup = Promise.withResolvers<{ error: Error }>();
	mocks.commandResult
		.mockReturnValueOnce(startup.promise)
		.mockReturnValue({ status: 0, stdout: "/usr/bin/ffprobe\n" });
	const { getFfprobeBinaryPath } = await import("./binary");
	const first = getFfprobeBinaryPath();
	const second = getFfprobeBinaryPath();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(mocks.commandResult).toHaveBeenCalledTimes(1);

	startup.resolve({ error: Object.assign(new Error("timed out"), { killed: true }) });
	await expect(Promise.all([first, second])).resolves.toEqual([
		"/usr/bin/ffprobe",
		"/usr/bin/ffprobe",
	]);
});
