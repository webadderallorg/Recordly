import { drawSquircleOnCanvas } from "@/lib/geometry/squircle";
import {
	getShadowFilterPadding,
	VIDEO_SHADOW_LAYER_PROFILES,
	VIDEO_SHADOW_REFERENCE_WIDTH,
} from "./shadowProfile";

// Metal snapshots the full-resolution shadow before applying the camera transform.
export function videoShadowRaster(
	width: number,
	height: number,
	radius: number,
	viewportWidth: number,
	strength: number,
) {
	if (width <= 0 || height <= 0 || strength <= 0) return null;
	const scale = Math.max(1, viewportWidth) / VIDEO_SHADOW_REFERENCE_WIDTH;
	const passes = VIDEO_SHADOW_LAYER_PROFILES
		.map((profile) => ({
			offsetY: profile.offsetScale * scale * strength,
			alpha: Math.min(1, profile.alphaScale * strength),
			blur: Math.max(0, profile.blurScale * scale * strength),
		}))
		.filter((pass) => pass.alpha > 0);
	if (!passes.length) return null;
	const padding = Math.max(
		...passes.map((pass) => getShadowFilterPadding(pass.blur, pass.offsetY)),
	);
	return {
		width: Math.ceil(width + 2 * padding),
		height: Math.ceil(height + 2 * padding),
		padding,
		paint(ctx: CanvasRenderingContext2D) {
			ctx.clearRect(0, 0, Math.ceil(width + 2 * padding), Math.ceil(height + 2 * padding));
			ctx.save();
			for (const pass of passes) {
				ctx.filter = pass.blur > 0 ? `blur(${pass.blur}px)` : "none";
				ctx.fillStyle = `rgba(0, 0, 0, ${pass.alpha})`;
				drawSquircleOnCanvas(ctx, {
					x: padding,
					y: padding + pass.offsetY,
					width,
					height,
					radius,
				});
				ctx.fill();
			}
			ctx.restore();
		},
	};
}
