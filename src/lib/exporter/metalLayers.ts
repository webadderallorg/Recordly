import { shortcutScale } from "@/components/video-editor/annotations/geometry";
import { isOpaqueHexColor } from "@/components/video-editor/annotations/mask";
import {
	activeMasks,
	annotationPose,
	annotationRect,
	byLayer,
	isAnnotationActiveAtTime,
} from "@/components/video-editor/annotations/scene";
import { shortcutBlurPx } from "@/components/video-editor/annotations/shortcuts";
import { ensureCaptionFontLoaded } from "@/components/video-editor/captionFonts";
import {
	BASE_PREVIEW_WIDTH,
	BLUR_ANNOTATION_STRENGTH,
	type CropRegion,
} from "@/components/video-editor/types";
import { preloadAnnotationAssets, renderAnnotationToCanvas } from "./annotationRenderer";
import { FrameCaptions } from "./modernFrameCaptions";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";
import type { NativeStaticLayoutZoomSample } from "./nativeStaticLayoutOverlays";

// Kinds 0/1 draw below/above the webcam, 2–4 redact the source (blur,
// pixelate, solid), 5/6 reapply manual blur/solid masks in scene order.
// A draw command is three float4s, read by MetalVideoExport.swift. Rasterize
// each distinct visual once; motion and word transitions need only a new pose.
export async function buildMetalLayers(
	config: VideoExporterConfig,
	mask: CropRegion,
	zoom: NativeStaticLayoutZoomSample[] | undefined,
	sourceTimes: Float64Array | undefined,
	count: number,
	check: () => void,
) {
	const viewport = { x: 0, y: 0, width: config.width, height: config.height };
	const annotations = (config.annotationRegions ?? [])
		.filter((region) => region.type !== "spotlight" || !region.disabled)
		.sort(byLayer);
	const assets = await preloadAnnotationAssets(annotations);
	const images: string[] = [];
	let bytes = 0;
	function addImage(canvas: HTMLCanvasElement) {
		const png = canvas.toDataURL("image/png");
		bytes += png.length;
		if (!png.startsWith("data:image/png;base64,") || bytes > 128 * 1024 * 1024)
			throw Error("Metal overlay texture budget exceeded");
		return images.push(png) - 1;
	}
	const sprites = new Map<string, number>();
	const masks = annotations.filter((a) => a.type === "blur");
	for (const a of annotations) {
		check();
		if (a.type === "blur") continue;
		const rect = annotationRect(a, a.type === "shortcut" ? viewport : mask);
		if (rect.width <= 0 || rect.height <= 0) continue;
		const canvas = await renderAnnotationToCanvas(
			a,
			rect.width,
			rect.height,
			mask.width / BASE_PREVIEW_WIDTH,
			assets,
		);
		if (!canvas) throw Error("Could not prepare Metal annotation");
		sprites.set(a.id, addImage(canvas));
	}
	let captions: FrameCaptions | undefined;
	if (config.autoCaptions?.length && config.autoCaptionSettings?.enabled) {
		await ensureCaptionFontLoaded(config.autoCaptionSettings);
		check();
		captions = new FrameCaptions({ config });
		captions.setupCaptionResources();
	}
	const captionImages = new Map<string, number>();
	const commands: number[] = [];
	let nextYield = performance.now() + 32;
	for (let i = 0; i < count; i++) {
		if (i % 16 === 0 && performance.now() > nextYield) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			check();
			nextYield = performance.now() + 32;
		}
		const sourceMs = sourceTimes ? sourceTimes[i] * 1000 : (i * 1000) / config.frameRate;
		if (sourceMs < 0) continue;
		const timeMs = config.clipRegions ? (i * 1000) / config.frameRate : sourceMs;
		const camera = zoom?.[i] ?? { scale: 1, x: 0, y: 0 };
		const redactions = activeMasks(masks, timeMs);
		const visible = annotations.filter(
			(a) => a.type !== "blur" && isAnnotationActiveAtTime(a, timeMs),
		);
		let draws = 0;
		for (const a of [...visible, ...redactions].sort(byLayer)) {
			if (a.type === "blur") {
				const crop = a.maskGroup?.scanCrop ?? config.cropRegion;
				const rect = annotationRect(a, crop);
				const strength =
					((a.blurIntensity ?? BLUR_ANNOTATION_STRENGTH) * crop.width) /
					BASE_PREVIEW_WIDTH;
				const solid = isOpaqueHexColor(a.blurColor);
				if (!solid && a.blurColor && a.blurColor !== "transparent")
					throw Error("Unsupported Metal mask tint");
				const hex = a.blurColor?.slice(1) ?? "";
				const color = solid
					? parseInt(
							hex.length <= 4
								? [...hex.slice(0, 3)].map((c) => c + c).join("")
								: hex.slice(0, 6),
							16,
						)
					: 0;
				commands.push(
					i,
					solid ? 4 : a.blurMode === "pixelate" ? 3 : 2,
					color,
					strength,
					rect.x,
					rect.y,
					rect.width,
					rect.height,
					0,
					0,
					0,
					0,
				);
				// Scanned masks stay in source space. Manual masks also cover lower scene layers.
				if (!a.maskGroup?.scanCrop && (solid || a.blurMode !== "pixelate")) {
					const r = annotationRect(a, mask);
					commands.push(
						i,
						solid ? 6 : 5,
						color,
						(strength * mask.width * camera.scale) / config.width,
						(r.x * camera.scale + camera.x) / config.width,
						(r.y * camera.scale + camera.y) / config.height,
						(r.width * camera.scale) / config.width,
						(r.height * camera.scale) / config.height,
						0,
						0,
						0,
						0,
					);
				}
				continue;
			}
			const image = sprites.get(a.id);
			if (image === undefined) continue;
			const pose = annotationPose(a, {
				timeMs,
				telemetry: config.cursorTelemetry,
				cursorTimeMs: sourceMs,
				crop: config.cropRegion,
				clips: config.clipRegions,
			});
			const shortcut = a.type === "shortcut";
			const rect = annotationRect(a, shortcut ? viewport : mask, pose);
			const angle = ((pose?.rotation ?? 0) * Math.PI) / 180;
			const scale =
				(shortcut ? shortcutScale(camera.scale) : camera.scale) * (pose?.scale ?? 1);
			if (scale <= 0) continue;
			const px = rect.width / 2,
				py = rect.height / 2;
			commands.push(
				i,
				redactions.length ? 1 : 0,
				image,
				pose?.opacity ?? 1,
				shortcut ? rect.x + px : (rect.x + px) * camera.scale + camera.x,
				shortcut ? rect.y + py : (rect.y + py) * camera.scale + camera.y,
				px,
				py,
				Math.cos(angle) / scale,
				Math.sin(angle) / scale,
				shortcut ? shortcutBlurPx(pose?.opacity ?? 1, rect.height) : 0,
				0,
			);
			draws++;
		}
		const state = captions?.buildCaptionRenderState(sourceMs);
		if (captions && state && state.layout.scale > 0 && state.layout.opacity > 0) {
			let image = captionImages.get(state.key);
			if (image === undefined) {
				captions.rasterizeCaptionSprite(state);
				if (!captions.captionCanvas) throw Error("Caption texture unavailable");
				image = addImage(captions.captionCanvas);
				captionImages.set(state.key, image);
			}
			commands.push(
				i,
				1,
				image,
				state.layout.opacity,
				state.centerX,
				state.centerY + state.layout.translateY,
				Math.ceil(state.boxWidth + 2 * state.rasterMargin.x) / 2,
				Math.ceil(state.boxHeight + 2 * state.rasterMargin.y) / 2,
				1 / state.layout.scale,
				0,
				0,
				0,
			);
			draws++;
		}
		if (draws > 16 || commands.length > 12 * 1000000)
			throw Error("Metal overlay capacity exceeded");
	}
	return commands.length ? { images, commands: new Float32Array(commands) } : undefined;
}
