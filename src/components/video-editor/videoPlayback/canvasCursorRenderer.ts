import { type CursorTelemetryPoint } from "../types";
import { prepareCinematicCursorTelemetry } from "./cinematicCursorTelemetry";
import {
	getCursorPackStyleAsset,
	getCursorStyleAsset,
	getStatefulCursorAsset,
} from "./cursorAssetRegistry";
import { drawClickEffectOnCanvas, resolveRenderClickEffect } from "./cursorClickEffects";
import { getCursorIdleAppearance, getCursorIdleOpacity } from "./cursorIdleVisibility";
import { interpolateCursorPosition } from "./cursorPosition";
import {
	CURSOR_SVG_DROP_SHADOW_FILTER,
	CursorRenderConfig,
	DEFAULT_CURSOR_CONFIG,
	hasBakedCursorShadow,
	isSingleCursorStyle,
	isStatefulCursorStyle,
} from "./cursorRenderConfig";
import { getCursorViewportScale } from "./cursorScale";
import { type CursorViewportRect, projectCursorPositionToViewport } from "./cursorViewport";
import { getCursorVisualState } from "./cursorVisualState";
import { SmoothedCursorState } from "./smoothedCursorState";
import { getCursorStyleSizeMultiplier } from "./uploadedCursorAssets";

export function drawCursorOnCanvas(
	ctx: CanvasRenderingContext2D,
	samples: CursorTelemetryPoint[],
	timeMs: number,
	viewport: CursorViewportRect,
	smoothedState: SmoothedCursorState,
	config: CursorRenderConfig = DEFAULT_CURSOR_CONFIG,
): void {
	if (samples.length === 0 || viewport.width <= 0 || viewport.height <= 0) return;
	const idleOpacity = getCursorIdleOpacity(samples, timeMs, config.idleHide);

	samples = prepareCinematicCursorTelemetry(samples, config.smoothingFactor, config.springTuning);
	const target = interpolateCursorPosition(samples, timeMs);
	if (!target) {
		smoothedState.reset();
		return;
	}

	const projectedTarget = projectCursorPositionToViewport(target, viewport.sourceCrop);
	if (projectedTarget.visible) {
		smoothedState.update(
			projectedTarget.cx,
			projectedTarget.cy,
			timeMs,
			samples,
			viewport.sourceCrop,
		);
	}
	if (idleOpacity === 0) return;
	const h = config.dotRadius * getCursorViewportScale(viewport.width, config.minViewportScale);
	const { cursorType, clickSample, clickButton, bounceScale, clickProgress } =
		getCursorVisualState(
			samples,
			timeMs,
			config.clickBounceDuration,
			config.clickEffectDurationMs,
			config.style,
			config.clickBounce,
			config.clickEffect,
			(button) => resolveRenderClickEffect(config, button),
		);
	const clickEffect = resolveRenderClickEffect(config, clickButton);
	const projectedClickSample = clickSample
		? projectCursorPositionToViewport(clickSample, viewport.sourceCrop)
		: null;
	const spriteKey = cursorType ?? "arrow";
	const asset = isStatefulCursorStyle(config.style)
		? getStatefulCursorAsset(config.style, spriteKey)
		: isSingleCursorStyle(config.style)
			? getCursorStyleAsset(config.style)
			: getCursorPackStyleAsset(config.style, spriteKey);
	const effectHeight = h * getCursorStyleSizeMultiplier(config.style);
	const idle = getCursorIdleAppearance(
		config.style,
		idleOpacity,
		effectHeight,
		config.reduceIdleMotion,
	);
	const drawHeight = effectHeight * bounceScale * idle.scale;
	const idleBlur = idle.blurPx > 0 ? `blur(${idle.blurPx}px)` : "";
	ctx.save();
	if (idleBlur) ctx.filter = idleBlur;
	if (projectedClickSample?.visible) {
		drawClickEffectOnCanvas(
			ctx,
			clickEffect.effect,
			viewport.x + projectedClickSample.cx * viewport.width,
			viewport.y + projectedClickSample.cy * viewport.height,
			effectHeight,
			clickProgress,
			clickEffect.scale,
			clickEffect.opacity * idleOpacity,
			clickEffect.color,
		);
	}
	if (!projectedTarget.visible) {
		ctx.restore();
		return;
	}

	const px = viewport.x + smoothedState.x * viewport.width;
	const py = viewport.y + smoothedState.y * viewport.height;
	if (!hasBakedCursorShadow(config.style, asset)) {
		ctx.filter = idleBlur
			? `${CURSOR_SVG_DROP_SHADOW_FILTER} ${idleBlur}`
			: CURSOR_SVG_DROP_SHADOW_FILTER;
	}
	if (config.style === "pixel-hand") {
		ctx.imageSmoothingEnabled = false;
	}

	const drawWidth = drawHeight * asset.aspectRatio;
	const hotspotX = asset.anchorX * drawWidth;
	const hotspotY = asset.anchorY * drawHeight;
	ctx.globalAlpha = config.dotAlpha * idleOpacity;
	ctx.drawImage(asset.image, px - hotspotX, py - hotspotY, drawWidth, drawHeight);

	ctx.restore();
}
