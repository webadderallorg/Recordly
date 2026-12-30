import { useTimelineContext } from "dnd-timeline";
import { getRegionDisplaySpan } from "../../core/clipPresentation";
import { useTimelinePresentation } from "../../core/TimelinePresentation";

interface MistakeCutMarkersProps {
	spans: { startMs: number; endMs: number }[];
}

/** Shades footage suggested for removal by mistake markers placed while recording. */
export default function MistakeCutMarkers({ spans }: MistakeCutMarkersProps) {
	const { sidebarWidth, range, valueToPixels } = useTimelineContext();
	const { clips } = useTimelinePresentation();

	return (
		<>
			{spans.map((span) => {
				const display = getRegionDisplaySpan(
					{ start: span.startMs, end: span.endMs },
					clips,
				);
				const start = Math.max(display.start, range.start);
				const end = Math.min(display.end, range.end);
				if (end <= start) return null;
				return (
					<div
						key={`${span.startMs}-${span.endMs}`}
						data-testid="mistake-cut-marker"
						className="pointer-events-none absolute top-0 bottom-0 z-[35] border-e-2 border-red-500 bg-red-500/15"
						style={{
							left: `${sidebarWidth + valueToPixels(start - range.start)}px`,
							width: `${Math.max(1, valueToPixels(end - start))}px`,
						}}
					/>
				);
			})}
		</>
	);
}
