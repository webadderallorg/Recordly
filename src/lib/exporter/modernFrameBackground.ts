import { BlurFilter, Sprite, Texture } from "pixi.js";
import { getSceneEffectMetrics } from "@/components/video-editor/videoPlayback/sceneEffects";
import { getAssetPath } from "@/lib/assetPath";
import { getEffectiveVideoStreamDurationSeconds } from "@/lib/mediaTiming";
import { isVideoWallpaperSource } from "@/lib/wallpapers";
import { ForwardFrameSource } from "./forwardFrameSource";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { MutableVideoTextureSource } from "./modernFrameTypes";
import { applyCoverLayoutToSprite, configureHighQuality2DContext } from "./modernFrameUtils";
import { reportRendererMediaFailure, resolveExportWallpaper } from "./rendererMedia";
import { renderStaticBackground, resolveWallpaperForExport } from "./staticBackgroundCanvas";

/** Owns background resources for one export renderer. */
export class FrameBackground {
	constructor(
		private readonly context: Pick<
			FrameRenderContext,
			"backgroundPlayback" | "scene" | "config" | "textures" | "mediaSignal"
		>,
	) {}

	backgroundSprite: Sprite | null = null;

	backgroundTextureSource: MutableVideoTextureSource | null = null;

	backgroundBlurFilter: BlurFilter | null = null;

	resetBackgroundLayer(): void {
		this.context.backgroundPlayback.backgroundForwardFrameSource?.cancel();
		void this.context.backgroundPlayback.backgroundForwardFrameSource?.destroy();
		this.context.backgroundPlayback.backgroundForwardFrameSource = null;
		this.context.backgroundPlayback.backgroundForwardFrameSourceUrl = null;
		this.context.backgroundPlayback.backgroundForwardFrameDurationSec = null;
		this.context.backgroundPlayback.closeBackgroundDecodedFrame();
		this.context.backgroundPlayback.cleanupBackgroundSource?.();
		this.context.backgroundPlayback.cleanupBackgroundSource = null;
		this.context.backgroundPlayback.lastSyncedBackgroundLoopTimeSec = null;

		if (this.context.backgroundPlayback.backgroundVideoElement) {
			this.context.backgroundPlayback.backgroundVideoElement.pause();
			this.context.backgroundPlayback.backgroundVideoElement.src = "";
			this.context.backgroundPlayback.backgroundVideoElement.load();
			this.context.backgroundPlayback.backgroundVideoElement = null;
		}

		const backgroundTexture = this.backgroundSprite?.texture ?? null;
		this.backgroundSprite?.destroy({ texture: false, textureSource: false });
		backgroundTexture?.destroy(true);

		this.backgroundSprite = null;
		this.backgroundTextureSource = null;
		this.backgroundBlurFilter = null;
		this.context.scene.backgroundContainer?.removeChildren();
	}

	async setupBackground(): Promise<void> {
		this.resetBackgroundLayer();

		const asset = isVideoWallpaperSource(this.context.config.wallpaper)
			? "video-wallpaper"
			: "wallpaper-image";
		try {
			const wallpaper = await resolveExportWallpaper(
				() => resolveWallpaperForExport(this.context.config.wallpaper),
				this.context.mediaSignal,
			);
			if (isVideoWallpaperSource(wallpaper)) {
				let videoSrc = wallpaper;
				if (wallpaper.startsWith("/") && !wallpaper.startsWith("//")) {
					videoSrc = await resolveExportWallpaper(
						() => getAssetPath(wallpaper.replace(/^\//, "")),
						this.context.mediaSignal,
					);
				}

				if (
					this.context.config.sampleSourceTimeMs &&
					(await this.context.backgroundPlayback.loadBackgroundMediaElementSource(
						videoSrc,
						wallpaper,
					))
				)
					return;

				try {
					const frameSource = new ForwardFrameSource(this.context.mediaSignal);
					const metadata = await frameSource.initialize(videoSrc);
					this.context.backgroundPlayback.backgroundForwardFrameSource = frameSource;
					this.context.backgroundPlayback.backgroundForwardFrameSourceUrl = videoSrc;
					this.context.backgroundPlayback.backgroundForwardFrameDurationSec =
						getEffectiveVideoStreamDurationSeconds({
							duration: metadata?.duration,
							streamDuration: metadata?.streamDuration,
						});
					this.context.backgroundPlayback.backgroundVideoElement = null;
					this.context.backgroundPlayback.backgroundSeekPromise = null;
					this.context.backgroundPlayback.lastSyncedBackgroundLoopTimeSec = null;
					return;
				} catch (error) {
					this.context.mediaSignal?.throwIfAborted();
					reportRendererMediaFailure(
						"video-wallpaper",
						"load",
						error,
						this.context.config.onDiagnostic,
					);
					console.warn(
						"[FrameRenderer] Decoder-backed video wallpaper unavailable during export; falling back to media element sync:",
						error,
					);
				}

				if (
					!(await this.context.backgroundPlayback.loadBackgroundMediaElementSource(
						videoSrc,
						wallpaper,
					))
				) {
					throw new Error(`Failed to load video wallpaper: ${wallpaper}`);
				}
				return;
			}

			const backgroundSource = await renderStaticBackground(
				wallpaper,
				this.context.config,
				this.context.mediaSignal,
			);
			const backgroundTexture = Texture.from(backgroundSource);
			this.backgroundSprite = new Sprite(backgroundTexture);
			this.context.scene.backgroundContainer?.addChild(this.backgroundSprite);
			applyCoverLayoutToSprite(
				this.backgroundSprite,
				backgroundSource.width,
				backgroundSource.height,
				this.context.config.width,
				this.context.config.height,
				this.context.config.width / 2,
				this.context.config.height / 2,
			);
		} catch (error) {
			this.context.mediaSignal?.throwIfAborted();
			reportRendererMediaFailure(asset, "load", error, this.context.config.onDiagnostic);
			console.error("[FrameRenderer] Error setting up background, using fallback:", error);
			const fallback = document.createElement("canvas");
			fallback.width = this.context.config.width;
			fallback.height = this.context.config.height;
			const ctx = configureHighQuality2DContext(fallback.getContext("2d"));
			if (!ctx) {
				throw new Error("Failed to create fallback background context");
			}
			ctx.fillStyle = "#000000";
			ctx.fillRect(0, 0, fallback.width, fallback.height);
			this.backgroundSprite = new Sprite(Texture.from(fallback));
			this.context.scene.backgroundContainer?.addChild(this.backgroundSprite);
			applyCoverLayoutToSprite(
				this.backgroundSprite,
				fallback.width,
				fallback.height,
				this.context.config.width,
				this.context.config.height,
				this.context.config.width / 2,
				this.context.config.height / 2,
			);
		}
	}

	async ensureBackgroundSprite(
		source: CanvasImageSource | VideoFrame,
		sourceWidth: number,
		sourceHeight: number,
	): Promise<void> {
		if (!this.context.scene.backgroundContainer) {
			return;
		}

		const resolvedSource =
			typeof VideoFrame !== "undefined" && source instanceof VideoFrame
				? await this.context.textures.resolveDetachedVideoFrameSource(
						source,
						"background",
						sourceWidth,
						sourceHeight,
					)
				: typeof HTMLVideoElement !== "undefined" &&
						source instanceof HTMLVideoElement &&
						sourceWidth > 0 &&
						sourceHeight > 0
					? (() => {
							const staging = this.context.textures.ensureVideoFrameStagingCanvas(
								"background",
								sourceWidth,
								sourceHeight,
							);
							if (!staging) {
								return source;
							}
							staging.context.clearRect(
								0,
								0,
								staging.canvas.width,
								staging.canvas.height,
							);
							staging.context.drawImage(
								source,
								0,
								0,
								staging.canvas.width,
								staging.canvas.height,
							);
							return staging.canvas;
						})()
					: source;

		if (!this.backgroundSprite) {
			const texture = this.context.textures.createTextureFromSource(resolvedSource);
			this.backgroundSprite = new Sprite(texture);
			this.backgroundTextureSource = texture.source as unknown as MutableVideoTextureSource;
			this.context.scene.backgroundContainer.addChild(this.backgroundSprite);

			if (this.context.config.backgroundBlur > 0) {
				const sceneEffects = getSceneEffectMetrics({
					viewportWidth: this.context.config.width,
					backgroundBlur: this.context.config.backgroundBlur,
					shadowIntensity: 0,
				});
				this.backgroundBlurFilter = new BlurFilter();
				this.backgroundBlurFilter.blur = sceneEffects.backgroundBlurPx;
				this.backgroundBlurFilter.quality = 4;
				this.backgroundBlurFilter.resolution =
					this.context.scene.app?.renderer.resolution ?? 1;
				this.backgroundBlurFilter.repeatEdgePixels = true;
				this.backgroundSprite.filters = [this.backgroundBlurFilter];
			}
		} else if (this.backgroundTextureSource) {
			this.backgroundTextureSource.resource = resolvedSource;
			this.backgroundTextureSource.update();
		}

		applyCoverLayoutToSprite(
			this.backgroundSprite,
			sourceWidth,
			sourceHeight,
			this.context.config.width,
			this.context.config.height,
			this.context.config.width / 2,
			this.context.config.height / 2,
		);
	}
}
