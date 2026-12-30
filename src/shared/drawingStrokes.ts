export const DRAWING_TOOLS = [
	"pen",
	"highlighter",
	"line",
	"arrow",
	"rectangle",
	"ellipse",
] as const;
export type DrawingTool = (typeof DRAWING_TOOLS)[number];

/**
 * One mark drawn with the live drawing overlay.
 *
 * Points are fractions of the recorded frame, possibly outside it and `width` is a fraction of
 * the frame width, so a stroke scales with any export size. Times are
 * milliseconds. `removedMs` is when an undo, clear or leaving draw mode took it
 * off the screen; a stroke without it stays visible to the end of its region.
 */
export interface DrawingStroke {
	tool: DrawingTool;
	color: string;
	width: number;
	points: Array<[number, number]>;
	startMs: number;
	endMs: number;
	removedMs?: number;
}

export const MAX_DRAWING_STROKES = 2000;
export const MAX_POINTS_PER_STROKE = 4000;
const MIN_STROKE_WIDTH = 0.0005;
const MAX_STROKE_WIDTH = 0.08;
// Bound untrusted coordinates while allowing paths across a small captured area.
// Both renderers clip the actual path, including curves and shapes, on canvas.
const MAX_OVERSCAN = 32;
export const DEFAULT_DRAWING_COLOR = "#ff3b30";

const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function finiteOr(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function isDrawingTool(value: unknown): value is DrawingTool {
	return typeof value === "string" && (DRAWING_TOOLS as readonly string[]).includes(value);
}

/** Evenly thin a long path, keeping both endpoints, instead of cutting off its tail. */
function resamplePoints(points: Array<[number, number]>, limit: number) {
	if (points.length <= limit) return points;
	const last = points.length - 1;
	return Array.from(
		{ length: limit },
		(_, index) => points[Math.round((index * last) / (limit - 1))],
	);
}

/** Clean untrusted stroke data from a sidecar file or project into render-safe strokes. */
export function normalizeDrawingStrokes(raw: unknown): DrawingStroke[] {
	if (!Array.isArray(raw)) return [];
	const strokes: DrawingStroke[] = [];
	for (const entry of raw) {
		if (strokes.length >= MAX_DRAWING_STROKES) break;
		if (!entry || typeof entry !== "object") continue;
		const candidate = entry as Partial<DrawingStroke>;
		if (!isDrawingTool(candidate.tool) || !Array.isArray(candidate.points)) continue;

		let points: Array<[number, number]> = [];
		for (const point of candidate.points) {
			if (!Array.isArray(point) || point.length < 2) continue;
			const x = finiteOr(point[0], Number.NaN);
			const y = finiteOr(point[1], Number.NaN);
			if (Number.isNaN(x) || Number.isNaN(y)) continue;
			points.push([
				clamp(x, -MAX_OVERSCAN, 1 + MAX_OVERSCAN),
				clamp(y, -MAX_OVERSCAN, 1 + MAX_OVERSCAN),
			]);
		}
		if (
			points.every(([x]) => x < 0) ||
			points.every(([x]) => x > 1) ||
			points.every(([, y]) => y < 0) ||
			points.every(([, y]) => y > 1)
		)
			continue;
		points = resamplePoints(points, MAX_POINTS_PER_STROKE);

		const startMs = Math.max(0, finiteOr(candidate.startMs, 0));
		const endMs = Math.max(startMs, finiteOr(candidate.endMs, startMs));
		const stroke: DrawingStroke = {
			tool: candidate.tool,
			color:
				typeof candidate.color === "string" && COLOR_PATTERN.test(candidate.color)
					? candidate.color.toLowerCase()
					: DEFAULT_DRAWING_COLOR,
			width: clamp(finiteOr(candidate.width, 0.004), MIN_STROKE_WIDTH, MAX_STROKE_WIDTH),
			points,
			startMs,
			endMs,
		};
		if (typeof candidate.removedMs === "number" && Number.isFinite(candidate.removedMs)) {
			stroke.removedMs = Math.max(endMs, candidate.removedMs);
		}
		strokes.push(stroke);
	}
	return strokes.sort((a, b) => a.startMs - b.startMs);
}

export interface DrawingBoard {
	startMs: number;
	endMs: number;
	strokes: DrawingStroke[];
}

/**
 * Group strokes into boards: a new board starts once everything drawn so far
 * has been removed. Each board becomes one annotation on the timeline. Strokes
 * keep their times relative to the board start.
 */
export function groupStrokesIntoBoards(strokes: DrawingStroke[], totalMs: number): DrawingBoard[] {
	const sorted = [...strokes]
		.filter((stroke) => stroke.startMs < totalMs)
		.sort((a, b) => a.startMs - b.startMs);
	const groups: DrawingStroke[][] = [];
	let groupEndMs = Number.NEGATIVE_INFINITY;
	for (const stroke of sorted) {
		const current = groups[groups.length - 1];
		if (!current || stroke.startMs >= groupEndMs) {
			groups.push([stroke]);
			groupEndMs = stroke.removedMs ?? Number.POSITIVE_INFINITY;
			continue;
		}
		current.push(stroke);
		groupEndMs = Math.max(groupEndMs, stroke.removedMs ?? Number.POSITIVE_INFINITY);
	}

	return groups.map((group) => {
		const startMs = group[0].startMs;
		const lastRemovedMs = Math.max(...group.map((stroke) => stroke.removedMs ?? totalMs));
		const endMs = Math.min(totalMs, Math.max(lastRemovedMs, ...group.map((s) => s.endMs)));
		return {
			startMs,
			endMs,
			strokes: group.map((stroke) => ({
				...stroke,
				startMs: stroke.startMs - startMs,
				endMs: stroke.endMs - startMs,
				...(stroke.removedMs === undefined
					? {}
					: { removedMs: stroke.removedMs - startMs }),
			})),
		};
	});
}
