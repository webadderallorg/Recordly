import { Container, Sprite, Texture } from "pixi.js";
import { getSceneEffectMetrics } from "@/components/video-editor/videoPlayback/sceneEffects";
import { drawSquircleOnCanvas } from "@/lib/geometry/squircle";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { MutableVideoTextureSource, ShadowLayer } from "./modernFrameTypes";
import { configureHighQuality2DContext } from "./modernFrameUtils";
import { getShadowFilterPadding, getVideoShadowStrength } from "./shadowProfile";

interface VideoShadowLayout {
	maskX: number;
	maskY: number;
	maskWidth: number;
	maskHeight: number;
	maskRadius: number;
}

/** Owns shadows resources for one export renderer. */
export class FrameShadows {
	constructor(private readonly context: Pick<FrameRenderContext, "config">) {}

	videoShadowLayers: ShadowLayer[] = [];

	private videoShadowLayout: VideoShadowLayout | null = null;
	private videoShadowActive = false;
	private pendingShadowRasterization = false;

	createShadowLayers(
		parent: Container,
		configs: ReadonlyArray<{
			offsetScale: number;
			alphaScale: number;
			blurScale: number;
		}>,
	): ShadowLayer[] {
		if (configs.length === 0) {
			return [];
		}

		// Composite all static shadow profiles into one layer so the GPU only blends a single sprite per frame.
		const container = new Container();
		container.visible = false;
		parent.addChild(container);

		return [
			{
				container,
				sprite: null,
				canvas: null,
				context: null,
				textureSource: null,
				...configs[0],
				profiles: configs,
			},
		];
	}

	ensureShadowLayerCanvas(layer: ShadowLayer, width: number, height: number): void {
		const targetWidth = Math.max(1, Math.ceil(width));
		const targetHeight = Math.max(1, Math.ceil(height));

		if (
			layer.canvas &&
			layer.canvas.width === targetWidth &&
			layer.canvas.height === targetHeight &&
			layer.context &&
			layer.sprite
		) {
			return;
		}

		layer.canvas = document.createElement("canvas");
		layer.canvas.width = targetWidth;
		layer.canvas.height = targetHeight;
		layer.context = configureHighQuality2DContext(layer.canvas.getContext("2d"));

		if (!layer.context) {
			throw new Error("Failed to create shadow export canvas");
		}

		const nextTexture = Texture.from(layer.canvas);
		if (layer.sprite) {
			const previousTexture = layer.sprite.texture;
			layer.sprite.texture = nextTexture;
			layer.textureSource = nextTexture.source as unknown as MutableVideoTextureSource;
			previousTexture.destroy(true);
		} else {
			layer.sprite = new Sprite(nextTexture);
			layer.container.addChild(layer.sprite);
			layer.textureSource = nextTexture.source as unknown as MutableVideoTextureSource;
		}
	}

	private resolveEffectScale(shadowStrength: number): number {
		return getSceneEffectMetrics({
			viewportWidth: this.context.config.width,
			backgroundBlur: 0,
			shadowIntensity: shadowStrength,
		}).viewportScale;
	}

	private rasterizeShadowPasses(
		layer: ShadowLayer,
		options: {
			x: number;
			y: number;
			width: number;
			height: number;
			radius: number;
			cornerExponent?: number;
		},
		passes: ReadonlyArray<{
			offsetY: number;
			alpha: number;
			blur: number;
		}>,
		allowDownsample: boolean,
	): void {
		const activePasses = passes
			.map((pass) => ({
				offsetY: pass.offsetY,
				alpha: Math.min(1, pass.alpha),
				blur: Math.max(0, pass.blur),
				padding: getShadowFilterPadding(pass.blur, pass.offsetY),
			}))
			.filter((pass) => pass.alpha > 0);

		if (activePasses.length === 0 || options.width <= 0 || options.height <= 0) {
			layer.container.visible = false;
			return;
		}

		const maxPadding = Math.max(...activePasses.map((pass) => pass.padding));
		const minPositiveBlur = Math.min(
			...activePasses.filter((pass) => pass.blur > 0).map((pass) => pass.blur),
			Number.POSITIVE_INFINITY,
		);
		// Downsample soft shadows so large canvases fit in cache/VRAM without softening crisp edges.
		const rasterScale =
			allowDownsample && Number.isFinite(minPositiveBlur) && minPositiveBlur >= 4 ? 0.5 : 1;
		const alignedPadding = Math.ceil(maxPadding * rasterScale) / rasterScale;
		const canvasWidth = (options.width + alignedPadding * 2) * rasterScale;
		const canvasHeight = (options.height + alignedPadding * 2) * rasterScale;

		this.ensureShadowLayerCanvas(layer, canvasWidth, canvasHeight);

		if (!layer.context || !layer.canvas || !layer.sprite) {
			layer.container.visible = false;
			return;
		}

		layer.context.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
		layer.context.save();
		layer.context.scale(rasterScale, rasterScale);

		for (const pass of activePasses) {
			const scaledBlur = pass.blur * rasterScale;
			layer.context.filter = scaledBlur > 0 ? `blur(${scaledBlur}px)` : "none";
			layer.context.fillStyle = `rgba(0, 0, 0, ${pass.alpha})`;
			drawSquircleOnCanvas(layer.context, {
				x: alignedPadding,
				y: alignedPadding + pass.offsetY,
				width: options.width,
				height: options.height,
				radius: options.radius,
				exponent: options.cornerExponent,
			});
			layer.context.fill();
		}

		layer.context.restore();

		layer.sprite.scale.set(1 / rasterScale);
		layer.sprite.position.set(options.x - alignedPadding, options.y - alignedPadding);
		layer.textureSource?.update();
		layer.container.alpha = 1;
		layer.container.visible = true;
	}

	private rasterizeCompositeShadowLayer(
		layer: ShadowLayer,
		layout: VideoShadowLayout,
		effectScale: number,
		shadowStrength: number,
	): void {
		const profiles = layer.profiles ?? [
			{
				offsetScale: layer.offsetScale,
				alphaScale: layer.alphaScale,
				blurScale: layer.blurScale,
			},
		];
		const passes = profiles.map((profile) => ({
			offsetY: profile.offsetScale * effectScale * shadowStrength,
			alpha: profile.alphaScale * shadowStrength,
			blur: Math.max(0, profile.blurScale * effectScale * shadowStrength),
		}));

		this.rasterizeShadowPasses(
			layer,
			{
				x: layout.maskX,
				y: layout.maskY,
				width: layout.maskWidth,
				height: layout.maskHeight,
				radius: layout.maskRadius,
			},
			passes,
			true,
		);
	}

	private isVideoShadowOccluded(
		layout: VideoShadowLayout,
		transform: { appliedScale: number; x: number; y: number },
	): boolean {
		if (layout.maskRadius > 0 || transform.appliedScale <= 0) {
			return false;
		}

		const stageWidth = this.context.config.width;
		const stageHeight = this.context.config.height;
		const left = transform.x + layout.maskX * transform.appliedScale;
		const top = transform.y + layout.maskY * transform.appliedScale;
		const right = transform.x + (layout.maskX + layout.maskWidth) * transform.appliedScale;
		const bottom = transform.y + (layout.maskY + layout.maskHeight) * transform.appliedScale;

		return left <= 0 && top <= 0 && right >= stageWidth && bottom >= stageHeight;
	}

	rasterizeShadowLayer(
		layer: ShadowLayer,
		options: {
			x: number;
			y: number;
			width: number;
			height: number;
			radius: number;
			offsetY: number;
			alpha: number;
			blur: number;
			cornerExponent?: number;
		},
	): void {
		this.rasterizeShadowPasses(
			layer,
			options,
			[{ offsetY: options.offsetY, alpha: options.alpha, blur: options.blur }],
			false,
		);
	}

	updateVideoShadowLayout(layout: VideoShadowLayout): void {
		this.videoShadowLayout = { ...layout };
		const shadowStrength = getVideoShadowStrength(this.context.config.shadowIntensity);
		this.videoShadowActive = Boolean(
			this.context.config.showShadow &&
				shadowStrength > 0 &&
				layout.maskWidth > 0 &&
				layout.maskHeight > 0,
		);

		if (!this.videoShadowActive) {
			this.pendingShadowRasterization = false;
			for (const layer of this.videoShadowLayers) {
				layer.container.visible = false;
			}
			return;
		}

		if (this.isVideoShadowOccluded(layout, { appliedScale: 1, x: 0, y: 0 })) {
			this.pendingShadowRasterization = true;
			for (const layer of this.videoShadowLayers) {
				layer.container.visible = false;
			}
			return;
		}

		this.pendingShadowRasterization = false;
		const effectScale = this.resolveEffectScale(shadowStrength);

		for (const layer of this.videoShadowLayers) {
			this.rasterizeCompositeShadowLayer(layer, layout, effectScale, shadowStrength);
		}
	}

	updateVideoShadowVisibility(transform: { appliedScale: number; x: number; y: number }): void {
		if (
			!this.videoShadowLayout ||
			!this.videoShadowActive ||
			this.videoShadowLayers.length === 0
		) {
			return;
		}

		const visible = !this.isVideoShadowOccluded(this.videoShadowLayout, transform);
		if (visible && this.pendingShadowRasterization) {
			this.pendingShadowRasterization = false;
			const shadowStrength = getVideoShadowStrength(this.context.config.shadowIntensity);
			const effectScale = this.resolveEffectScale(shadowStrength);
			for (const layer of this.videoShadowLayers) {
				this.rasterizeCompositeShadowLayer(
					layer,
					this.videoShadowLayout,
					effectScale,
					shadowStrength,
				);
			}
		}

		for (const layer of this.videoShadowLayers) {
			layer.container.visible = visible;
		}
	}
}
