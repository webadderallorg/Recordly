import { useTimelineContext } from "dnd-timeline";
import { CLIP_SEAM_GAP_PX, getPlayheadDisplayTime } from "../../core/clipPresentation";
import { useTimelinePresentation } from "../../core/TimelinePresentation";
import { calculateAxisScale, formatTimeLabel } from "../../core/time";
import { TIMELINE_AXIS_HEIGHT_PX } from "../../timelineLayout";

const RULER_BAND_HEIGHT_PX = 24;

export default function TimelineRuler({ videoDurationMs }: { videoDurationMs: number }) {
	const { direction, range, sidebarWidth, valueToPixels, pixelsToValue } = useTimelineContext();
	const { clips } = useTimelinePresentation();
	const sideProperty = direction === "rtl" ? "right" : "left";
	const inlinePadding = "var(--timeline-inline-padding, 0px)";
	const visibleMs = range.end - range.start;
	const widthPx = valueToPixels(visibleMs);
	const { intervalMs } = calculateAxisScale(visibleMs, widthPx);
	// A nearby tick can move into view when the adjoining clip is inset at a seam.
	const seamInsetMs = clips.length > 1 ? pixelsToValue(CLIP_SEAM_GAP_PX / 2) : 0;
	const firstTick = Math.ceil(Math.max(0, range.start - seamInsetMs) / intervalMs);
	const lastTick = Math.floor(Math.min(videoDurationMs, range.end + seamInsetMs) / intervalMs);
	const tickCount =
		videoDurationMs > 0 && widthPx > 0 ? Math.max(0, lastTick - firstTick + 1) : 0;

	return (
		<div
			aria-hidden="true"
			className="sticky top-0 z-20 shrink-0 bg-editor-bg"
			style={{
				height: RULER_BAND_HEIGHT_PX,
				marginBlockEnd: TIMELINE_AXIS_HEIGHT_PX - RULER_BAND_HEIGHT_PX,
				marginInline: `calc(-1 * ${inlinePadding})`,
				paddingInline: inlinePadding,
			}}
		>
			<div
				data-testid="timeline-ruler"
				className="timeline-ruler pointer-events-none relative h-full opacity-0 motion-safe:[transition:opacity_var(--ui-feedback),translate_var(--ui-spring,250ms_ease-out)] pointer-fine:group-hover/timeline:opacity-100 motion-safe:translate-y-0.5 motion-safe:pointer-fine:group-hover/timeline:translate-y-0"
				style={{ marginInlineStart: sidebarWidth }}
			>
				{Array.from({ length: tickCount }, (_, index) => {
					const timeMs = (firstTick + index) * intervalMs;
					const offsetPx = valueToPixels(
						getPlayheadDisplayTime(timeMs, clips) - range.start,
					);
					if (offsetPx < 0 || offsetPx > widthPx) return null;
					const label = formatTimeLabel(timeMs, intervalMs);
					// Translate percentages measure the label's own width, including punctuation.
					const labelShift = `clamp(calc(-${offsetPx}px - ${inlinePadding}), -50%, calc(${widthPx - offsetPx}px + ${inlinePadding} - 100%))`;
					const labelTranslate =
						direction === "rtl" ? `calc(-1 * ${labelShift})` : labelShift;

					return (
						<div
							key={timeMs}
							className="absolute inset-x-0 top-1 whitespace-nowrap text-[10px] leading-3 font-medium tabular-nums text-muted-foreground"
						>
							<span
								className="absolute top-0 size-1 -translate-x-1/2 rounded-full bg-foreground/35 rtl:translate-x-1/2"
								style={{ [sideProperty]: offsetPx }}
							/>
							<div
								className="absolute top-1.5 h-3 overflow-x-clip"
								style={{ insetInline: `calc(-1 * ${inlinePadding})` }}
							>
								<bdi
									dir="ltr"
									className="absolute top-0"
									style={{
										[sideProperty]: `calc(${offsetPx}px + ${inlinePadding})`,
										translate: labelTranslate,
									}}
								>
									{label}
								</bdi>
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}
