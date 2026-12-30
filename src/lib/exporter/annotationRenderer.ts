import { shortcutFrame } from "@/components/video-editor/annotations/geometry";
import { drawShortcut } from "@/components/video-editor/annotations/ShortcutCaps";
import { annotationRect, evaluateScene } from "@/components/video-editor/annotations/scene";
import { shortcutBlurPx } from "@/components/video-editor/annotations/shortcuts";
import {
	type AnnotationRegion,
	BASE_PREVIEW_WIDTH,
	BLUR_ANNOTATION_STRENGTH,
	type CropRegion,
	type CursorTelemetryPoint,
} from "@/components/video-editor/types";
import { getAnnotationTextLayout, renderArrow, renderText } from "./annotationDrawing";

export interface AnnotationRenderAssets {
	imageCache: Map<string, HTMLImageElement>;
}

type AnnotationSceneTransform =
	import("@/components/video-editor/annotations/geometry").SceneTransform;

interface AnnotationCoordinateRect {
	sourceCrop?: CropRegion;
	x: number;
	y: number;
	width: number;
	height: number;
}

function transformAnnotationRect(
	rect: { x: number; y: number; width: number; height: number },
	sceneTransform?: AnnotationSceneTransform,
) {
	if (!sceneTransform) {
		return rect;
	}

	return {
		x: rect.x * sceneTransform.scale + sceneTransform.x,
		y: rect.y * sceneTransform.scale + sceneTransform.y,
		width: rect.width * sceneTransform.scale,
		height: rect.height * sceneTransform.scale,
	};
}

const annotationImagePromiseCache = new Map<string, Promise<HTMLImageElement | null>>();

let blurBufferCanvas: HTMLCanvasElement | null = null;

function getBlurBufferCanvas(): HTMLCanvasElement | null {
	if (typeof document === "undefined") return null;
	if (!blurBufferCanvas) {
		blurBufferCanvas = document.createElement("canvas");
	}
	return blurBufferCanvas;
}

function getAnnotationImageContent(annotation: AnnotationRegion): string | null {
	const source = annotation.imageContent || annotation.content;
	if (!source || !source.startsWith("data:image")) {
		return null;
	}

	return source;
}

function loadAnnotationImage(source: string): Promise<HTMLImageElement | null> {
	const cachedPromise = annotationImagePromiseCache.get(source);
	if (cachedPromise) {
		return cachedPromise;
	}

	const loadPromise = new Promise<HTMLImageElement | null>((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => {
			console.error("[AnnotationRenderer] Failed to load image annotation");
			resolve(null);
		};
		img.src = source;
	});

	annotationImagePromiseCache.set(source, loadPromise);
	return loadPromise;
}

export async function preloadAnnotationAssets(
	annotations: AnnotationRegion[] = [],
): Promise<AnnotationRenderAssets> {
	// Exporters can bake a shortcut into a texture before the first preview paints.
	if (
		typeof document !== "undefined" &&
		document.fonts &&
		annotations.some(
			(a) => a.type === "shortcut" && (a.shortcutStyle ?? "keyboard") === "keyboard",
		)
	) {
		await document.fonts.load('500 16px "Webadderall Sans"');
	}
	const uniqueSources = [
		...new Set(
			annotations
				.filter((annotation) => annotation.type === "image")
				.map((annotation) => getAnnotationImageContent(annotation))
				.filter((source): source is string => !!source),
		),
	];

	if (uniqueSources.length === 0) {
		return { imageCache: new Map() };
	}

	const loadedSources = await Promise.all(
		uniqueSources.map(async (source) => {
			const image = await loadAnnotationImage(source);
			return image ? ([source, image] as const) : null;
		}),
	);

	return {
		imageCache: new Map(
			loadedSources.filter((entry): entry is readonly [string, HTMLImageElement] => !!entry),
		),
	};
}

async function renderImage(
	ctx: CanvasRenderingContext2D,
	annotation: AnnotationRegion,
	x: number,
	y: number,
	width: number,
	height: number,
	assets?: AnnotationRenderAssets,
): Promise<void> {
	const source = getAnnotationImageContent(annotation);
	if (!source) {
		return;
	}

	const img = assets?.imageCache.get(source) ?? (await loadAnnotationImage(source));
	if (!img) {
		return;
	}

	const imgAspect = img.width / img.height;
	const boxAspect = width / height;

	let drawWidth = width;
	let drawHeight = height;
	let drawX = x;
	let drawY = y;

	if (imgAspect > boxAspect) {
		drawHeight = width / imgAspect;
		drawY = y + (height - drawHeight) / 2;
	} else {
		drawWidth = height * imgAspect;
		drawX = x + (width - drawWidth) / 2;
	}

	ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);
}

export async function renderAnnotations(
	ctx: CanvasRenderingContext2D,
	annotations: AnnotationRegion[],
	canvasWidth: number,
	canvasHeight: number,
	currentTimeMs: number,
	scaleFactor: number = 1.0,
	assets?: AnnotationRenderAssets,
	sceneTransform?: AnnotationSceneTransform,
	coordinateRect?: AnnotationCoordinateRect,
	telemetry?: CursorTelemetryPoint[],
	cursorTimeMs = currentTimeMs,
	clips?: import("@/components/video-editor/types").ClipRegion[],
): Promise<void> {
	const bounds = coordinateRect ?? {
		x: 0,
		y: 0,
		width: canvasWidth,
		height: canvasHeight,
	};

	const layers = evaluateScene(annotations, {
		timeMs: currentTimeMs,
		telemetry,
		cursorTimeMs,
		crop: bounds.sourceCrop,
		clips,
	});
	for (const { annotation, pose } of layers) {
		if (pose?.opacity === 0) continue;
		// These masks were already applied to the source. Drawing them again can
		// paint outside the recording when a later crop cuts through a mask.
		if (annotation.maskGroup?.scanCrop) continue;
		const rect =
			annotation.type === "shortcut"
				? shortcutFrame(
						annotationRect(
							annotation,
							{ x: 0, y: 0, width: canvasWidth, height: canvasHeight },
							pose,
						),
						sceneTransform?.scale ?? 1,
					)
				: transformAnnotationRect(annotationRect(annotation, bounds, pose), sceneTransform);
		const { x, y, width, height } = rect;
		const effectiveScaleFactor = scaleFactor * (sceneTransform?.scale ?? 1);

		const tilt = annotation.type === "shortcut" ? undefined : sceneTransform?.tilt;
		if (tilt || pose) ctx.save();
		if (tilt) ctx.transform(...tilt);
		if (pose) {
			ctx.globalAlpha *= pose.opacity;
			ctx.translate(x + width / 2, y + height / 2);
			ctx.rotate((pose.rotation * Math.PI) / 180);
			ctx.scale(pose.scale, pose.scale);
			ctx.translate(-x - width / 2, -y - height / 2);
		}
		try {
			switch (annotation.type) {
				case "shortcut":
					if (pose && pose.opacity < 1) {
						// Composite once so translucent key faces and shadows fade together.
						const image = await renderAnnotationToCanvas(annotation, width, height);
						if (image) {
							ctx.filter =
								"blur(" + shortcutBlurPx(pose.opacity, height) * pose.scale + "px)";
							ctx.drawImage(image, x, y, width, height);
						}
					} else await drawShortcut(ctx, annotation, x, y, width, height);
					break;
				case "text":
					renderText(ctx, annotation, x, y, width, height, effectiveScaleFactor);
					break;

				case "image":
					await renderImage(ctx, annotation, x, y, width, height, assets);
					break;

				case "figure":
					if (annotation.figureData) {
						renderArrow(
							ctx,
							annotation.figureData.arrowDirection,
							annotation.figureData.color,
							annotation.figureData.strokeWidth,
							x,
							y,
							width,
							height,
							effectiveScaleFactor,
						);
					}
					break;

				case "blur": {
					// Pixelation is applied once to the source frame; a second pass here
					// would blur the blocks. Only a tint still belongs in composed space.
					if (annotation.blurMode === "pixelate") {
						if (annotation.blurColor && annotation.blurColor !== "transparent") {
							ctx.save();
							ctx.beginPath();
							ctx.rect(x, y, width, height);
							ctx.clip();
							ctx.fillStyle = annotation.blurColor;
							ctx.fillRect(x, y, width, height);
							ctx.restore();
						}
						break;
					}
					// Match source-space and preview radii against the recorded content,
					// rather than including wallpaper padding in the export scale.
					const blurScale = coordinateRect
						? (coordinateRect.width / BASE_PREVIEW_WIDTH) * (sceneTransform?.scale ?? 1)
						: effectiveScaleFactor;
					// The preview transforms its backdrop filter with the camera. The export
					// filters in stage pixels, so include Pixi's uniform scale once. The first
					// matrix column is the transformed unit X axis, including any skew angle.
					const cameraScale = tilt ? Math.hypot(tilt[0], tilt[1]) : 1;
					const blurStrength =
						(annotation.blurIntensity ?? BLUR_ANNOTATION_STRENGTH) *
						blurScale *
						cameraScale;
					const padding = Math.ceil(blurStrength * 2);

					ctx.save();

					ctx.beginPath();
					ctx.rect(x, y, width, height);
					ctx.clip();

					// Cover the padded region with whole source pixels. During zooms its
					// intersection with an edge can be less than one pixel; assigning that
					// fractional size to a canvas would truncate it to zero.
					// Clip in camera space but sample the already tilted framebuffer
					// in stage space, so the blur never applies the tilt twice.
					let left = x,
						top = y,
						maxX = x + width,
						maxY = y + height;
					if (tilt) {
						const [a, b, c, d, e, f] = tilt;
						const ox = a * x + c * y + e;
						const oy = b * x + d * y + f;
						left = ox + Math.min(0, a * width) + Math.min(0, c * height);
						top = oy + Math.min(0, b * width) + Math.min(0, d * height);
						maxX = ox + Math.max(0, a * width) + Math.max(0, c * height);
						maxY = oy + Math.max(0, b * width) + Math.max(0, d * height);
					}
					const sx = Math.max(0, Math.floor(left - padding));
					const sy = Math.max(0, Math.floor(top - padding));
					const right = Math.min(Math.floor(canvasWidth), Math.ceil(maxX + padding));
					const bottom = Math.min(Math.floor(canvasHeight), Math.ceil(maxY + padding));
					const sw = right - sx;
					const sh = bottom - sy;

					if (Number.isFinite(sw) && Number.isFinite(sh) && sw > 0 && sh > 0) {
						const buffer = getBlurBufferCanvas();
						if (buffer) {
							buffer.width = sw;
							buffer.height = sh;
							const bCtx = buffer.getContext("2d");
							if (bCtx) {
								bCtx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);

								ctx.filter = `blur(${blurStrength}px)`;
								if (tilt) {
									ctx.save();
									ctx.resetTransform();
									ctx.drawImage(buffer, sx, sy);
									ctx.restore();
								} else ctx.drawImage(buffer, sx, sy);

								if (
									annotation.blurColor &&
									annotation.blurColor !== "transparent"
								) {
									ctx.filter = "none";
									ctx.fillStyle = annotation.blurColor;
									ctx.fillRect(x, y, width, height);
								}
							}
						}
					}

					ctx.restore();
					break;
				}
			}
		} finally {
			if (pose || tilt) ctx.restore();
		}
	}
}

export async function renderAnnotationToCanvas(
	annotation: AnnotationRegion,
	width: number,
	height: number,
	scaleFactor: number = 1.0,
	assets?: AnnotationRenderAssets,
): Promise<HTMLCanvasElement | null> {
	const canvasWidth = Math.max(1, Math.ceil(width));
	const canvasHeight = Math.max(1, Math.ceil(height));
	const canvas = document.createElement("canvas");
	canvas.width = canvasWidth;
	canvas.height = canvasHeight;

	const ctx = canvas.getContext("2d");
	if (!ctx) {
		return null;
	}

	if (annotation.type === "text") {
		canvas.height = Math.ceil(
			getAnnotationTextLayout(ctx, annotation, canvasWidth, canvasHeight, scaleFactor).height,
		);
	}
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = "high";

	switch (annotation.type) {
		case "shortcut":
			await drawShortcut(ctx, annotation, 0, 0, canvasWidth, canvasHeight);
			break;
		case "text":
			renderText(ctx, annotation, 0, 0, canvasWidth, canvasHeight, scaleFactor);
			break;

		case "image":
			await renderImage(ctx, annotation, 0, 0, canvasWidth, canvasHeight, assets);
			break;

		case "figure":
			if (!annotation.figureData) {
				return null;
			}

			renderArrow(
				ctx,
				annotation.figureData.arrowDirection,
				annotation.figureData.color,
				annotation.figureData.strokeWidth,
				0,
				0,
				canvasWidth,
				canvasHeight,
				scaleFactor,
			);
			break;
		case "blur":
			// Blur annotations must sample already-rendered scene pixels,
			// so they cannot be rasterized as standalone sprites.
			return null;
	}

	return canvas;
}
