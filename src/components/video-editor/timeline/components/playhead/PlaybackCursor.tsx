import { useTimelineContext } from "dnd-timeline";
import { type RefObject, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import {
	type ClipPresentation,
	getPlayheadDisplayTime,
	getTimeAtClipSeam,
} from "../../core/clipPresentation";
import { formatPlayheadTime } from "../../core/time";

const PLAYHEAD_HANDLE_WIDTH_PX = 16;
const PLAYHEAD_PILL_WIDTH_PX = 68;

function ghostHeadDrop(distance: number) {
	// The heads' radii add up to one diameter. Round the two ends of the
	// clearance arc with a small circle tangent to both the arc and the ruler.
	const clearance = PLAYHEAD_HANDLE_WIDTH_PX + 3;
	const radius = 8;
	const centerDistance = clearance + radius;
	const start = Math.sqrt(centerDistance ** 2 - radius ** 2);
	if (distance >= start) return 0;
	if (distance > (start * clearance) / centerDistance) {
		return radius - Math.sqrt(radius ** 2 - (start - distance) ** 2);
	}
	return Math.sqrt(clearance ** 2 - distance ** 2);
}

interface PlaybackCursorProps {
	ghostOffset?: number;
	clips: ClipPresentation[];
	currentTimeMs: number;
	videoDurationMs: number;
	onSeek?: (time: number) => void;
	timelineRef: RefObject<HTMLDivElement | null>;
	keyframes?: { id: string; time: number }[];
	isLoading?: boolean;
}

export default function PlaybackCursor({
	ghostOffset,
	clips,
	currentTimeMs,
	videoDurationMs,
	onSeek,
	timelineRef,
	keyframes = [],
	isLoading = false,
}: PlaybackCursorProps) {
	const { sidebarWidth, direction, range, valueToPixels, pixelsToValue } = useTimelineContext();
	const sideProperty = direction === "rtl" ? "right" : "left";
	const [isDragging, setIsDragging] = useState(false);
	const [isFocused, setIsFocused] = useState(false);
	const [isHovered, setIsHovered] = useState(false);

	useEffect(() => {
		if (!isDragging) return;

		const handleMouseMove = (e: MouseEvent) => {
			if (!timelineRef.current || !onSeek) return;
			const rect = timelineRef.current.getBoundingClientRect();
			const clickX =
				direction === "rtl"
					? rect.right - sidebarWidth - e.clientX
					: e.clientX - rect.left - sidebarWidth;
			const relativeMs = pixelsToValue(clickX);
			let absoluteMs = getTimeAtClipSeam(
				Math.max(0, Math.min(range.start + relativeMs, videoDurationMs)),
				clips,
			);

			const snapThresholdMs = 150;
			const nearbyKeyframe = keyframes.find(
				(kf) =>
					Math.abs(kf.time - absoluteMs) <= snapThresholdMs &&
					kf.time >= range.start &&
					kf.time <= range.end,
			);
			if (nearbyKeyframe) absoluteMs = nearbyKeyframe.time;

			onSeek(absoluteMs / 1000);
		};

		const handleMouseUp = () => {
			setIsDragging(false);
			document.body.style.cursor = "";
		};

		window.addEventListener("mousemove", handleMouseMove);
		window.addEventListener("mouseup", handleMouseUp);
		document.body.style.cursor = "ew-resize";

		return () => {
			window.removeEventListener("mousemove", handleMouseMove);
			window.removeEventListener("mouseup", handleMouseUp);
			document.body.style.cursor = "";
		};
	}, [
		isDragging,
		clips,
		onSeek,
		timelineRef,
		sidebarWidth,
		range.start,
		range.end,
		videoDurationMs,
		pixelsToValue,
		keyframes,
		direction,
	]);

	const clampedTime = Math.min(currentTimeMs, videoDurationMs);
	const visible =
		videoDurationMs > 0 &&
		clampedTime >= 0 &&
		clampedTime >= range.start &&
		clampedTime <= range.end;
	const offset = visible
		? valueToPixels(getPlayheadDisplayTime(clampedTime, clips) - range.start)
		: 0;

	const expanded = isHovered || isFocused || isDragging || isLoading;
	// Keep the original handle inside the pill at either edge. Apply the inset immediately
	// during scrubbing so the pill stays inside the scroll viewport.
	const edgeInset = (PLAYHEAD_PILL_WIDTH_PX - PLAYHEAD_HANDLE_WIDTH_PX) / 2;
	const width = valueToPixels(range.end - range.start);
	const capShift = Math.max(0, edgeInset - offset) - Math.max(0, edgeInset - (width - offset));

	let ghost = null;
	if (ghostOffset !== undefined) {
		// Measure from the nearest rounded end of the cap, including its inset at the edges.
		const distance = Math.max(
			0,
			Math.abs(ghostOffset - offset - (expanded ? capShift : 0)) - (expanded ? edgeInset : 0),
		);
		const top = visible ? ghostHeadDrop(distance) : 0;
		ghost = (
			<div
				aria-hidden="true"
				data-testid="timeline-ghost-playhead"
				className="absolute bottom-0 z-[45] w-px pointer-events-none opacity-35 group-has-[[data-playhead-active]]/timeline:hidden"
				style={{
					[sideProperty]: sidebarWidth + ghostOffset,
					top,
				}}
			>
				<div className="absolute left-1/2 -translate-x-1/2 size-4 rounded-full bg-foreground" />
				<div className="absolute top-2 bottom-0 w-px bg-foreground" />
			</div>
		);
	}
	if (!visible) return ghost;
	return (
		<>
			{ghost}
			<div
				data-testid="timeline-playhead"
				data-playhead-active={isHovered || isFocused || isDragging || undefined}
				className="absolute inset-0 z-50 pointer-events-none"
			>
				<div
					className="absolute top-2 bottom-0 w-px bg-red-500"
					style={{ [sideProperty]: sidebarWidth + offset }}
				>
					<button
						type="button"
						aria-label={`Playhead ${formatPlayheadTime(clampedTime)}`}
						data-testid="playhead-cap"
						onMouseEnter={() => setIsHovered(true)}
						onMouseLeave={() => setIsHovered(false)}
						onFocus={() => setIsFocused(true)}
						onBlur={() => setIsFocused(false)}
						onClick={(event) => event.stopPropagation()}
						onMouseDown={(event) => {
							if (event.button !== 0) return;
							event.preventDefault();
							event.stopPropagation();
							setIsDragging(true);
						}}
						className={cn(
							"absolute -top-2 h-4 rounded-full bg-red-500 text-white cursor-ew-resize pointer-events-auto overflow-hidden",
							!isFocused && !isDragging && "motion-width-transform",
							"focus-visible:ring-2 focus-visible:ring-accent",
						)}
						style={{
							width: expanded ? PLAYHEAD_PILL_WIDTH_PX : PLAYHEAD_HANDLE_WIDTH_PX,
							left: "50%",
							transform: `translateX(calc(-50% + ${expanded ? (direction === "rtl" ? -capShift : capShift) : 0}px))`,
						}}
					>
						<span
							className={cn(
								"block whitespace-nowrap text-[10px] font-medium tabular-nums",
								!isFocused && !isDragging && "motion-opacity",
								expanded ? "opacity-100" : "opacity-0",
							)}
						>
							{formatPlayheadTime(clampedTime)}
						</span>
					</button>
				</div>
			</div>
		</>
	);
}
