import { Container, Sprite } from "pixi.js";
import { WaterRippleFilter } from "../../../lib/exporter/waterRippleFilter";
import {
	type CursorClickEffectStyle,
	type CursorPerButtonClickEffects,
	type CursorStyle,
	type CursorTelemetryPoint,
	normalizeCursorClickEffectColor,
	normalizeCursorPerButtonClickEffects,
} from "../types";
import { prepareCinematicCursorTelemetry } from "./cinematicCursorTelemetry";
import {
	getCursorPackStyleAsset,
	getCursorStyleAsset,
	getStatefulCursorAsset,
} from "./cursorAssetRegistry";
import { drawClickEffectGraphics, resolveRenderClickEffect } from "./cursorClickEffects";
import {
	type CursorIdleHideSettings,
	getCursorIdleAppearance,
	getCursorIdleOpacity,
	normalizeCursorIdleHideSettings,
} from "./cursorIdleVisibility";
import { createCursorMotionSampler } from "./cursorMotionSampler";
import {
	applyCursorVisualStyle,
	type CursorOverlayVisuals,
	createCursorOverlayVisuals,
} from "./cursorOverlayVisuals";
import { interpolateCursorPosition } from "./cursorPosition";
import {
	CURSOR_DIRECTIONAL_BLUR_STRENGTH,
	CURSOR_SHADOW_OFFSET_X,
	CURSOR_SHADOW_OFFSET_Y,
	CURSOR_TIME_DISCONTINUITY_MS,
	CursorAssetKey,
	CursorRenderConfig,
	clamp,
	DEFAULT_CURSOR_CONFIG,
	getCursorSwaySpringConfig,
	hasBakedCursorShadow,
	isSingleCursorStyle,
	isStatefulCursorStyle,
} from "./cursorRenderConfig";
import {
	getCursorViewportScale,
	getCursorZoomCompensation,
	normalizeCursorZoomScaling,
} from "./cursorScale";
import { computeCursorSwayRotation } from "./cursorSway";
import { type CursorViewportRect, projectCursorPositionToViewport } from "./cursorViewport";
import { getCursorVisualState } from "./cursorVisualState";
import { computeCursorFrameBlur } from "./frameMotionSample";
import {
	type CursorSpringTuning,
	createSpringState,
	resetSpringState,
	stepSpringValue,
} from "./motionSmoothing";
import { SmoothedCursorState } from "./smoothedCursorState";
import { getCursorStyleSizeMultiplier } from "./uploadedCursorAssets";
import { computeDirectionalMotionBlur } from "./zoomTransform";

export class PixiCursorOverlay {
	private readonly visuals: CursorOverlayVisuals;
	public readonly container: Container;
	private state: SmoothedCursorState;
	private readonly sampleMotion = createCursorMotionSampler();
	private config: CursorRenderConfig;
	private lastRenderedPoint: { px: number; py: number } | null = null;
	private lastRenderedTimeMs: number | null = null;
	private cursorVisible = false;
	private swayRotation = 0;
	private swaySpring = createSpringState(0);
	private cameraScale = 1;

	private ripple?: WaterRippleFilter;

	constructor(
		config: Partial<CursorRenderConfig> = {},
		private readonly videoLayer?: Container,
	) {
		this.config = {
			...DEFAULT_CURSOR_CONFIG,
			...config,
			idleHide: normalizeCursorIdleHideSettings(config.idleHide),
			zoomScaling: normalizeCursorZoomScaling(
				config.zoomScaling ?? DEFAULT_CURSOR_CONFIG.zoomScaling,
			),
			springTuning: {
				...DEFAULT_CURSOR_CONFIG.springTuning,
				...config.springTuning,
			},
		};
		this.state = new SmoothedCursorState(this.config);
		this.visuals = createCursorOverlayVisuals();
		this.container = this.visuals.container;

		this.setMotionBlur(this.config.motionBlur);
		this.setStyle(this.config.style);
	}

	setDotRadius(dotRadius: number) {
		this.config.dotRadius = dotRadius;
	}

	/**
	 * Tells the overlay how much its parent camera container is scaled for the
	 * frame about to be drawn, so the cursor can keep its on-screen size (or
	 * only partly follow the zoom, see setZoomScaling) instead of growing with
	 * every zoom-in.
	 */
	setCameraScale(cameraScale: number) {
		this.cameraScale = Number.isFinite(cameraScale) && cameraScale > 0 ? cameraScale : 1;
	}

	setSmoothingFactor(smoothingFactor: number) {
		this.config.smoothingFactor = smoothingFactor;
		this.state.setSmoothingFactor(smoothingFactor);
	}

	setSpringTuning(springTuning: CursorSpringTuning) {
		this.config.springTuning = {
			...DEFAULT_CURSOR_CONFIG.springTuning,
			...springTuning,
		};
		this.state.setSpringTuning(this.config.springTuning);
	}

	setMotionBlur(motionBlur: number) {
		this.config.motionBlur = Math.max(0, motionBlur);
		if (this.config.motionBlur <= 0) {
			this.syncCursorMotionBlurFilter({ x: 0, y: 0 }, 5, 0);
		}
	}

	setFilterResolution(resolution: number) {
		const filterResolution = Math.max(1, resolution);
		this.visuals.cursorMotionBlurFilter.resolution = filterResolution;
		this.visuals.cursorIdleBlurFilter.resolution = filterResolution;
		this.visuals.customCursorShadowFilter.resolution = filterResolution;
		for (const filter of Object.values(this.visuals.cursorShadowFilters)) {
			filter.resolution = filterResolution;
		}
	}

	setClickBounce(clickBounce: number) {
		this.config.clickBounce = Math.max(0, clickBounce);
	}

	setClickEffect(clickEffect: CursorClickEffectStyle) {
		this.config.clickEffect = clickEffect;
	}

	setClickEffectColor(clickEffectColor: string) {
		this.config.clickEffectColor = normalizeCursorClickEffectColor(clickEffectColor);
	}

	setPerButtonClickEffects(perButtonClickEffects: CursorPerButtonClickEffects) {
		this.config.perButtonClickEffects =
			normalizeCursorPerButtonClickEffects(perButtonClickEffects);
	}

	setClickEffectScale(clickEffectScale: number) {
		this.config.clickEffectScale = clamp(clickEffectScale, 0.5, 2);
	}

	setClickEffectOpacity(clickEffectOpacity: number) {
		this.config.clickEffectOpacity = clamp(clickEffectOpacity, 0, 1);
	}

	setClickEffectDurationMs(clickEffectDurationMs: number) {
		this.config.clickEffectDurationMs = clamp(clickEffectDurationMs, 120, 1200);
	}

	setClickBounceDuration(clickBounceDuration: number) {
		this.config.clickBounceDuration = clamp(clickBounceDuration, 60, 500);
	}

	setSway(sway: number) {
		this.config.sway = clamp(sway, 0, 2);
	}

	setZoomScaling(zoomScaling: number) {
		const previous = getCursorZoomCompensation(this.cameraScale, this.config.zoomScaling);
		this.config.zoomScaling = normalizeCursorZoomScaling(zoomScaling);
		const next = getCursorZoomCompensation(this.cameraScale, this.config.zoomScaling);
		if (next === previous || this.lastRenderedTimeMs === null) return;

		// The paused ticker preserves the exact frame. Resize its existing sprites in
		// place so the camera, cursor springs and click animation keep their pose.
		const {
			cursorSprites,
			cursorShadowSprites,
			customCursorSprite,
			customCursorShadowSprite,
			clickRingGraphics,
			cursorIdleBlurFilter,
		} = this.visuals;
		clickRingGraphics.scale.set(next);
		// The idle fade blurs relative to the cursor height, so it scales with it.
		if (cursorIdleBlurFilter.enabled) {
			cursorIdleBlurFilter.strength *= next / previous;
		}
		const resize = (sprite: Sprite, shadow = false) => {
			if (!sprite.visible) return;
			sprite.width *= next / previous;
			sprite.height *= next / previous;
			if (shadow) {
				sprite.x += CURSOR_SHADOW_OFFSET_X * (next - previous);
				sprite.y += CURSOR_SHADOW_OFFSET_Y * (next - previous);
			}
		};
		resize(customCursorSprite);
		resize(customCursorShadowSprite, true);
		for (const sprite of Object.values(cursorSprites)) resize(sprite);
		for (const shadow of Object.values(cursorShadowSprites)) resize(shadow, true);
	}

	setIdleHideSettings(settings: CursorIdleHideSettings) {
		this.config.idleHide = normalizeCursorIdleHideSettings(settings);
	}

	setReduceIdleMotion(reduceIdleMotion: boolean) {
		this.config.reduceIdleMotion = reduceIdleMotion;
	}

	setStyle(style: CursorStyle) {
		this.config.style = style;
		applyCursorVisualStyle(this.visuals, style);
	}

	getSmoothedCursorSnapshot(): {
		cx: number;
		cy: number;
		trail: Array<{ cx: number; cy: number }>;
	} | null {
		if (!this.visuals.container.visible || !this.cursorVisible) {
			return null;
		}

		return {
			cx: this.state.x,
			cy: this.state.y,
			trail: this.state.trail.map((point) => ({ cx: point.x, cy: point.y })),
		};
	}

	update(
		samples: CursorTelemetryPoint[],
		timeMs: number,
		viewport: CursorViewportRect,
		visible: boolean,
		freeze = false,
		previousFrameTimeMs?: number | null,
		useMediaClock = false,
	): void {
		if (samples.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
			this.visuals.container.visible = false;
			this.cursorVisible = false;
			this.clearRipple();
			this.visuals.clickRingGraphics.clear();
			this.lastRenderedPoint = null;
			this.lastRenderedTimeMs = null;
			this.swayRotation = 0;
			resetSpringState(this.swaySpring, 0);
			this.syncCursorMotionBlurFilter({ x: 0, y: 0 }, 5, 0);
			this.visuals.customCursorShadowSprite.visible = false;
			this.visuals.customCursorSprite.visible = false;
			for (const shadowSprite of Object.values(this.visuals.cursorShadowSprites)) {
				shadowSprite.visible = false;
			}
			for (const sprite of Object.values(this.visuals.cursorSprites)) {
				sprite.visible = false;
			}
			return;
		}

		const rawSamples = samples;
		samples = prepareCinematicCursorTelemetry(
			samples,
			this.config.smoothingFactor,
			this.config.springTuning,
		);
		const target = interpolateCursorPosition(samples, timeMs);
		if (!target) {
			this.reset();
			return;
		}

		const projectedTarget = projectCursorPositionToViewport(target, viewport.sourceCrop);

		const zoomCompensation = getCursorZoomCompensation(
			this.cameraScale,
			this.config.zoomScaling,
		);
		const h =
			this.config.dotRadius *
			getCursorViewportScale(viewport.width, this.config.minViewportScale) *
			zoomCompensation;
		const shadowOffsetX = CURSOR_SHADOW_OFFSET_X * zoomCompensation;
		const shadowOffsetY = CURSOR_SHADOW_OFFSET_Y * zoomCompensation;
		const { cursorType, clickSample, clickButton, bounceScale, clickProgress } =
			getCursorVisualState(
				samples,
				timeMs,
				this.config.clickBounceDuration,
				this.config.clickEffectDurationMs,
				this.config.style,
				this.config.clickBounce,
				this.config.clickEffect,
				(button) => resolveRenderClickEffect(this.config, button),
			);
		const clickEffect = resolveRenderClickEffect(this.config, clickButton);
		const projectedClickSample = clickSample
			? projectCursorPositionToViewport(clickSample, viewport.sourceCrop)
			: null;
		const shouldShowCursorSprite = visible && projectedTarget.visible;
		const shouldDrawClickEffect =
			clickEffect.effect !== "none" &&
			clickProgress > 0 &&
			Boolean(projectedClickSample?.visible);

		if (!shouldShowCursorSprite && !shouldDrawClickEffect) {
			this.visuals.container.visible = false;
			this.cursorVisible = false;
			this.clearRipple();
			this.visuals.clickRingGraphics.clear();
			this.visuals.customCursorShadowSprite.visible = false;
			this.visuals.customCursorSprite.visible = false;
			for (const shadowSprite of Object.values(this.visuals.cursorShadowSprites)) {
				shadowSprite.visible = false;
			}
			for (const sprite of Object.values(this.visuals.cursorSprites)) {
				sprite.visible = false;
			}
			this.lastRenderedPoint = null;
			this.lastRenderedTimeMs = null;
			this.swayRotation = 0;
			resetSpringState(this.swaySpring, 0);
			this.syncCursorMotionBlurFilter({ x: 0, y: 0 }, 5, 0);
			return;
		}

		this.visuals.container.visible = true;
		const idleOpacity = getCursorIdleOpacity(rawSamples, timeMs, this.config.idleHide);
		this.visuals.container.alpha = idleOpacity;
		this.cursorVisible = shouldShowCursorSprite;

		let px = viewport.x + projectedTarget.cx * viewport.width;
		let py = viewport.y + projectedTarget.cy * viewport.height;
		let shouldFreezeCursorMotion = true;
		const motion =
			useMediaClock && shouldShowCursorSprite
				? this.sampleMotion(samples, timeMs, viewport, this.config)
				: null;

		if (shouldShowCursorSprite) {
			const sameFrameTime =
				this.lastRenderedTimeMs !== null &&
				Math.abs(this.lastRenderedTimeMs - timeMs) < 0.0001;
			const hasTimeDiscontinuity =
				this.lastRenderedTimeMs !== null &&
				Math.abs(timeMs - this.lastRenderedTimeMs) > CURSOR_TIME_DISCONTINUITY_MS;
			shouldFreezeCursorMotion = freeze || hasTimeDiscontinuity;

			if (motion) {
				this.state.snapTo(motion.x, motion.y, timeMs);
			} else if (shouldFreezeCursorMotion) {
				if (!sameFrameTime || !this.lastRenderedPoint) {
					this.state.snapTo(projectedTarget.cx, projectedTarget.cy, timeMs);
				}
			} else {
				this.state.update(
					projectedTarget.cx,
					projectedTarget.cy,
					timeMs,
					samples,
					viewport.sourceCrop,
				);
			}

			px = viewport.x + this.state.x * viewport.width;
			py = viewport.y + this.state.y * viewport.height;
		} else {
			this.visuals.customCursorShadowSprite.visible = false;
			this.visuals.customCursorSprite.visible = false;
			for (const shadowSprite of Object.values(this.visuals.cursorShadowSprites)) {
				shadowSprite.visible = false;
			}
			for (const sprite of Object.values(this.visuals.cursorSprites)) {
				sprite.visible = false;
			}
		}

		const scaledH = h * getCursorStyleSizeMultiplier(this.config.style);
		const idle = getCursorIdleAppearance(
			this.config.style,
			idleOpacity,
			scaledH,
			this.config.reduceIdleMotion,
		);
		const idleBlur = this.visuals.cursorIdleBlurFilter;
		idleBlur.enabled = idle.blurPx > 0;
		if (idleBlur.enabled) idleBlur.strength = idle.blurPx;
		const swayRotation =
			motion?.rotation ?? this.updateCursorSway(px, py, timeMs, shouldFreezeCursorMotion);

		// Draw the effect at its unzoomed size around the origin, then scale the
		// whole graphic so the fixed minimum radii and stroke widths in
		// drawClickEffectGraphics are compensated for the camera zoom too.
		const clickRingGraphics = this.visuals.clickRingGraphics;
		if (projectedClickSample?.visible) {
			clickRingGraphics.position.set(
				viewport.x + projectedClickSample.cx * viewport.width,
				viewport.y + projectedClickSample.cy * viewport.height,
			);
		}
		clickRingGraphics.scale.set(zoomCompensation);
		if (
			this.videoLayer &&
			shouldDrawClickEffect &&
			clickEffect.effect === "water-ripple" &&
			clickEffect.opacity > 0
		) {
			if (!this.ripple) {
				this.ripple = new WaterRippleFilter(clickRingGraphics);
			}
			if (!this.ripple.enabled) {
				this.ripple.enabled = true;
				this.videoLayer.filters = [...(this.videoLayer.filters ?? []), this.ripple];
			}
			this.ripple.setWave(
				(scaledH / zoomCompensation) * clickEffect.scale,
				clickProgress,
				clickEffect.opacity * idleOpacity,
			);
		} else {
			this.clearRipple();
		}
		drawClickEffectGraphics(
			clickRingGraphics,
			shouldDrawClickEffect ? clickEffect.effect : "none",
			0,
			0,
			scaledH / zoomCompensation,
			clickProgress,
			clickEffect.scale,
			clickEffect.opacity,
			clickEffect.color,
		);

		const spriteKey = (
			cursorType in this.visuals.cursorSprites ? cursorType : "arrow"
		) as CursorAssetKey;

		if (shouldShowCursorSprite && isStatefulCursorStyle(this.config.style)) {
			this.visuals.customCursorShadowSprite.visible = false;
			this.visuals.customCursorSprite.visible = false;

			const asset = getStatefulCursorAsset(this.config.style, spriteKey);
			const shadowSprite =
				this.visuals.cursorShadowSprites[spriteKey] ??
				this.visuals.cursorShadowSprites.arrow!;
			const sprite =
				this.visuals.cursorSprites[spriteKey] ?? this.visuals.cursorSprites.arrow!;

			for (const [key, currentShadowSprite] of Object.entries(
				this.visuals.cursorShadowSprites,
			) as Array<[CursorAssetKey, Sprite]>) {
				currentShadowSprite.visible =
					key === spriteKey && !hasBakedCursorShadow(this.config.style, asset);
			}

			for (const [key, currentSprite] of Object.entries(this.visuals.cursorSprites) as Array<
				[CursorAssetKey, Sprite]
			>) {
				currentSprite.visible = key === spriteKey;
			}

			if (shadowSprite) {
				shadowSprite.height = scaledH * bounceScale;
				shadowSprite.width = scaledH * bounceScale * asset.aspectRatio;
				shadowSprite.position.set(px + shadowOffsetX, py + shadowOffsetY);
				shadowSprite.rotation = swayRotation;
			}

			if (sprite) {
				sprite.alpha = this.config.dotAlpha;
				sprite.height = scaledH * bounceScale;
				sprite.width = scaledH * bounceScale * asset.aspectRatio;
				sprite.position.set(px, py);
				sprite.rotation = swayRotation;
			}
		} else if (shouldShowCursorSprite) {
			for (const currentShadowSprite of Object.values(this.visuals.cursorShadowSprites)) {
				currentShadowSprite.visible = false;
			}

			for (const currentSprite of Object.values(this.visuals.cursorSprites)) {
				currentSprite.visible = false;
			}

			const asset = isSingleCursorStyle(this.config.style)
				? getCursorStyleAsset(this.config.style)
				: getCursorPackStyleAsset(this.config.style, spriteKey);
			const drawHeight = scaledH * bounceScale * idle.scale;
			const showSeparateShadow = !hasBakedCursorShadow(this.config.style, asset);
			this.visuals.customCursorShadowSprite.texture = asset.texture;
			this.visuals.customCursorShadowSprite.anchor.set(asset.anchorX, asset.anchorY);
			this.visuals.customCursorShadowSprite.visible = showSeparateShadow && idle.scale > 0;
			if (showSeparateShadow) {
				this.visuals.customCursorShadowSprite.height = drawHeight;
				this.visuals.customCursorShadowSprite.width = drawHeight * asset.aspectRatio;
				this.visuals.customCursorShadowSprite.position.set(
					px + shadowOffsetX,
					py + shadowOffsetY,
				);
				this.visuals.customCursorShadowSprite.rotation = swayRotation;
			}

			this.visuals.customCursorSprite.texture = asset.texture;
			this.visuals.customCursorSprite.anchor.set(asset.anchorX, asset.anchorY);
			this.visuals.customCursorSprite.visible = idle.scale > 0;
			this.visuals.customCursorSprite.alpha = this.config.dotAlpha;
			this.visuals.customCursorSprite.height = drawHeight;
			this.visuals.customCursorSprite.width = drawHeight * asset.aspectRatio;
			this.visuals.customCursorSprite.position.set(px, py);
			this.visuals.customCursorSprite.rotation = swayRotation;
		}

		if (motion) {
			const blur = computeDirectionalMotionBlur(
				{ x: motion.dx * viewport.width, y: motion.dy * viewport.height },
				this.config.motionBlur,
				1 / 60,
				CURSOR_DIRECTIONAL_BLUR_STRENGTH,
			);
			this.syncCursorMotionBlurFilter(blur.velocity, blur.kernelSize, blur.offset);
		} else if (shouldFreezeCursorMotion && previousFrameTimeMs !== undefined) {
			const blur = computeCursorFrameBlur(
				samples,
				timeMs,
				previousFrameTimeMs,
				viewport,
				this.config.motionBlur,
				CURSOR_DIRECTIONAL_BLUR_STRENGTH,
			);
			this.syncCursorMotionBlurFilter(blur.velocity, blur.kernelSize, blur.offset);
		} else {
			this.applyCursorMotionBlur(px, py, timeMs, shouldFreezeCursorMotion);
		}
		this.lastRenderedPoint = shouldShowCursorSprite ? { px, py } : null;
		this.lastRenderedTimeMs = timeMs;
	}

	private syncCursorMotionBlurFilter(
		velocity: { x: number; y: number },
		kernelSize = 5,
		offset = 0,
	) {
		this.visuals.cursorMotionBlurFilter.velocity = velocity;
		this.visuals.cursorMotionBlurFilter.kernelSize = kernelSize;
		this.visuals.cursorMotionBlurFilter.offset = offset;
		const hasMotionBlur =
			this.config.motionBlur > 0 &&
			this.visuals.cursorMotionBlurFilter.enabled !== false &&
			(velocity.x !== 0 || velocity.y !== 0);
		const motionBlur = this.visuals.cursorMotionBlurFilter;
		const idleBlur = this.visuals.cursorIdleBlurFilter;
		if (idleBlur.enabled) {
			this.visuals.container.filters = hasMotionBlur ? [motionBlur, idleBlur] : [idleBlur];
		} else {
			this.visuals.container.filters = hasMotionBlur ? [motionBlur] : null;
		}
	}

	private updateCursorSway(px: number, py: number, timeMs: number, freeze: boolean) {
		const deltaMs =
			this.lastRenderedTimeMs === null || freeze
				? 1000 / 60
				: Math.max(1, timeMs - this.lastRenderedTimeMs);
		const targetRotation =
			!freeze && this.lastRenderedPoint && this.lastRenderedTimeMs !== null
				? computeCursorSwayRotation(
						px - this.lastRenderedPoint.px,
						py - this.lastRenderedPoint.py,
						timeMs - this.lastRenderedTimeMs,
						this.config.sway,
					)
				: 0;

		this.swayRotation = stepSpringValue(
			this.swaySpring,
			targetRotation,
			deltaMs,
			getCursorSwaySpringConfig(this.config.smoothingFactor, this.config.springTuning),
		);

		if (Math.abs(this.swayRotation) < 0.0001 && targetRotation === 0) {
			this.swayRotation = 0;
		}

		return this.swayRotation;
	}

	private applyCursorMotionBlur(px: number, py: number, timeMs: number, freeze: boolean) {
		if (
			freeze ||
			this.config.motionBlur <= 0 ||
			!this.lastRenderedPoint ||
			this.lastRenderedTimeMs === null
		) {
			this.syncCursorMotionBlurFilter({ x: 0, y: 0 }, 5, 0);
			return;
		}

		const deltaMs = Math.max(1, timeMs - this.lastRenderedTimeMs);
		const dx = px - this.lastRenderedPoint.px;
		const dy = py - this.lastRenderedPoint.py;
		const blur = computeDirectionalMotionBlur(
			{ x: dx, y: dy },
			this.config.motionBlur,
			deltaMs / 1000,
			CURSOR_DIRECTIONAL_BLUR_STRENGTH,
		);

		this.syncCursorMotionBlurFilter(blur.velocity, blur.kernelSize, blur.offset);
	}

	reset(): void {
		this.state.reset();
		this.clearRipple();
		this.visuals.clickRingGraphics.clear();
		this.cursorVisible = false;
		for (const shadowSprite of Object.values(this.visuals.cursorShadowSprites)) {
			shadowSprite.visible = false;
			shadowSprite.scale.set(1);
		}
		this.visuals.customCursorShadowSprite.visible = false;
		this.visuals.customCursorShadowSprite.scale.set(1);
		for (const sprite of Object.values(this.visuals.cursorSprites)) {
			sprite.visible = false;
			sprite.scale.set(1);
		}
		this.visuals.customCursorSprite.visible = false;
		this.visuals.customCursorSprite.scale.set(1);
		this.visuals.container.visible = false;
		this.lastRenderedPoint = null;
		this.lastRenderedTimeMs = null;
		this.swayRotation = 0;
		resetSpringState(this.swaySpring, 0);
		this.visuals.cursorIdleBlurFilter.enabled = false;
		this.syncCursorMotionBlurFilter({ x: 0, y: 0 }, 5, 0);
	}

	private clearRipple() {
		if (this.ripple?.enabled && this.videoLayer) {
			this.ripple.enabled = false;
			if (!this.videoLayer.destroyed) {
				const others = this.videoLayer.filters?.filter((filter) => filter !== this.ripple);
				this.videoLayer.filters = others?.length ? others : null;
			}
		}
	}

	destroy(): void {
		this.clearRipple();
		this.ripple?.destroy();
		this.visuals.clickRingGraphics.destroy();
		this.visuals.customCursorShadowFilter.destroy();
		for (const shadowFilter of Object.values(this.visuals.cursorShadowFilters)) {
			shadowFilter.destroy();
		}
		this.visuals.cursorMotionBlurFilter.destroy();
		this.visuals.cursorIdleBlurFilter.destroy();
		this.visuals.container.destroy({ children: true });
	}
}
