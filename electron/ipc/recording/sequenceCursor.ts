import type { CursorTelemetryPoint } from "../types";

type Size = { width: number; height: number };

/** Map sorted source samples into a letterboxed clip on the combined media clock. */
export function appendSequenceCursor(
	output: CursorTelemetryPoint[],
	points: readonly CursorTelemetryPoint[],
	source: Size,
	format: Size,
	startMs: number,
	endMs: number,
) {
	const mapPoint = sequencePointMapper(source, format, startMs);
	const duration = endMs - startMs;
	// Without explicit transitions the renderer holds the first and last positions
	// indefinitely. Give legacy recordings their own visible interval.
	const legacy = !points.some(
		(p) =>
			p.timeMs < duration &&
			!p.shortcut &&
			p.interactionType !== "manual-zoom" &&
			p.cursorVisible !== undefined,
	);
	let last: CursorTelemetryPoint | undefined;
	for (const point of points) {
		if (point.timeMs >= duration) break;
		const mapped = mapPoint(point);
		if (!point.shortcut && point.interactionType !== "manual-zoom") {
			if (!last && legacy) {
				output.push({ timeMs: startMs, cx: mapped.cx, cy: mapped.cy, cursorVisible: true });
			}
			last = mapped;
		}
		output.push(mapped);
	}
	if (last) {
		output.push({ timeMs: endMs, cx: last.cx, cy: last.cy, cursorVisible: false });
	}
}

/** Apply the same letterbox and time offset to every source-side event. */
export function sequencePointMapper(source: Size, format: Size, startMs: number) {
	const scale = Math.min(format.width / source.width, format.height / source.height);
	const width = source.width * scale;
	const height = source.height * scale;
	return <T extends { timeMs: number; cx: number; cy: number }>(point: T) => ({
		...point,
		timeMs: startMs + point.timeMs,
		cx: (point.cx * width + (format.width - width) / 2) / format.width,
		cy: (point.cy * height + (format.height - height) / 2) / format.height,
	});
}
