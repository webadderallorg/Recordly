import { type DrawingStroke, normalizeDrawingStrokes } from "../../../src/shared/drawingStrokes";

/** A stroke as the draw-mode page records it: display pixels and wall-clock times. */
export interface OverlayStroke {
	tool: string;
	color: string;
	width: number;
	points: Array<[number, number]>;
	pointTimes?: number[];
	startAt: number;
	endAt: number;
	removedAt: number | null;
}

interface ConversionContext {
	/** Top-left corner of the display the overlay covered, in screen coordinates. */
	displayOrigin: { x: number; y: number };
	displaySize: { width: number; height: number };
	/** Maps a screen point to frame-relative coordinates without clipping. */
	normalizePoint: (point: { x: number; y: number }) => { cx: number; cy: number } | null;
	/** Maps a wall-clock time to milliseconds since the recording started. */
	toElapsedMs: (atMs: number) => number;
	/** Wall-clock time used to close strokes that are still on screen. */
	closeAtMs: number;
}

export interface ProjectedStroke {
	points: DrawingStroke["points"];
	width: number;
	paddingX: number;
	paddingY: number;
}

function projectBrush(
	stroke: Partial<OverlayStroke>,
	{ displayOrigin, displaySize, normalizePoint }: ConversionContext,
): ProjectedStroke | null {
	// Measure spans rather than single pixels to limit DPI rounding error.
	const dx = Math.max(1, displaySize.width / 2);
	const dy = Math.max(1, displaySize.height / 2);
	const origin = normalizePoint(displayOrigin);
	const horizontal = normalizePoint({ x: displayOrigin.x + dx, y: displayOrigin.y });
	const vertical = normalizePoint({ x: displayOrigin.x, y: displayOrigin.y + dy });
	if (!origin || !horizontal || !vertical) return null;
	const xScale = Math.abs(horizontal.cx - origin.cx) / dx;
	const yScale = Math.abs(vertical.cy - origin.cy) / dy;
	const width = Number(stroke.width);
	// Conservatively include the round cap, shadow and arrowhead before rejecting
	// wholly unrelated marks. The canvas performs exact clipping.
	const extent = width * 4 + (stroke.tool === "arrow" ? Math.max(10, width * 4) : 0);
	return {
		points: [],
		width: width * xScale,
		paddingX: extent * xScale,
		paddingY: extent * yScale,
	};
}

/**
 * Turn overlay strokes into recording-relative strokes. A stroke that is still
 * visible when the overlay closes is removed at `closeAtMs`.
 */
export function convertOverlayStrokes(
	raw: unknown,
	context: ConversionContext,
	history: ProjectedStroke[] = [],
): DrawingStroke[] {
	if (!Array.isArray(raw)) return [];
	const { displayOrigin, normalizePoint, toElapsedMs, closeAtMs } = context;

	const converted = raw.flatMap((entry, index) => {
		const stroke = entry as Partial<OverlayStroke> | null;
		if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return [];
		const startAt = Number(stroke.startAt);
		const endAt = Number(stroke.endAt);
		if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) return [];
		// The page only appends strokes and points, even on undo. Index the
		// original arrays before filtering or resampling so old points stay put
		// when the captured window moves or resizes between snapshots.
		if (!history[index]) {
			const brush = projectBrush(stroke, context);
			if (!brush) return [];
			history[index] = brush;
		}
		const { points, width, paddingX, paddingY } = history[index];
		for (let i = points.length; i < stroke.points.length; i++) {
			const [x, y] = stroke.points[i];
			const point = normalizePoint({ x: displayOrigin.x + x, y: displayOrigin.y + y });
			// Retry the unprojected suffix on the next snapshot after a failed bounds refresh.
			if (!point) break;
			points.push([point.cx, point.cy]);
		}
		if (
			points.every(([x]) => x < -paddingX) ||
			points.every(([x]) => x > 1 + paddingX) ||
			points.every(([, y]) => y < -paddingY) ||
			points.every(([, y]) => y > 1 + paddingY)
		)
			return [];
		const removedAt =
			typeof stroke.removedAt === "number" && Number.isFinite(stroke.removedAt)
				? stroke.removedAt
				: closeAtMs;
		return [
			{
				tool: stroke.tool,
				color: stroke.color,
				width,
				points,
				pointTimesMs: Array.isArray(stroke.pointTimes)
					? stroke.pointTimes.map((at) => toElapsedMs(at))
					: undefined,
				startMs: toElapsedMs(startAt),
				endMs: toElapsedMs(endAt),
				removedMs: toElapsedMs(removedAt),
			},
		];
	});
	return normalizeDrawingStrokes(converted);
}
