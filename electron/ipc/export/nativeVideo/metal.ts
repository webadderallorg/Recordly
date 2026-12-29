import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { app } from "electron";
import { METAL_FRAME_FLOATS } from "../../../../src/shared/metalFrame";
import type { NativeStaticGpuAttemptOptions } from "./gpuAttempt";
import type { createMetalValidation } from "./metalValidation";
import type { NativeStaticLayoutExportOptions } from "./types";

export function supportsMetalLayout(options: NativeStaticLayoutExportOptions) {
	return (
		!options.backgroundImagePath &&
		(!options.shadowIntensity || (!!options.metalShadow && !!options.metalShadowPadding)) &&
		/^#[0-9a-f]{6}$/i.test(options.backgroundColor ?? "") &&
		(options.metalFrames
			? options.metalFrames instanceof Float32Array &&
				options.metalFrames.length ===
					METAL_FRAME_FLOATS * Math.ceil(options.durationSec * options.frameRate)
			: !options.borderRadius &&
				!options.shadowIntensity &&
				!options.webcamInputPath &&
				!options.cursorAtlasPngDataUrl &&
				!options.metalClicks) &&
		!options.cursorTelemetry?.length &&
		!options.sourceCropWidth &&
		!options.sourceCropHeight &&
		!options.timelineSegments?.length &&
		(!options.zoomTelemetry ||
			options.zoomTelemetry.length === Math.ceil(options.durationSec * options.frameRate))
	);
}

export async function renderMetalLayout({
	options,
	session,
	chunkDirectory,
	videoOnlyPath,
	metrics,
	onProgress,
	validation,
}: NativeStaticGpuAttemptOptions & { validation?: ReturnType<typeof createMetalValidation> }) {
	const helper = path.join(
		app.getAppPath().replace(/app\.asar$/, "app.asar.unpacked"),
		"electron",
		"native",
		"bin",
		"darwin-arm64",
		"recordly-metal-export",
	);
	const plan = path.join(chunkDirectory, "metal.json");
	const saveAtlas = async (name: string, url?: string | null) => {
		if (!url) return undefined;
		if (!url.startsWith("data:image/png;base64,") || url.length > 32 * 1024 * 1024)
			throw new Error("Invalid Metal atlas");
		const file = path.join(chunkDirectory, name);
		await fs.writeFile(file, Buffer.from(url.slice(22), "base64"), { mode: 0o600, flag: "wx" });
		return file;
	};
	const layerImages: string[] = [];
	let layersPath: string | undefined;
	if (options.metalLayers) {
		const { images, commands } = options.metalLayers;
		if (
			!Array.isArray(images) ||
			!(commands instanceof Float32Array) ||
			commands.length % 12 ||
			commands.length > 12000000 ||
			!commands.every(Number.isFinite)
		)
			throw Error("Invalid Metal layer commands");
		let bytes = 0;
		for (const image of images) {
			if (session.terminating) throw Error("Metal export cancelled");
			bytes += image.length;
			if (bytes > 128 * 1024 * 1024) throw Error("Metal overlay texture budget exceeded");
			const file = await saveAtlas("layer-" + layerImages.length + ".png", image);
			if (!file) throw Error("Missing Metal layer");
			layerImages.push(file);
		}
		layersPath = path.join(chunkDirectory, "layers.bin");
		await fs.writeFile(layersPath, commands, { mode: 0o600, flag: "wx" });
	}
	const framesPath = options.metalFrames ? path.join(chunkDirectory, "frames.bin") : undefined;
	if (framesPath && options.metalFrames) {
		// Older helpers must reject this job rather than silently omit overlays or redactions.
		const layered = layersPath || options.backgroundVideoPath;
		await fs.writeFile(
			framesPath,
			layered ? [Buffer.from("LYR1"), options.metalFrames] : options.metalFrames,
			{ mode: 0o600, flag: "wx" },
		);
	}
	const cursorPath = await saveAtlas("cursor.png", options.cursorAtlasPngDataUrl);
	const clicksPath = await saveAtlas("clicks.png", options.metalClicks);
	const {
		inputPath,
		width,
		height,
		frameRate,
		bitrate,
		durationSec,
		contentWidth,
		contentHeight,
		offsetX,
		offsetY,
		backgroundColor,
		zoomTelemetry,
	} = options;
	await fs.writeFile(
		plan,
		JSON.stringify({
			inputPath,
			validationStartFrame: validation?.startFrame,
			outputPath: videoOnlyPath,
			framesPath,
			layersPath,
			layerImages,
			backgroundVideoPath: options.backgroundVideoPath,
			backgroundBlurPx: options.backgroundBlurPx,
			cursorPath,
			clicksPath,
			webcamInputPath: options.webcamInputPath,
			webcamTimeOffsetMs: options.webcamTimeOffsetMs,
			wallpaperPath: await saveAtlas("wallpaper.png", options.metalWallpaper),
			shadowPath: await saveAtlas("shadow.png", options.metalShadow),
			shadowPadding: options.metalShadowPadding,
			width,
			height,
			frameRate,
			bitrate,
			durationSec,
			contentWidth,
			contentHeight,
			offsetX,
			offsetY,
			backgroundColor,
			zoomTelemetry,
		}),
		{ mode: 0o600 },
	);
	if (session.terminating) throw new Error("Metal export cancelled");
	const started = performance.now();
	const totalFrames = Math.ceil(durationSec * frameRate);
	const backend = "macos-metal-compositor";
	const child = spawn(helper, [plan], { stdio: ["ignore", "pipe", "pipe"] });
	session.currentProcess = child;
	let error = "";
	let stalled = false;
	const watchdog = setTimeout(() => {
		stalled = true;
		child.kill("SIGKILL");
	}, 60_000);
	try {
		child.stderr.on("data", (chunk) => {
			error = (error + chunk).slice(-1024);
		});
		createInterface({ input: child.stdout }).on("line", (line) => {
			const currentFrame = Number(line);
			if (
				!Number.isInteger(currentFrame) ||
				currentFrame < 1 ||
				currentFrame > totalFrames ||
				session.terminating
			)
				return;
			watchdog.refresh();
			if (currentFrame === validation?.startFrame) validation.begin();
			onProgress?.({
				sessionId: options.sessionId,
				backend,
				currentFrame,
				totalFrames,
				percentage: (96 * currentFrame) / totalFrames,
			});
		});
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("close", (code) => {
				if (code === 0 && !session.terminating && !stalled) resolve();
				else
					reject(
						new Error(
							stalled ? "Metal export stalled" : error || "Metal export interrupted",
						),
					);
			});
		});
	} finally {
		clearTimeout(watchdog);
		session.currentProcess = null;
	}
	const elapsedMs = performance.now() - started;
	metrics.chunkCount = 1;
	metrics.chunkDurationSec = durationSec;
	metrics.chunkExecMs = elapsedMs;
	metrics.chunks.push({
		index: 0,
		startSec: 0,
		durationSec,
		backend,
		elapsedMs,
		outputBytes: (await fs.stat(videoOnlyPath)).size,
	});
	return { didRenderVideo: true, didMuxAudioInline: false };
}
