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
	/** Maps a screen point to 0-1 coordinates of the recorded frame. */
	normalizePoint: (point: { x: number; y: number }) => { cx: number; cy: number };
	/** Maps a wall-clock time to milliseconds since the recording started. */
	toElapsedMs: (atMs: number) => number;
	/** Wall-clock time used to close strokes that are still on screen. */
	closeAtMs: number;
}

/**
 * Normalized frame width per display pixel. The recorded frame can be a window or
 * an area smaller than the display and the mapping clamps outside it, so probe
 * across the display until both ends land strictly inside the frame.
 */
function measureHorizontalScale({ displayOrigin, displaySize, normalizePoint }: ConversionContext) {
	const probe = Math.max(1, displaySize.width / 100);
	const y = displayOrigin.y + displaySize.height / 2;
	for (let step = 1; step < 20; step += 1) {
		const x = displayOrigin.x + (displaySize.width * step) / 20;
		const from = normalizePoint({ x, y }).cx;
		const to = normalizePoint({ x: x + probe, y }).cx;
		if (from > 0 && to < 1 && to > from) return (to - from) / probe;
	}
	return 1 / displaySize.width;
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
