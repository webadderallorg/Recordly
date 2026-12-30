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
import {
	getActiveSpotlights,
	getSpotlightDimAlpha,
	getSpotlightHoleStrengths,
	paintSpotlightMask,
	SPOTLIGHT_CORNER_RADIUS,
} from "@/lib/spotlight/spotlightMask";
import { scalePreviewBorderRadius } from "@/components/video-editor/videoPlayback/layoutUtils";
import { getAnnotationTextLayout, renderArrow, renderText } from "./annotationDrawing";

export interface AnnotationRenderAssets {
	imageCache: Map<string, HTMLImageElement>;
}

interface AnnotationSceneTransform {
	scale: number;
	x: number;
	y: number;
}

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

let spotlightBufferCanvas: HTMLCanvasElement | null = null;

function getSpotlightBufferCanvas(): HTMLCanvasElement | null {
	if (typeof document === "undefined") return null;
	if (!spotlightBufferCanvas) {
		spotlightBufferCanvas = document.createElement("canvas");
	}
	return spotlightBufferCanvas;
}

function renderSpotlightMask(
	ctx: CanvasRenderingContext2D,
	annotations: AnnotationRegion[],
	currentTimeMs: number,
	annotationRect: AnnotationCoordinateRect,
	scaleFactor: number,
	sceneTransform: AnnotationSceneTransform | undefined,
	videoCornerRadius: number,
): void {
	const spotlights = getActiveSpotlights(annotations, currentTimeMs);
	if (spotlights.length === 0) return;

	const alpha = getSpotlightDimAlpha(spotlights, currentTimeMs);
	const buffer = getSpotlightBufferCanvas();
	const bufferCtx = buffer?.getContext("2d");
	if (!buffer || !bufferCtx || alpha <= 0) return;

	if (buffer.width !== ctx.canvas.width || buffer.height !== ctx.canvas.height) {
		buffer.width = ctx.canvas.width;
		buffer.height = ctx.canvas.height;
	}
	bufferCtx.clearRect(0, 0, buffer.width, buffer.height);

	const sceneScale = sceneTransform?.scale ?? 1;
	const strengths = getSpotlightHoleStrengths(spotlights, currentTimeMs);
	const painted = paintSpotlightMask(bufferCtx, {
		area: transformAnnotationRect(annotationRect, sceneTransform),
		areaRadius: videoCornerRadius * sceneScale,
		holes: spotlights.map((spotlight, index) => ({
			...transformAnnotationRect(
				{
					x: annotationRect.x + (spotlight.position.x / 100) * annotationRect.width,
					y: annotationRect.y + (spotlight.position.y / 100) * annotationRect.height,
					width: (spotlight.size.width / 100) * annotationRect.width,
					height: (spotlight.size.height / 100) * annotationRect.height,
				},
				sceneTransform,
			),
			strength: strengths[index],
		})),
		holeRadius: SPOTLIGHT_CORNER_RADIUS * scaleFactor * sceneScale,
		alpha,
	});

	if (painted) {
		ctx.drawImage(buffer, 0, 0);
	}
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
	borderRadius = 0,
): Promise<void> {
	const bounds = coordinateRect ?? {
		x: 0,
		y: 0,
		width: canvasWidth,
		height: canvasHeight,
	};

	if (annotations.some((a) => a.type === "spotlight" && !a.disabled)) {
		renderSpotlightMask(
			ctx,
			annotations,
			currentTimeMs,
			bounds,
			scaleFactor,
			sceneTransform,
			scalePreviewBorderRadius(bounds.width, bounds.height, borderRadius, {
				width: canvasWidth,
				height: canvasHeight,
			}),
		);
	}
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

		if (pose) {
			ctx.save();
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
					const blurStrength =
						(annotation.blurIntensity ?? BLUR_ANNOTATION_STRENGTH) * blurScale;
					const padding = Math.ceil(blurStrength * 2);

					ctx.save();

					ctx.beginPath();
					ctx.rect(x, y, width, height);
					ctx.clip();

					// Cover the padded region with whole source pixels. During zooms its
					// intersection with an edge can be less than one pixel; assigning that
					// fractional size to a canvas would truncate it to zero.
					const sx = Math.max(0, Math.floor(x - padding));
					const sy = Math.max(0, Math.floor(y - padding));
					const right = Math.min(Math.floor(canvasWidth), Math.ceil(x + width + padding));
					const bottom = Math.min(
						Math.floor(canvasHeight),
						Math.ceil(y + height + padding),
					);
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
								ctx.drawImage(buffer, sx, sy);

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
			if (pose) ctx.restore();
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
		case "spotlight":
			return null;
		case "blur":
			// Blur annotations must sample already-rendered scene pixels,
			// so they cannot be rasterized as standalone sprites.
			return null;
	}

	return canvas;
}
