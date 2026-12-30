import { spawn } from "node:child_process";
import path from "node:path";
import { getTempStorageDir } from "../../../storageLocations";
import {
	buildNativeVideoExportArgs,
	getNativeVideoInputByteSize,
	getPreferredNativeVideoEncoders,
	type NativeVideoExportStartOptions,
	parseAvailableFfmpegEncoders,
} from "../../nativeVideoExport";
import { cachedNativeVideoEncoder, setCachedNativeVideoEncoder } from "../../state";
import { execFileAsync } from "./constants";
import { removeTemporaryExportFile } from "./stream";

const MAX_ENCODER_PROBE_DIMENSION = 256;
type EncoderProbeOptions = Pick<NativeVideoExportStartOptions, "width" | "height" | "encodingMode">;

export async function getAvailableNativeVideoEncoders(ffmpegPath: string) {
	const { stdout } = await execFileAsync(ffmpegPath, ["-hide_banner", "-encoders"], {
		timeout: 15000,
		maxBuffer: 20 * 1024 * 1024,
	});

	return parseAvailableFfmpegEncoders(stdout);
}

export async function probeNativeVideoEncoder(
	ffmpegPath: string,
	encoderName: string,
	{ width, height, encodingMode }: EncoderProbeOptions,
) {
	const outputPath = path.join(
		await getTempStorageDir(),
		`recordly-export-probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`,
	);
	const args = buildNativeVideoExportArgs(
		encoderName,
		{
			width,
			height,
			frameRate: 1,
			bitrate: 1_500_000,
			encodingMode,
		},
		outputPath,
	);

	return new Promise<boolean>((resolve) => {
		let process: ReturnType<typeof spawn>;
		try {
			process = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
		} catch {
			void removeTemporaryExportFile(outputPath);
			resolve(false);
			return;
		}
		let stderrOutput = "";
		let settled = false;
		let timeout: ReturnType<typeof setTimeout>;
		const finish = (success: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			void removeTemporaryExportFile(outputPath);
			resolve(success);
		};
		const fail = () => {
			if (settled) return;
			finish(false);
			try {
				process.kill("SIGKILL");
			} catch {
				// ignore
			}
		};
		timeout = setTimeout(fail, 15000);
		// Keep the handlers installed through shutdown: a failed probe can emit
		// another stream/process error while its child is being terminated.
		process.on("error", fail);
		process.stdin?.on("error", fail);

		process.stderr?.on("data", (chunk: Buffer) => {
			stderrOutput += chunk.toString();
		});

		process.on("close", (code) => {
			if (settled) void removeTemporaryExportFile(outputPath);
			if (code !== 0 && stderrOutput.trim().length > 0) {
				console.warn(
					`[native-export] Encoder probe failed for ${encoderName}:`,
					stderrOutput.trim(),
				);
			}
			finish(code === 0);
		});

		try {
			if (!process.stdin) fail();
			else process.stdin.end(Buffer.alloc(getNativeVideoInputByteSize(width, height)));
		} catch {
			fail();
		}
	});
}

export async function resolveNativeVideoEncoder(ffmpegPath: string, options: EncoderProbeOptions) {
	// A 64px probe can fail on hardware that supports the actual export dimensions.
	const width = Math.min(options.width, MAX_ENCODER_PROBE_DIMENSION);
	const height = Math.min(options.height, MAX_ENCODER_PROBE_DIMENSION);
	const { encodingMode } = options;
	if (
		cachedNativeVideoEncoder?.ffmpegPath === ffmpegPath &&
		cachedNativeVideoEncoder.encodingMode === encodingMode &&
		cachedNativeVideoEncoder.width === width &&
		cachedNativeVideoEncoder.height === height
	) {
		return cachedNativeVideoEncoder.encoderName;
	}

	const availableEncoders = await getAvailableNativeVideoEncoders(ffmpegPath);
	const candidates = [
		...new Set([...getPreferredNativeVideoEncoders(process.platform), "libx264"]),
	];

	for (const encoderName of candidates) {
		if (!availableEncoders.has(encoderName)) {
			continue;
		}

		if (
			await probeNativeVideoEncoder(ffmpegPath, encoderName, { width, height, encodingMode })
		) {
			setCachedNativeVideoEncoder({ ffmpegPath, encodingMode, encoderName, width, height });
			return encoderName;
		}
	}

	throw new Error("No usable FFmpeg encoder was available for native export");
}
