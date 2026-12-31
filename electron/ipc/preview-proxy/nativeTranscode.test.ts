import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runNativePreviewProxy } from "./nativeTranscode";
import { createPortableHdrFilter } from "./portableHdrFilter";

const { probe, spawn, devices, resolveProbe, filters } = vi.hoisted(() => ({
	probe: vi.fn(),
	spawn: vi.fn(),
	devices: vi.fn(),
	resolveProbe: vi.fn(),
	filters: vi.fn(),
}));

vi.mock("./nativeInput", () => ({ spawnWithInput: spawn, probeWithInput: probe }));
vi.mock("node:fs/promises", () => ({ readdir: devices }));

vi.mock("../ffmpeg/binary", () => ({
	getFfmpegBinaryPath: async () => "/trusted/ffmpeg",
	getFfmpegFilterNames: filters,
	getFfprobeBinaryPath: resolveProbe,
}));

const video = {
	codec_type: "video",
	codec_name: "av1",
	pix_fmt: "yuv420p10le",
	width: 1920,
	height: 1080,
	color_transfer: "smpte2084",
	color_primaries: "bt2020",
};
const audio = { codec_type: "audio", codec_name: "opus" };
const hdr = { side_data_list: [{ side_data_type: "Mastering display metadata" }] };

function metadata(streams: object[], frames: object[] = []) {
	probe.mockResolvedValue({
		stdout: JSON.stringify({ streams, frames, format: { duration: "2.000" } }),
	});
}

function encoder(code: number, data = "fragment") {
	const child = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		exitCode: null as number | null,
		signalCode: null,
		kill: vi.fn(() => {
			child.stdout.end();
			child.stderr.end();
			child.emit("close", null);
		}),
	});
	spawn.mockImplementationOnce(() => {
		queueMicrotask(() => {
			child.stderr.end("out_time_us=1000000\n");
			child.stdout.end(Buffer.from(data));
			child.exitCode = code;
			child.emit("close", code);
		});
		return child;
	});
	return child;
}

// The input protocol is selected at import time, before the Linux backend mock.
const windowsInput = process.platform === "win32";
const source = "/media/private -name.webm";

function revoked(): never {
	throw new Error("Preview canceled");
}

function request() {
	return {
		openApprovedSource: vi.fn(() => 42),
		signal: new AbortController().signal,
		onProgress: vi.fn(),
		write: vi.fn(async (_bytes: Uint8Array) => {}),
		reset: vi.fn(async () => {}),
	};
}

describe("native preview proxy", () => {
	beforeEach(() => {
		vi.spyOn(process, "platform", "get").mockReturnValue("linux");
		devices.mockResolvedValue(["card0", "renderD128"]);
		resolveProbe.mockResolvedValue("/bundled/ffprobe");
		filters.mockResolvedValue(new Set(["scale", "zscale", "tonemap"]));
		metadata([video, audio], [hdr]);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.resetAllMocks();
	});

	it("keeps AV1 HDR10 on VAAPI, copying Opus and emitting seekable MP4 to stdout only", async () => {
		encoder(0);
		const options = request();
		expect(await runNativePreviewProxy(options)).toEqual({ backend: "ffmpeg-vaapi" });
		expect(probe.mock.calls[0][0]).toBe("/bundled/ffprobe");
		expect(spawn.mock.calls[0][0]).toBe("/trusted/ffmpeg");
		for (const { 1: args } of [probe.mock.calls[0], spawn.mock.calls[0]]) {
			expect(args).not.toContain(source);
			expect(args).toContain(windowsInput ? "fd:" : "/dev/fd/0");
			expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe(
				windowsInput ? "fd" : "file",
			);
			expect(args[args.indexOf("-format_whitelist") + 1]).toBe("mov,matroska,webm");
		}
		const args = spawn.mock.calls[0][1] as string[];
		expect(args).toContain("/dev/dri/renderD128");
		expect(args).toContain("h264_vaapi");
		expect(args[args.indexOf("-vf") + 1]).toContain(
			"scale_vaapi=w=1920:h=1080:format=p010,tonemap_vaapi=format=nv12:p=bt709",
		);
		expect(args).not.toContain("-color_range");
		expect(args[args.indexOf("-c:a") + 1]).toBe("copy");
		expect(args).toContain("+delay_moov+frag_keyframe+default_base_moof");
		expect(args.at(-1)).toBe("pipe:1");
		expect(options.onProgress).toHaveBeenCalledWith(0.5);
		expect(options.write).toHaveBeenCalledWith(Buffer.from("fragment"));
		expect(options.reset).not.toHaveBeenCalled();
		expect(filters).not.toHaveBeenCalled();
	});

	it("keeps the fast profile, audio and timestamps through a VAAPI to CPU retry", async () => {
		encoder(1);
		encoder(0);
		await runNativePreviewProxy({ ...request(), profile: "540p" });
		const [hardware, cpu] = spawn.mock.calls.map((call) => call[1] as string[]);
		expect(hardware[hardware.indexOf("-vf") + 1]).toContain("scale_vaapi=w=960:h=540");
		expect(hardware[hardware.indexOf("-b:v") + 1]).toBe("1800000");
		expect(cpu[cpu.indexOf("-vf") + 1]).toContain("960/max(dar,1),540/min(dar,1)");
		expect(cpu[cpu.indexOf("-maxrate") + 1]).toBe("1800000");
		for (const args of [hardware, cpu]) {
			expect(args[args.indexOf("-c:a") + 1]).toBe("copy");
			expect(args[args.indexOf("-fps_mode") + 1]).toBe("passthrough");
			expect(args[args.indexOf("-enc_time_base:v") + 1]).toBe("-1");
		}
	});

	it("passes 540p to the portable HDR filter without libzimg", async () => {
		devices.mockResolvedValue([]);
		filters.mockResolvedValue(new Set(["scale"]));
		encoder(0);
		await runNativePreviewProxy({ ...request(), profile: "540p" });
		const args = spawn.mock.calls[0][1] as string[];
		expect(args[args.indexOf("-vf") + 1]).toContain("960/max(dar,1),540/min(dar,1)");
	});

	it.each([
		{ ...video, color_transfer: "arib-std-b67" },
		{ ...video, sample_aspect_ratio: "4:3" },
		{ ...video, tags: { rotate: "90" } },
		{ ...video, codec_name: "h265" },
	])("tone maps unsupported GPU inputs to BT.709 on CPU", async (source) => {
		metadata([source], [hdr]);
		encoder(0);
		expect(await runNativePreviewProxy(request())).toEqual({
			backend: "ffmpeg-cpu",
			fallback: "vaapi-incompatible",
		});
		const args = spawn.mock.calls[0][1] as string[];
		expect(args).not.toContain("-hwaccel");
		expect(args).toContain("libx264");
		expect(args[args.indexOf("-vf") + 1]).toContain("tonemap=tonemap=hable");
		expect(args[args.indexOf("-color_trc") + 1]).toBe("bt709");
	});

	it.each([
		["win32", "x64", "smpte2084"],
		["darwin", "x64", "smpte2084"],
		["darwin", "x64", "arib-std-b67"],
		["darwin", "arm64", "arib-std-b67"],
		["linux", "x64", "smpte2084"],
	] as const)("uses built-in perceptual HDR conversion without libzimg on %s/%s (%s)", async (platform, arch, transfer) => {
		vi.spyOn(process, "platform", "get").mockReturnValue(platform as NodeJS.Platform);
		vi.spyOn(process, "arch", "get").mockReturnValue(arch);
		devices.mockResolvedValue([]);
		filters.mockResolvedValue(new Set(["scale", "tonemap"]));
		metadata([{ ...video, color_transfer: transfer, color_primaries: undefined }]);
		encoder(0);
		expect((await runNativePreviewProxy(request())).backend).toBe("ffmpeg-cpu");
		expect(filters).toHaveBeenCalledWith("/trusted/ffmpeg");
		const args = spawn.mock.calls[0][1] as string[];
		if (platform === "darwin" && arch === "x64") {
			expect(args.slice(0, 2)).toEqual(["-cpuflags", "0"]);
		} else {
			expect(args).not.toContain("-cpuflags");
		}
		const filter = args[args.indexOf("-vf") + 1];
		expect(filter).toBe(createPortableHdrFilter({ color_transfer: transfer }));
		expect(filter).toContain(
			`in_transfer=${transfer}:in_color_matrix=bt2020:in_primaries=bt2020`,
		);
		expect(filter).toContain("intent=perceptual");
		expect(filter).toContain("out_transfer=bt709:out_primaries=bt709,format=yuv420p");
		expect(filter).toContain("sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA");
		expect(filter).toContain("sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL");
		expect(filter).not.toContain("zscale");
		expect(args[args.indexOf("-color_trc") + 1]).toBe("bt709");
	});

	it("keeps the original source matrix and primaries when already tagged", () => {
		const filter = createPortableHdrFilter({ ...video, color_space: "bt2020nc" });
		expect(filter).not.toContain("in_color_matrix");
		expect(filter).not.toContain("in_primaries");
	});

	it("skips HDR processing and filter probes on SDR", async () => {
		vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
		vi.spyOn(process, "arch", "get").mockReturnValue("x64");
		metadata([{ ...video, color_transfer: "bt709" }]);
		encoder(0);
		expect((await runNativePreviewProxy(request())).backend).toBe("ffmpeg-cpu");
		const args = spawn.mock.calls[0][1] as string[];
		expect(args[args.indexOf("-vf") + 1]).toMatch(/:flags=bilinear,format=yuv420p,setsar=1$/);
		expect(filters).not.toHaveBeenCalled();
		expect(args).not.toContain("-color_trc");
		expect(args).not.toContain("-cpuflags");
	});

	it("does not attempt VAAPI without mastering data or a Linux render node", async () => {
		metadata([video]);
		encoder(0);
		expect((await runNativePreviewProxy(request())).fallback).toBe("vaapi-incompatible");
		metadata([video], [hdr]);
		devices.mockResolvedValue(["card0", "renderD129/other"]);
		encoder(0);
		expect((await runNativePreviewProxy(request())).fallback).toBe("vaapi-unavailable");
	});

	it.each([
		[{ ...video, pix_fmt: "yuva420p" }],
		[{ ...video, tags: { ALPHA_MODE: "1" } }],
		[video, video],
	])("rejects alpha and ambiguous video streams", async (...streams) => {
		metadata(streams);
		await expect(runNativePreviewProxy(request())).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("does not map the first audio stream when another one may be enabled", async () => {
		const aac = { codec_type: "audio", codec_name: "aac" };
		metadata(
			[
				video,
				{ ...aac, disposition: { default: 0 } },
				{ ...aac, disposition: { default: 1 } },
			],
			[hdr],
		);
		await expect(runNativePreviewProxy(request())).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("checks approval after probe discovery and before the first read", async () => {
		const options = request();
		resolveProbe.mockImplementationOnce(async () => {
			options.openApprovedSource.mockImplementation(revoked);
		});
		await expect(runNativePreviewProxy(options)).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(probe).not.toHaveBeenCalled();
		expect(spawn).not.toHaveBeenCalled();
	});

	it("does not retry a failed probe after source revocation", async () => {
		const options = request();
		probe.mockImplementationOnce(async () => {
			options.openApprovedSource.mockImplementation(revoked);
			throw new Error("Probe unavailable");
		});
		await expect(runNativePreviewProxy(options)).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(probe).toHaveBeenCalledOnce();
		expect(spawn).not.toHaveBeenCalled();
	});

	it("checks approval again between the probe and the first encoder", async () => {
		const options = request();
		probe.mockImplementationOnce(async () => {
			options.openApprovedSource.mockImplementation(revoked);
			return { stdout: JSON.stringify({ streams: [video], frames: [hdr] }) };
		});
		await expect(runNativePreviewProxy(options)).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(probe).toHaveBeenCalledOnce();
		expect(spawn).not.toHaveBeenCalled();
	});

	it("checks approval after CPU filter discovery on a hardware retry", async () => {
		encoder(1, "partial");
		const options = request();
		filters.mockImplementationOnce(async () => {
			options.openApprovedSource.mockImplementation(revoked);
			return new Set(["zscale", "tonemap"]);
		});
		await expect(runNativePreviewProxy(options)).rejects.toThrow(
			"Native preview conversion failed",
		);
		expect(options.reset).toHaveBeenCalledOnce();
		expect(filters).toHaveBeenCalledOnce();
		expect(spawn).toHaveBeenCalledOnce();
	});

	it("resets the sink after a partial hardware fragment and before restarting on CPU", async () => {
		encoder(1, "partial");
		encoder(0, "complete");
		const options = request();
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		options.reset.mockReturnValueOnce(pending);
		const result = runNativePreviewProxy(options);
		await vi.waitFor(() => expect(options.reset).toHaveBeenCalledOnce());
		expect(spawn).toHaveBeenCalledTimes(1);
		expect(options.write).toHaveBeenCalledExactlyOnceWith(Buffer.from("partial"));
		release();
		expect(await result).toEqual({
			backend: "ffmpeg-cpu",
			fallback: "vaapi-failed",
		});
		expect(options.write).toHaveBeenNthCalledWith(2, Buffer.from("complete"));
		expect(spawn.mock.calls[1][1]).toContain("libx264");
	});

	it("never retries a quota failure or passes the path back to a renderer", async () => {
		encoder(0);
		const options = request();
		options.write.mockRejectedValue(new Error(source));
		await expect(runNativePreviewProxy(options)).rejects.toThrow(
			/^Native preview conversion failed$/,
		);
		expect(options.reset).not.toHaveBeenCalled();
		expect(spawn).toHaveBeenCalledTimes(1);
	});

	it("supports legacy packaged probes without AV1 mastering data", async () => {
		probe.mockResolvedValueOnce({
			stdout: JSON.stringify({
				streams: [video],
				program_version: { version: "4.0.2-static" },
			}),
		});
		encoder(0);
		expect((await runNativePreviewProxy(request())).backend).toBe("ffmpeg-vaapi");
		expect(probe.mock.calls[0][0]).toBe("/bundled/ffprobe");
	});

	it("recovers a stalled driver after partial output, excluding writer backpressure", async () => {
		vi.useFakeTimers();
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: vi.fn(() => {
				child.stdout.end();
				child.emit("close", null);
			}),
		});
		spawn.mockImplementationOnce(() => {
			queueMicrotask(() => child.stdout.write(Buffer.from("partial")));
			return child;
		});
		encoder(0, "complete");
		const options = request();
		let release!: () => void;
		options.write.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const result = runNativePreviewProxy(options);
		await vi.advanceTimersByTimeAsync(20000);
		expect(options.write).toHaveBeenCalledTimes(1);
		expect(child.kill).not.toHaveBeenCalled();
		release();
		await vi.advanceTimersByTimeAsync(16000);
		expect(await result).toEqual({ backend: "ffmpeg-cpu", fallback: "vaapi-failed" });
		expect(child.kill).toHaveBeenCalledWith("SIGKILL");
		expect(options.reset).toHaveBeenCalledTimes(1);
	});

	it("kills the child on abort without retrying", async () => {
		const controller = new AbortController();
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: vi.fn(() => {
				child.stdout.end();
				child.emit("close", null);
			}),
		});
		spawn.mockImplementationOnce(() => {
			queueMicrotask(() => controller.abort());
			return child;
		});
		const options = request();
		await expect(
			runNativePreviewProxy({ ...options, signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(child.kill).toHaveBeenCalledWith("SIGKILL");
		expect(spawn).toHaveBeenCalledTimes(1);
		expect(options.reset).not.toHaveBeenCalled();
	});
});
