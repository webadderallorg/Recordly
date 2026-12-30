import { BlurFilter, Sprite, Texture } from "pixi.js";
import { shortcutScale } from "@/components/video-editor/annotations/geometry";
import {
	activeMask,
	annotationPose,
	annotationRect,
	byLayer,
	isAnnotationActiveAtTime,
} from "@/components/video-editor/annotations/scene";
import { shortcutBlurPx } from "@/components/video-editor/annotations/shortcuts";
import { BASE_PREVIEW_WIDTH } from "@/components/video-editor/types";
import {
	type AnnotationRenderAssets,
	renderAnnotations,
	renderAnnotationToCanvas,
} from "./annotationRenderer";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { AnnotationSpriteEntry, ExportCompositeCanvasState } from "./modernFrameTypes";
import { configureHighQuality2DContext } from "./modernFrameUtils";
import { SourceRedactionCanvas } from "./sourceRedaction";

function clearShortcutBlur(entry: AnnotationSpriteEntry) {
	if (!entry.revealBlur) return;
	entry.sprite.filters = null;
	entry.revealBlur.destroy();
	entry.revealBlur = undefined;
}

/** Owns annotations resources for one export renderer. */
export class FrameAnnotations {
	constructor(
		private readonly context: Pick<
			FrameRenderContext,
			"config" | "scene" | "motion" | "geometry" | "captions"
		>,
	) {}

	readonly sourceRedaction = new SourceRedactionCanvas();

	redactSourceFrame(frame: VideoFrame, timeMs: number): HTMLCanvasElement | null {
		return this.sourceRedaction.render(frame, {
			width: frame.displayWidth || this.context.config.videoWidth,
			height: frame.displayHeight || this.context.config.videoHeight,
			annotations: this.context.config.annotationRegions ?? [],
			timeMs,
			cropRegion: this.context.config.cropRegion,
		});
	}

	annotationAssets: AnnotationRenderAssets | null = null;

	annotationScaleFactor = 1;

	annotationSprites: AnnotationSpriteEntry[] = [];

	exportCompositeCanvas: ExportCompositeCanvasState | null = null;

	outputCanvasOverride: HTMLCanvasElement | null = null;

	calculateAnnotationScaleFactor(): number {
		const recordingWidth =
			this.context.geometry.layoutCache?.maskRect.width ?? this.context.config.width;
		return recordingWidth / BASE_PREVIEW_WIDTH;
	}

	hasActiveBlurAnnotations(timeMs: number): boolean {
		return (this.context.config.annotationRegions ?? []).some((annotation) =>
			activeMask(annotation, timeMs),
		);
	}

	ensureExportCompositeCanvas(): ExportCompositeCanvasState | null {
		const targetWidth = Math.max(1, Math.ceil(this.context.config.width));
		const targetHeight = Math.max(1, Math.ceil(this.context.config.height));

		if (
			this.exportCompositeCanvas &&
			this.exportCompositeCanvas.canvas.width === targetWidth &&
			this.exportCompositeCanvas.canvas.height === targetHeight
		) {
			return this.exportCompositeCanvas;
		}

		const canvas = document.createElement("canvas");
		canvas.width = targetWidth;
		canvas.height = targetHeight;

		const context = configureHighQuality2DContext(canvas.getContext("2d"));
		if (!context) {
			return null;
		}

		this.exportCompositeCanvas = {
			canvas,
			context,
		};

		return this.exportCompositeCanvas;
	}

	async composeBlurAnnotationFrame(
		timeMs: number,
		cursorTimeMs = timeMs,
		captionsFirst = false,
	): Promise<void> {
		if (!this.context.scene.app) {
			this.outputCanvasOverride = null;
			return;
		}

		const compositeState = this.ensureExportCompositeCanvas();
		if (!compositeState) {
			this.outputCanvasOverride = null;
			return;
		}

		const { canvas, context } = compositeState;
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.drawImage(this.context.scene.app.canvas as HTMLCanvasElement, 0, 0);

		const regions = this.context.config.annotationRegions ?? [];
		if (captionsFirst) this.context.captions.drawCaptionOverlay(context);
		await renderAnnotations(
			context,
			regions,
			this.context.config.width,
			this.context.config.height,
			timeMs,
			this.annotationScaleFactor,
			this.annotationAssets ?? undefined,
			{
				scale: this.context.motion.animationState.appliedScale,
				x: this.context.motion.animationState.x,
				y: this.context.motion.animationState.y,
			},
			this.context.geometry.layoutCache?.maskRect,
			this.context.config.cursorTelemetry,
			cursorTimeMs,
			this.context.config.clipRegions,
		);

		if (!captionsFirst) this.context.captions.drawCaptionOverlay(context);
		this.outputCanvasOverride = canvas;
	}

	async setupAnnotationLayer(): Promise<void> {
		if (!this.context.scene.annotationContainer) {
			return;
		}

		for (const entry of this.annotationSprites) {
			clearShortcutBlur(entry);
			entry.sprite.destroy({ texture: false, textureSource: false });
			entry.texture.destroy(true);
		}
		this.annotationSprites = [];
		this.context.scene.annotationContainer.removeChildren();
		// Drawings change per frame. Keep all annotation layers together above captions
		// for the entire project, including frames between drawing sessions.
		if (this.context.config.annotationRegions?.some((a) => a.type === "drawing")) return;

		const annotations = [...(this.context.config.annotationRegions ?? [])].sort(byLayer);
		for (const annotation of annotations) {
			const bounds = (annotation.type === "shortcut"
				? undefined
				: this.context.geometry.layoutCache?.maskRect) ?? {
				x: 0,
				y: 0,
				width: this.context.config.width,
				height: this.context.config.height,
			};
			const { x, y, width, height } = annotationRect(annotation, bounds);
			if (width <= 0 || height <= 0) {
				continue;
			}

			const canvas = await renderAnnotationToCanvas(
				annotation,
				width,
				height,
				this.annotationScaleFactor,
				this.annotationAssets ?? undefined,
			);
			if (!canvas) {
				continue;
			}

			const texture = Texture.from(canvas);
			const sprite = new Sprite(texture);
			sprite.position.set(x, y);
			sprite.visible = false;
			this.context.scene.annotationContainer.addChild(sprite);
			this.annotationSprites.push({ annotation, sprite, texture });
		}
	}

	updateAnnotationLayer(currentTimeMs: number, cursorTimeMs = currentTimeMs): void {
		const mask = this.context.geometry.layoutCache?.maskRect;
		const frame = {
			timeMs: currentTimeMs,
			telemetry: this.context.config.cursorTelemetry,
			cursorTimeMs,
			crop: mask?.sourceCrop,
			clips: this.context.config.clipRegions,
		};
		for (const entry of this.annotationSprites) {
			const { sprite, annotation } = entry;
			sprite.visible = isAnnotationActiveAtTime(annotation, currentTimeMs);
			if (!sprite.visible || !mask) {
				clearShortcutBlur(entry);
				continue;
			}
			const pose = annotationPose(annotation, frame);
			if (annotation.type === "shortcut") {
				// The parent Pixi container already applies the camera transform.
				const { width, height } = this.context.config;
				const rect = annotationRect(annotation, { x: 0, y: 0, width, height }, pose);
				const camera = this.context.motion.animationState;
				const zoom = camera.appliedScale || 1;
				const px = rect.width / 2,
					py = rect.height / 2;
				sprite.pivot.set(px, py);
				sprite.position.set(
					(rect.x + px - camera.x) / zoom,
					(rect.y + py - camera.y) / zoom,
				);
				sprite.scale.set((shortcutScale(zoom) * (pose?.scale ?? 1)) / zoom);
				sprite.alpha = pose?.opacity ?? 1;
				const blur = shortcutBlurPx(sprite.alpha, rect.height) * sprite.scale.x * zoom;
				if (blur > 0) {
					if (!entry.revealBlur) {
						entry.revealBlur = new BlurFilter({ quality: 3 });
						sprite.filters = [entry.revealBlur];
					}
					entry.revealBlur.strength = blur;
				} else clearShortcutBlur(entry);
				sprite.angle = pose?.rotation ?? 0;
				continue;
			}
			if (!pose) continue;
			sprite.alpha = pose.opacity;
			sprite.angle = pose.rotation;
			sprite.scale.set(pose.scale);
			// Match CSS and Canvas transform-origin, even if the text texture extends beyond the box.
			const rect = annotationRect(annotation, mask, pose);
			const px = rect.width / 2,
				py = rect.height / 2;
			sprite.pivot.set(px, py);
			sprite.position.set(rect.x + px, rect.y + py);
		}
	}

	async renderOutput(timeMs: number, cursorTimeMs = timeMs): Promise<void> {
		const regions = this.context.config.annotationRegions ?? [];
		const hasDrawings = regions.some((a) => a.type === "drawing");
		if (
			hasDrawings
				? regions.some((a) => isAnnotationActiveAtTime(a, timeMs))
				: this.hasActiveBlurAnnotations(timeMs)
		) {
			const annotationContainerVisible =
				this.context.scene.annotationContainer?.visible ?? true;
			const captionContainerVisible = this.context.scene.captionContainer?.visible ?? true;

			if (this.context.scene.annotationContainer) {
				this.context.scene.annotationContainer.visible = false;
			}
			if (this.context.scene.captionContainer) {
				this.context.scene.captionContainer.visible = false;
			}

			this.context.scene.app!.render();

			if (this.context.scene.annotationContainer) {
				this.context.scene.annotationContainer.visible = annotationContainerVisible;
			}
			if (this.context.scene.captionContainer) {
				this.context.scene.captionContainer.visible = captionContainerVisible;
			}

			await this.composeBlurAnnotationFrame(timeMs, cursorTimeMs, hasDrawings);
			return;
		}

		this.outputCanvasOverride = null;
		this.context.scene.app!.render();
	}
}
