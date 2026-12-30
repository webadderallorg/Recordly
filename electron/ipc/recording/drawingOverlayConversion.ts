import { type DrawingStroke, normalizeDrawingStrokes } from "../../../src/shared/drawingStrokes";

/** A stroke as the draw-mode page records it: display pixels and wall-clock times. */
export interface OverlayStroke {
	tool: string;
	color: string;
	width: number;
	points: Array<[number, number]>;
	startAt: number;
	endAt: number;
	removedAt: number | null;
}

interface ConversionContext {
	/** Top-left corner of the display the overlay covered, in screen coordinates. */
	displayOrigin: { x: number; y: number };
	displaySize: { width: number; height: number };
	/** Maps a screen point to frame-relative coordinates without clipping. */
	normalizePoint: (point: { x: number; y: number }) => { cx: number; cy: number };
	/** Maps a wall-clock time to milliseconds since the recording started. */
	toElapsedMs: (atMs: number) => number;
	/** Wall-clock time used to close strokes that are still on screen. */
	closeAtMs: number;
}

// Sample a horizontal span instead of one pixel to reduce DPI rounding errors.
function measureHorizontalScale({ displayOrigin, displaySize, normalizePoint }: ConversionContext) {
	const span = Math.max(1, displaySize.width / 2);
	const from = normalizePoint(displayOrigin).cx;
	const to = normalizePoint({ x: displayOrigin.x + span, y: displayOrigin.y }).cx;
	return (to - from) / span;
}

/**
 * Turn overlay strokes into recording-relative strokes. A stroke that is still
 * visible when the overlay closes is removed at `closeAtMs`.
 */
export function convertOverlayStrokes(raw: unknown, context: ConversionContext): DrawingStroke[] {
	if (!Array.isArray(raw)) return [];
	const { displayOrigin, normalizePoint, toElapsedMs, closeAtMs } = context;

	const probeRatio = measureHorizontalScale(context);

	const converted = raw.flatMap((entry) => {
		const stroke = entry as Partial<OverlayStroke> | null;
		if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return [];
		const startAt = Number(stroke.startAt);
		const endAt = Number(stroke.endAt);
		if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) return [];
		const removedAt =
			typeof stroke.removedAt === "number" && Number.isFinite(stroke.removedAt)
				? stroke.removedAt
				: closeAtMs;
		return [
			{
				tool: stroke.tool,
				color: stroke.color,
				width: Math.abs(Number(stroke.width) * probeRatio),
				points: stroke.points.map(([x, y]) => {
					const { cx, cy } = normalizePoint({
						x: displayOrigin.x + x,
						y: displayOrigin.y + y,
					});
					return [cx, cy] as [number, number];
				}),
				startMs: toElapsedMs(startAt),
				endMs: toElapsedMs(endAt),
				removedMs: toElapsedMs(removedAt),
			},
		];
	});
	return normalizeDrawingStrokes(converted);
}
