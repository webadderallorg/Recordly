import { getRenderableVideoUrl } from "@/lib/assetPath";
import type { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import { buildExportRenderOptions } from "../export/buildExportRenderOptions";
import type { useEditorExportController } from "../export/useEditorExportController";
import {
	findClipAtTimelineTime,
	getTimelineDurationMs,
	mapTimelineTimeToSourceTime,
} from "../types";
import { evenSamples, reviewBounds, reviewTimeline } from "./agentPreviewReview";

type Input = Parameters<typeof useEditorExportController>[0];
export type AgentPreviewCommand = { kind: "preview"; revision: string } & (
	| { mode: "frames"; timesMs: number[] }
	| { mode: "sheet" | "review"; startMs?: number; endMs?: number; count: number }
);

function waitFor(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal) {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const finish = () => {
			video.removeEventListener(event, ready);
			video.removeEventListener("error", fail);
			signal.removeEventListener("abort", fail);
		};
		const ready = () => {
			finish();
			resolve();
		};
		const fail = () => {
			finish();
			reject(new Error("Preview unavailable"));
		};
		video.addEventListener(event, ready);
		video.addEventListener("error", fail);
		signal.addEventListener("abort", fail);
	});
}

function visibleBoxes(renderer: FrameRenderer) {
	const boxes = [];
	const sprites = renderer.annotations.annotationSprites.map(({ annotation, sprite }) => ({
		id: annotation.id,
		sprite,
	}));
	if (renderer.scene.webcamRootContainer?.visible && renderer.webcam.webcamSprite)
		sprites.push({ id: "webcam", sprite: renderer.webcam.webcamSprite });
	if (renderer.captions.captionSprite)
		sprites.push({ id: "captions", sprite: renderer.captions.captionSprite });
	for (const { id, sprite } of sprites) {
		if (!sprite.visible || sprite.alpha <= 0) continue;
		const { x, y, width, height } = sprite.getBounds();
		boxes.push({ id, x, y, width, height });
	}
	return boxes;
}

export async function renderAgentPreview(
	input: Input,
	request: AgentPreviewCommand,
	stillCurrent: () => boolean,
) {
	const { videoPath, timeline, appearance } = input;
	const clips = timeline.clipRegions;
	const durationMs = getTimelineDurationMs(clips, 0);
	if (!videoPath || !durationMs || !stillCurrent())
		return { error: "Preview unavailable. Inspect the editor again." };
	const container = input.videoPlaybackRef.current?.containerRef?.current;
	const scene = buildExportRenderOptions({
		...input,
		previewWidth: container?.clientWidth || 1920,
		previewHeight: container?.clientHeight || 1080,
		shadowIntensity: appearance.shadowIntensity,
		onProgress: () => undefined,
	});
	let timesMs: number[];
	let review: ReturnType<typeof reviewTimeline> | undefined;
	if (request.mode === "frames") {
		timesMs = request.timesMs;
		if (
			!Array.isArray(timesMs) ||
			!timesMs.length ||
			timesMs.length > 6 ||
			timesMs.some(
				(ms, i) =>
					!Number.isSafeInteger(ms) ||
					ms < 0 ||
					ms >= durationMs ||
					(i > 0 && ms <= timesMs[i - 1]),
			)
		)
			return { error: "Use 1–6 increasing timeline times before the project ends." };
	} else if (request.mode === "sheet" || request.mode === "review") {
		const { startMs = 0, endMs = durationMs, count } = request;
		if (
			![startMs, endMs, count].every(Number.isSafeInteger) ||
			startMs < 0 ||
			endMs > durationMs ||
			count < 2 ||
			count > 12 ||
			endMs - startMs < count
		)
			return { error: "Choose 2–12 samples inside the edited timeline." };
		const range = { startMs, endMs, count };
		if (request.mode === "review") review = reviewTimeline(scene, durationMs, range);
		timesMs = review?.timesMs ?? evenSamples(range);
	} else return { error: "Unknown preview mode." };

	const sheet = request.mode !== "frames";
	const size = input.dimensions.canvasDimensions;
	const scale = (sheet ? 400 : 960) / Math.max(size.width, size.height);
	const width = Math.max(1, Math.round(size.width * scale)),
		height = Math.max(1, Math.round(size.height * scale));
	const columns = sheet ? Math.ceil(Math.sqrt(timesMs.length)) : 1;
	const tileHeight = height + (sheet ? 24 : 0);
	const canvas = document.createElement("canvas");
	canvas.width = columns * width;
	canvas.height = tileHeight * (sheet ? Math.ceil(timesMs.length / columns) : 1);
	const ctx = canvas.getContext("2d", { alpha: false });
	if (!ctx) return { error: "Canvas unavailable." };
	ctx.font = "14px monospace";
	ctx.fillStyle = "#ffffff";
	const jpeg = () => canvas.toDataURL("image/jpeg", 0.86).split(",")[1];

	// Use a separate media element. Never seek or pause the editor's own video.
	const video = document.createElement("video");
	video.muted = true;
	video.preload = "auto";
	video.crossOrigin = "anonymous";
	const abort = new AbortController();
	let renderer: FrameRenderer | undefined;
	const blurFailure = new Error(
		"Preview withheld because webcam background blur is unavailable.",
	);
	const timeout = setTimeout(() => {
		abort.abort();
		renderer?.cancelPendingMedia();
	}, 25000);
	const sourceAt = (ms: number) => mapTimelineTimeToSourceTime(ms, clips);
	try {
		const [{ FrameRenderer }, url] = await Promise.all([
			import("@/lib/exporter/modernFrameRenderer"),
			getRenderableVideoUrl(videoPath),
		]);
		const loaded = waitFor(video, "loadeddata", abort.signal);
		video.src = url;
		await loaded;
		if (!stillCurrent()) return { error: "Editor changed during preview." };
		renderer = new FrameRenderer({
			...scene,
			onWebcamBackgroundBlurWarning: () => {
				throw blurFailure;
			},
			timelineEffects: true,
			width,
			height,
			videoWidth: video.videoWidth,
			videoHeight: video.videoHeight,
			sampleSourceTimeMs: sourceAt,
		});
		await renderer.initialize();
		const images: string[] = [];
		const samples = [];
		const bounds = [];
		for (const [index, timeMs] of timesMs.entries()) {
			abort.signal.throwIfAborted();
			if (!stillCurrent()) return { error: "Editor changed during preview." };
			const sourceMs = sourceAt(timeMs);
			const gap = !findClipAtTimelineTime(timeMs, clips);
			if (!gap && Math.abs(video.currentTime - sourceMs / 1000) > 0.0001) {
				const target = Number.isFinite(video.duration)
					? Math.min(sourceMs / 1000, Math.max(0, video.duration - 0.001))
					: sourceMs / 1000;
				const sought = waitFor(video, "seeked", abort.signal);
				video.currentTime = target;
				await sought;
				if (Math.abs(video.currentTime - sourceMs / 1000) > 0.12)
					return { error: "Cannot seek this source accurately." };
			}
			const frame = gap ? null : new VideoFrame(video, { timestamp: sourceMs * 1000 });
			try {
				await renderer.renderFrame(
					frame,
					sourceMs * 1000,
					sourceMs * 1000,
					undefined,
					timeMs * 1000,
				);
				const x = (index % columns) * width,
					y = sheet ? Math.floor(index / columns) * tileHeight : 0;
				ctx.drawImage(renderer.getCanvas(), x, y, width, height);
				if (sheet) ctx.fillText(timeMs + " ms", x + 4, y + height + 17, width - 8);
				else images.push(jpeg());
				samples.push({
					timeMs,
					sourceMs: gap ? null : sourceMs,
					zoom: gap
						? null
						: Number(renderer.motion.animationState.appliedScale.toFixed(3)),
				});
				if (review && !gap)
					bounds.push(...reviewBounds(visibleBoxes(renderer), width, height, timeMs));
			} finally {
				frame?.close();
			}
		}
		if (!stillCurrent()) return { error: "Editor changed during preview." };
		abort.signal.throwIfAborted();
		if (sheet) images.push(jpeg());
		if (images.reduce((n, s) => n + s.length, 0) > 3500000)
			return { error: "Request fewer preview frames." };
		const findings = review ? [...review.findings, ...bounds] : [];
		return {
			revision: request.revision,
			durationMs,
			width,
			height,
			timesMs,
			samples,
			images,
			...(review && {
				zoomCount: review.zoomCount,
				overlayCount: review.overlayCount,
				candidateCount: review.candidateCount,
				findings: findings.slice(0, 60),
				findingCount: findings.length,
				needsReview: findings.length > 0,
			}),
		};
	} catch (error) {
		if (error === blurFailure) return { error: blurFailure.message };
		return {
			error: abort.signal.aborted
				? "Preview timed out. Request fewer frames."
				: "Could not render preview. Ensure all project media is available.",
		};
	} finally {
		clearTimeout(timeout);
		abort.abort();
		video.removeAttribute("src");
		video.load();
		renderer?.destroy();
	}
}
