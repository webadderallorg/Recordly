import { DEFAULT_ZOOM_MOTION_BLUR_TUNING, isClickPulse } from "@/components/video-editor/types";
import {
	analyzeCameraStep,
	computeDirectionalMotionBlur,
	computeTransformQuad,
} from "@/components/video-editor/videoPlayback/cameraMotionBlur";
import { prepareCinematicCursorTelemetry } from "@/components/video-editor/videoPlayback/cinematicCursorTelemetry";
import {
	drawClickEffectOnCanvas,
	resolveRenderClickEffect,
} from "@/components/video-editor/videoPlayback/cursorClickEffects";
import {
	getCursorIdleOpacity,
	normalizeCursorIdleHideSettings,
} from "@/components/video-editor/videoPlayback/cursorIdleVisibility";
import { createCursorMotionSampler } from "@/components/video-editor/videoPlayback/cursorMotionSampler";
import {
	CURSOR_DIRECTIONAL_BLUR_STRENGTH,
	DEFAULT_CURSOR_CONFIG,
	type NativeCursorAtlas,
} from "@/components/video-editor/videoPlayback/cursorRenderConfig";
import { getCursorZoomCompensation } from "@/components/video-editor/videoPlayback/cursorScale";
import {
	getCursorVisualState,
	hasStableCursorType,
} from "@/components/video-editor/videoPlayback/cursorVisualState";
import { isWebcamVisibleAtTime } from "@/components/video-editor/videoPlayback/webcamSync";
import { getWebcamEdgeFeatherPixels } from "@/components/video-editor/webcamEdgeFeather";
import {
	getWebcamMotionSamples,
	type WebcamMotionLayout,
} from "@/components/video-editor/webcamMotionBlur";
import {
	getWebcamCornerRadiusPx,
	getWebcamOverlayDimensionsPx,
	getWebcamOverlayPosition,
	getWebcamShapeExponent,
	scaleWebcamOverlayPixels,
} from "@/components/video-editor/webcamOverlay";
import { METAL_FRAME_FLOATS } from "@/shared/metalFrame";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";
import type { NativeStaticLayoutZoomSample } from "./nativeStaticLayoutOverlays";
import { getVideoShadowStrength, getWebcamShadowStrength } from "./shadowProfile";
import { videoShadowRaster } from "./videoShadowRaster";

// Each row contains thirteen shader float4s and one for decoder timing. One
// binary transfer per job keeps pixel data and per-frame IPC out of Electron.

const tile = 240;
const steps = 48;

function clickAtlas() {
	let canvas: HTMLCanvasElement | undefined;
	const painted = new Map<string, number>();
	return {
		get dataUrl() {
			return canvas?.toDataURL("image/png");
		},
		draw(
			button: number,
			effect: ReturnType<typeof resolveRenderClickEffect>,
			progress: number,
			height: number,
		) {
			const step = Math.min(steps - 1, Math.floor(progress * steps));
			// Render at output size before fitting to a tile. Scaling a fixed-size
			// sprite would also scale the minimum stroke widths and radii.
			const side = Math.max(64, height * Math.max(1, effect.scale) * 5);
			// Above the shared renderer's stroke and radius floors the artwork
			// scales proportionally, so zooms can reuse the same atlas entry.
			const scalable =
				side > 64 &&
				(isClickPulse(effect.effect) || (height >= 25 && height * effect.scale >= 32));
			const key = `${button}:${step}:${scalable ? "scaled" : Math.fround(height)}`;
			const slot = painted.get(key) ?? painted.size;
			// Fall back to the shared renderer if a zoom needs more distinct
			// click sizes than the bounded texture can hold.
			if (slot >= 12 * 12) throw new Error("Click texture capacity exceeded");
			const x = (slot % 12) * tile,
				y = Math.floor(slot / 12) * tile;
			if (!canvas) {
				canvas = document.createElement("canvas");
				canvas.width = canvas.height = 12 * tile;
			}
			if (!painted.has(key)) {
				const ctx = canvas.getContext("2d");
				if (!ctx) throw new Error("Click texture unavailable");
				ctx.save();
				ctx.beginPath();
				ctx.rect(x, y, tile, tile);
				ctx.clip();
				ctx.translate(x + tile / 2, y + tile / 2);
				const resolution = tile / side;
				ctx.scale(resolution, resolution);
				drawClickEffectOnCanvas(
					ctx,
					effect.effect,
					0,
					0,
					height,
					progress,
					effect.scale,
					effect.opacity,
					effect.color,
				);
				ctx.restore();
				painted.set(key, slot);
			}
			return { side, rect: [x, y, tile, tile] };
		},
	};
}

function cursorSampler(
	config: VideoExporterConfig,
	atlas: NativeCursorAtlas,
	clicks: ReturnType<typeof clickAtlas>,
	size: number,
	mask: { x: number; y: number; width: number; height: number },
) {
	const raw = config.cursorTelemetry ?? [];
	const smoothingFactor = config.cursorSmoothing ?? DEFAULT_CURSOR_CONFIG.smoothingFactor;
	const springTuning = {
		stiffnessMultiplier: config.cursorSpringStiffnessMultiplier,
		dampingMultiplier: config.cursorSpringDampingMultiplier,
		massMultiplier: config.cursorSpringMassMultiplier,
	};
	const samples = prepareCinematicCursorTelemetry(raw, smoothingFactor, springTuning);
	// Index once so untyped recordings never scan the full history per frame.
	const stableTypes = samples.filter(hasStableCursorType);
	const sampleMotion = createCursorMotionSampler();
	const previewScale = (config.previewWidth || config.width) / config.width;
	const viewport = {
		...mask,
		width: mask.width * previewScale,
		height: mask.height * previewScale,
	};
	const motionSettings = { smoothingFactor, springTuning, sway: config.cursorSway ?? 0 };
	const idle = normalizeCursorIdleHideSettings(config.cursorIdleHide);
	const settings = {
		...DEFAULT_CURSOR_CONFIG,
		clickEffect: config.cursorClickEffect ?? DEFAULT_CURSOR_CONFIG.clickEffect,
		clickEffectColor: config.cursorClickEffectColor ?? DEFAULT_CURSOR_CONFIG.clickEffectColor,
		clickEffectScale: config.cursorClickEffectScale ?? DEFAULT_CURSOR_CONFIG.clickEffectScale,
		clickEffectOpacity:
			config.cursorClickEffectOpacity ?? DEFAULT_CURSOR_CONFIG.clickEffectOpacity,
		clickEffectDurationMs:
			config.cursorClickEffectDurationMs ?? DEFAULT_CURSOR_CONFIG.clickEffectDurationMs,
		clickBounce: config.cursorClickBounce ?? DEFAULT_CURSOR_CONFIG.clickBounce,
		clickBounceDuration:
			config.cursorClickBounceDuration ?? DEFAULT_CURSOR_CONFIG.clickBounceDuration,
		perButtonClickEffects: config.cursorPerButtonClickEffects,
	};
	const effects = [1, 2, 3].map((button) => resolveRenderClickEffect(settings, button));
	const resolve = (button: number) => effects[button - 1] ?? effects[0];
	return (row: Float32Array, time: number, scale: number) => {
		const [left, top, width, height] = row;
		const motion = sampleMotion(samples, time, viewport, motionSettings);
		if (!motion) return;
		const state = getCursorVisualState(
			samples,
			time,
			settings.clickBounceDuration,
			settings.clickEffectDurationMs,
			config.cursorStyle,
			settings.clickBounce,
			settings.clickEffect,
			resolve,
			stableTypes,
		);
		const asset =
			atlas.entries.find((e) => e.cursorType === state.cursorType) ?? atlas.entries[0];
		const x = left + motion.x * width,
			y = top + motion.y * height;
		const h = size * scale * getCursorZoomCompensation(scale, config.cursorZoomScaling);
		const rotation = motion.rotation;
		const blur = computeDirectionalMotionBlur(
			{ x: motion.dx * width, y: motion.dy * height },
			config.cursorMotionBlur ?? 0,
			1 / 60,
			CURSOR_DIRECTIONAL_BLUR_STRENGTH,
		);
		const opacity = getCursorIdleOpacity(raw, time, idle);
		const cursorHeight =
			h *
			state.bounceScale *
			(atlas.heightScale ?? 1) *
			(atlas.style === "dot" ? opacity : 1);
		row.set(
			[
				x,
				y,
				cursorHeight * asset.aspectRatio,
				cursorHeight,
				asset.x,
				asset.y,
				asset.width,
				asset.height,
				asset.anchorX,
				asset.anchorY,
				blur.velocity.x,
				blur.velocity.y,
			],
			20,
		);
		row[44] = rotation;
		row[45] = opacity;
		const effect = resolve(state.clickButton);
		if (!state.clickSample || state.clickProgress <= 0 || effect.effect === "none") return;
		const cx = left + width * state.clickSample.cx;
		const cy = top + height * state.clickSample.cy;
		if (effect.effect === "water-ripple") {
			const wave = h * effect.scale;
			const radius = wave * 2.35 * (1 - state.clickProgress ** 1.5);
			row.set([cx, cy, radius, Math.max(1, wave * 0.8)], 40);
			row[46] =
				effect.opacity *
				state.clickProgress *
				Math.min(wave * 0.19, radius * 0.4) *
				row[45];
		} else {
			const { side, rect } = clicks.draw(state.clickButton, effect, state.clickProgress, h);
			row.set([cx - side / 2, cy - side / 2, side, side, ...rect], 32);
		}
	};
}

// Metal samples the masked frame with clamp-to-edge, including during blur.
// Only a square-cornered video covering every output pixel at every pose can
// hide both the wallpaper and the screen shadow for the entire export.
export function metalVideoCoversOutput(
	output: { width: number; height: number },
	mask: { x: number; y: number; width: number; height: number },
	radius: number,
	zoom?: NativeStaticLayoutZoomSample[],
) {
	if (
		radius !== 0 ||
		mask.x !== 0 ||
		mask.y !== 0 ||
		mask.width !== output.width ||
		mask.height !== output.height
	)
		return false;
	return (
		!zoom ||
		zoom.every(
			({ scale, x, y }) =>
				x <= 0 &&
				y <= 0 &&
				Math.fround(x) + Math.fround(mask.width * scale) >= output.width &&
				Math.fround(y) + Math.fround(mask.height * scale) >= output.height,
		)
	);
}

export function buildMetalFrames(
	config: VideoExporterConfig,
	mask: { x: number; y: number; width: number; height: number },
	zoom: NativeStaticLayoutZoomSample[] | undefined,
	atlas: NativeCursorAtlas | null,
	cursorSize: number,
	count: number,
	radius: number,
	shadow: number,
	sourceTimes?: Float64Array,
) {
	const frames = new Float32Array(count * METAL_FRAME_FLOATS);
	const clicks = clickAtlas();
	const raster = videoShadowRaster(
		mask.width,
		mask.height,
		radius,
		config.width,
		getVideoShadowStrength(shadow),
	);
	let metalShadow: string | undefined;
	if (raster) {
		const canvas = document.createElement("canvas");
		canvas.width = raster.width;
		canvas.height = raster.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Shadow texture unavailable");
		raster.paint(ctx);
		metalShadow = canvas.toDataURL("image/png");
	}
	const sample = atlas ? cursorSampler(config, atlas, clicks, cursorSize, mask) : null;
	const tuning = { ...DEFAULT_ZOOM_MOTION_BLUR_TUNING, ...config.zoomMotionBlurTuning };
	const webcam = config.webcam;
	const margin = scaleWebcamOverlayPixels(webcam?.margin ?? 24, config.width);
	const viewport = { containerWidth: config.width, containerHeight: config.height, margin };
	let previous: WebcamMotionLayout | undefined;
	let previousSourceTime = 0;
	for (let i = 0; i < count; i++) {
		const row = frames.subarray(i * METAL_FRAME_FLOATS, (i + 1) * METAL_FRAME_FLOATS);
		const seconds = sourceTimes?.[i] ?? i / config.frameRate;
		// Store whole and fractional seconds separately to keep sub-frame
		// precision on long recordings. During gaps hold the previous source
		// frame so neither decoder needs to seek through unused footage.
		if (sourceTimes) {
			if (seconds >= 0) previousSourceTime = seconds;
			row[52] = Math.floor(previousSourceTime);
			row[53] = previousSourceTime - row[52];
			row[54] = 1;
		}
		row[55] = webcam?.loop ? 1 : 0;
		if (seconds < 0) {
			previous = undefined;
			continue;
		}
		const time = seconds * 1000;
		const pose = zoom?.[i] ?? { scale: 1, x: 0, y: 0 };
		const { scale } = pose;
		row.set([
			mask.x * scale + pose.x,
			mask.y * scale + pose.y,
			mask.width * scale,
			mask.height * scale,
		]);
		row[9] = radius * scale;
		row[10] = raster ? scale : 0;
		if (i && zoom && config.zoomMotionBlur && config.frameRate >= 10) {
			const b = analyzeCameraStep({
				previousQuad: computeTransformQuad(mask, zoom[i].previousTransform ?? zoom[i - 1]),
				currentQuad: computeTransformQuad(mask, pose),
				stageSize: config,
				motionBlurAmount: config.zoomMotionBlur,
				motionBlurTuning: tuning,
				deltaSeconds: zoom[i].previousTransform ? 1 / 60 : 1 / config.frameRate,
			});
			row.set(
				[
					b.zoomCenter.x,
					b.zoomCenter.y,
					Math.min(1, b.zoomStrength),
					b.moveBlurVelocity.x,
					b.moveBlurVelocity.y,
				],
				4,
			);
		}
		if (webcam?.enabled && isWebcamVisibleAtTime(webcam, time, (i * 1000) / config.frameRate)) {
			const shape = webcam.shape ?? "squircle";
			const { width, height } = getWebcamOverlayDimensionsPx({
				...viewport,
				shape,
				widthPercent: webcam.width ?? webcam.size ?? 50,
				heightPercent: webcam.height ?? webcam.size ?? 50,
				zoomScale: scale,
				reactToZoom: webcam.reactToZoom ?? true,
			});
			const { x, y } = getWebcamOverlayPosition({
				...viewport,
				width,
				height,
				positionPreset: webcam.positionPreset ?? webcam.corner,
				positionX: webcam.positionX ?? 1,
				positionY: webcam.positionY ?? 1,
				legacyCorner: webcam.corner,
			});
			row.set(
				[
					x,
					y,
					width,
					height,
					getWebcamCornerRadiusPx(webcam.roundness ?? 20, width, height, shape),
					getWebcamShapeExponent(shape),
					getWebcamEdgeFeatherPixels(webcam.previewFrame, config.width),
					(getWebcamShadowStrength(webcam.shadow ?? 0) * Math.min(width, height)) / 200,
				],
				12,
			);
			row[47] = webcam.mirror ? 1 : 0;
			const current = { x, y, width, height, radius: row[16] };
			if (previous) {
				const samples = getWebcamMotionSamples(
					previous,
					current,
					1000 / config.frameRate,
					config.zoomMotionBlur ?? 0,
				);
				const end = samples[samples.length - 1];
				if (end) {
					row[11] = end.radius;
					row.set([end.x, end.y, end.width, end.height], 48);
				}
			}
			previous = current;
		} else previous = undefined;
		sample?.(row, time, scale);
	}
	return {
		metalFrames: frames,
		metalClicks: clicks.dataUrl,
		metalShadow,
		metalShadowPadding: raster?.padding,
	};
}
