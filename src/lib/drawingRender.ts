import type { CropRegion } from "@/components/video-editor/types";
import type { DrawingStroke } from "@/shared/drawingStrokes";

type DrawingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const HIGHLIGHTER_ALPHA = 0.4;
const ARROW_HEAD_ANGLE = Math.PI / 7;

function smoothPath(ctx: DrawingContext, points: Array<[number, number]>) {
	ctx.beginPath();
	ctx.moveTo(points[0][0], points[0][1]);
	if (points.length === 1) {
		ctx.lineTo(points[0][0] + 0.01, points[0][1]);
		return;
	}
	for (let index = 1; index < points.length - 1; index += 1) {
		const midX = (points[index][0] + points[index + 1][0]) / 2;
		const midY = (points[index][1] + points[index + 1][1]) / 2;
		ctx.quadraticCurveTo(points[index][0], points[index][1], midX, midY);
	}
	const last = points[points.length - 1];
	ctx.lineTo(last[0], last[1]);
}

function pointsAtTime(stroke: DrawingStroke, timeMs: number): Array<[number, number]> {
	const { points, pointTimesMs } = stroke;
	if (pointTimesMs?.length === points.length) {
		if (timeMs >= stroke.endMs) return points;
		const next = pointTimesMs.findIndex((time) => time > timeMs);
		return next < 0 ? points : points.slice(0, next);
	}
	// Older recordings only have the stroke's start and end.
	const duration = stroke.endMs - stroke.startMs;
	const progress = duration > 0 ? Math.min(1, (timeMs - stroke.startMs) / duration) : 1;
	if (progress >= 1 || points.length < 2) return points;
	if (stroke.tool === "pen" || stroke.tool === "highlighter") {
		const count = Math.max(1, Math.ceil(points.length * progress));
		return points.slice(0, count);
	}
	// Shapes grow from where they were started toward where they ended.
	const [start, end] = [points[0], points[points.length - 1]];
	return [
		start,
		[start[0] + (end[0] - start[0]) * progress, start[1] + (end[1] - start[1]) * progress],
	];
}

function drawArrowHead(
	ctx: DrawingContext,
	from: [number, number],
	to: [number, number],
	lineWidth: number,
) {
	const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
	const length = Math.max(lineWidth * 4, 10);
	ctx.beginPath();
	ctx.moveTo(to[0], to[1]);
	ctx.lineTo(
		to[0] - length * Math.cos(angle - ARROW_HEAD_ANGLE),
		to[1] - length * Math.sin(angle - ARROW_HEAD_ANGLE),
	);
	ctx.moveTo(to[0], to[1]);
	ctx.lineTo(
		to[0] - length * Math.cos(angle + ARROW_HEAD_ANGLE),
		to[1] - length * Math.sin(angle + ARROW_HEAD_ANGLE),
	);
	ctx.stroke();
}

function drawStroke(
	ctx: DrawingContext,
	stroke: DrawingStroke,
	width: number,
	height: number,
	timeMs: number,
	crop?: CropRegion,
) {
	const visible = pointsAtTime(stroke, timeMs);
	if (!visible.length) return;
	const pixels = visible.map(
		([x, y]) =>
			[(x - (crop?.x ?? 0)) * width, (y - (crop?.y ?? 0)) * height] as [number, number],
	);
	const lineWidth = Math.max(1, stroke.width * width);
	const highlighter = stroke.tool === "highlighter";

	ctx.save();
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.lineWidth = lineWidth;
	ctx.strokeStyle = stroke.color;
	ctx.globalAlpha *= highlighter ? HIGHLIGHTER_ALPHA : 1;
	if (!highlighter) {
		ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
		ctx.shadowBlur = lineWidth * 1.4;
		ctx.shadowOffsetY = lineWidth * 0.25;
	}

	if (stroke.tool === "pen" || highlighter) {
		smoothPath(ctx, pixels);
		ctx.stroke();
	} else if (pixels.length >= 2) {
		const start = pixels[0];
		const end = pixels[pixels.length - 1];
		if (stroke.tool === "line" || stroke.tool === "arrow") {
			ctx.beginPath();
			ctx.moveTo(start[0], start[1]);
			ctx.lineTo(end[0], end[1]);
			ctx.stroke();
			if (stroke.tool === "arrow") drawArrowHead(ctx, start, end, lineWidth);
		} else if (stroke.tool === "rectangle") {
			ctx.beginPath();
			ctx.rect(
				Math.min(start[0], end[0]),
				Math.min(start[1], end[1]),
				Math.abs(end[0] - start[0]),
				Math.abs(end[1] - start[1]),
			);
			ctx.stroke();
		} else {
			ctx.beginPath();
			ctx.ellipse(
				(start[0] + end[0]) / 2,
				(start[1] + end[1]) / 2,
				Math.max(0.5, Math.abs(end[0] - start[0]) / 2),
				Math.max(0.5, Math.abs(end[1] - start[1]) / 2),
				0,
				0,
				Math.PI * 2,
			);
			ctx.stroke();
		}
	}
	ctx.restore();
}

/**
 * Draw the strokes visible at `timeMs` (relative to the same origin as the
 * stroke times). Strokes reveal as they were drawn and disappear when removed.
 */
export function drawDrawingStrokes(
	ctx: DrawingContext,
	strokes: DrawingStroke[],
	width: number,
	height: number,
	timeMs: number,
	crop?: CropRegion,
) {
	// Points and brush widths are normalized to the uncropped recording.
	const sourceWidth = width / (crop?.width ?? 1);
	const sourceHeight = height / (crop?.height ?? 1);
	if (
		!Number.isFinite(sourceWidth) ||
		!Number.isFinite(sourceHeight) ||
		sourceWidth <= 0 ||
		sourceHeight <= 0
	)
		return;
	ctx.save();
	// Preview and export share the annotation bounds, so round caps never spill outside them.
	ctx.beginPath();
	ctx.rect(0, 0, width, height);
	ctx.clip();
	for (const stroke of strokes) {
		if (timeMs < stroke.startMs) continue;
		if (stroke.removedMs !== undefined && timeMs >= stroke.removedMs) continue;
		drawStroke(ctx, stroke, sourceWidth, sourceHeight, timeMs, crop);
	}
	ctx.restore();
}
