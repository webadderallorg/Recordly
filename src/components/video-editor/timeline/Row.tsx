import type { RowDefinition } from "dnd-timeline";
import { useRow } from "dnd-timeline";
import { cn } from "@/lib/utils";
import { TIMELINE_CLIP_ROW_HEIGHT_PX, TIMELINE_ROW_MIN_HEIGHT_PX } from "./timelineLayout";

const OVERLAY_HEIGHT = 20;

interface RowProps extends RowDefinition {
	embedded?: boolean;
	caption?: boolean;
	compact?: boolean;
	enteringTrack?: boolean;
	children: React.ReactNode;
	label?: string;
	hint?: string;
	isEmpty?: boolean;
	labelColor?: string;
	onBlockHover: (rowId: string) => void;
	onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
	onMouseMove?: React.MouseEventHandler<HTMLDivElement>;
	onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
	onMouseDown?: React.MouseEventHandler<HTMLDivElement>;
	onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
	onClick?: React.MouseEventHandler<HTMLDivElement>;
}

export default function Row({
	id,
	embedded = false,
	caption = false,
	compact = true,
	enteringTrack = false,
	children,
	label,
	hint,
	isEmpty,
	labelColor = "#666",
	onBlockHover,
	onMouseEnter,
	onMouseMove,
	onMouseLeave,
	onMouseDown,
	onPointerDown,
	onClick,
}: RowProps) {
	const { setNodeRef, rowWrapperStyle, rowStyle } = useRow({ id });
	const trackHeight = compact ? TIMELINE_ROW_MIN_HEIGHT_PX : TIMELINE_CLIP_ROW_HEIGHT_PX;

	return (
		<div
			data-timeline-row={id}
			data-timeline-row-expanded={!compact}
			onPointerOverCapture={(event) => {
				if (event.buttons || event.pointerType === "touch") return;
				if (
					event.target instanceof Element &&
					(event.target.closest("[data-timeline-item]") ||
						(caption && compact && event.target.closest("[data-caption-add-target]")))
				) {
					onBlockHover(String(id));
				}
			}}
			className={cn(
				"bg-transparent relative",
				caption ? "motion-safe:[transition:top_var(--ui-spring)]" : "motion-height",
				// Grow a new track as the existing tracks give up space.
				enteringTrack && "motion-safe:starting:h-0!",
			)}
			style={{
				...rowWrapperStyle,
				...(embedded || caption
					? {
							position: "absolute" as const,
							insetInline: 0,
							...(caption
								? { top: trackHeight - OVERLAY_HEIGHT - 8 }
								: { bottom: 7 }),
							zIndex: 15,
							pointerEvents: "none" as const,
						}
					: {}),
				marginBottom: 2,
				flexGrow: 0,
				flexShrink: 0,
				height: embedded || caption ? OVERLAY_HEIGHT : trackHeight,
			}}
		>
			{label && (
				<div
					className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[9px] font-semibold uppercase tracking-widest z-20 pointer-events-none select-none"
					style={{ color: labelColor, writingMode: "horizontal-tb" }}
				>
					{label}
				</div>
			)}
			{isEmpty && hint && (
				<div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none z-10">
					<span className="text-[11px] text-foreground/15 font-medium">{hint}</span>
				</div>
			)}
			<div
				ref={setNodeRef}
				className="relative min-w-0 self-stretch"
				style={rowStyle}
				onMouseEnter={onMouseEnter}
				onMouseMove={onMouseMove}
				onMouseLeave={onMouseLeave}
				onMouseDown={onMouseDown}
				onPointerDown={onPointerDown}
				onClick={onClick}
			>
				{children}
			</div>
		</div>
	);
}
