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
 * Turn overlay strokes into recording-relative strokes. A stroke that is still
 * visible when the overlay closes is removed at `closeAtMs`.
 */
export function convertOverlayStrokes(raw: unknown, context: ConversionContext): DrawingStroke[] {
	if (!Array.isArray(raw)) return [];
	const { displayOrigin, displaySize, normalizePoint, toElapsedMs, closeAtMs } = context;

	// Stroke width is measured across the recorded frame, which can be a window or
	// an area smaller than the display, so measure it at the middle of the display.
	const middle = {
		x: displayOrigin.x + displaySize.width / 2,
		y: displayOrigin.y + displaySize.height / 2,
	};
	const widthProbe = Math.max(1, displaySize.width / 100);
	const probeRatio =
		(normalizePoint({ x: middle.x + widthProbe, y: middle.y }).cx - normalizePoint(middle).cx) /
		widthProbe;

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
