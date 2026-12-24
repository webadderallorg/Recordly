import { useTimelineContext } from "dnd-timeline";
import React, { useEffect, useState } from "react";
import { getPlayheadDisplayTime, getTimeAtClipSeam } from "../../core/clipPresentation";
import { useTimelinePresentation } from "../../core/TimelinePresentation";

interface Keyframe {
	id: string;
	time: number;
}

interface KeyframeMarkersProps {
	keyframes: Keyframe[];
	selectedKeyframeId: string | null;
	setSelectedKeyframeId: (id: string | null) => void;
	onKeyframeMove: (id: string, newTime: number) => void;
	videoDurationMs: number;
	timelineRef: React.RefObject<HTMLDivElement | null>;
}

const KeyframeMarkers: React.FC<KeyframeMarkersProps> = ({
	keyframes,
	selectedKeyframeId,
	setSelectedKeyframeId,
	onKeyframeMove,
	videoDurationMs,
	timelineRef,
}) => {
	const { sidebarWidth, direction, range, valueToPixels, pixelsToValue } = useTimelineContext();
	const { clips } = useTimelinePresentation();
	const [draggingKeyframeId, setDraggingKeyframeId] = useState<string | null>(null);

	useEffect(() => {
		if (!draggingKeyframeId) return;

		const handleMouseMove = (e: MouseEvent) => {
			if (!timelineRef.current) return;

			const rect = timelineRef.current.getBoundingClientRect();
			const clickX =
				(direction === "rtl" ? rect.right - e.clientX : e.clientX - rect.left) -
				sidebarWidth;
			const relativeMs = pixelsToValue(clickX);
			const absoluteMs = Math.max(0, Math.min(range.start + relativeMs, videoDurationMs));

			// Update the keyframe position in real-time
			onKeyframeMove(draggingKeyframeId, getTimeAtClipSeam(absoluteMs, clips));
		};

		const handleMouseUp = () => {
			setDraggingKeyframeId(null);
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
		direction,
		clips,
		draggingKeyframeId,
		onKeyframeMove,
		timelineRef,
		sidebarWidth,
		range.start,
		videoDurationMs,
		pixelsToValue,
	]);

	return (
		<>
			{keyframes.map((kf) => {
				const offset = valueToPixels(getPlayheadDisplayTime(kf.time, clips) - range.start);
				const isSelected = kf.id === selectedKeyframeId;
				const isDragging = kf.id === draggingKeyframeId;

				return (
					<button
						type="button"
						key={kf.id}
						aria-pressed={isSelected}
						aria-label={`Keyframe at ${Math.round(kf.time)} milliseconds`}
						onClick={(event) => {
							event.stopPropagation();
							setSelectedKeyframeId(kf.id);
						}}
						onKeyDown={(event) => {
							if (
								event.altKey ||
								event.metaKey ||
								event.ctrlKey ||
								(event.key !== "ArrowLeft" && event.key !== "ArrowRight")
							)
								return;
							event.preventDefault();
							event.stopPropagation();
							const forward = (event.key === "ArrowRight") !== (direction === "rtl");
							const step = pixelsToValue(event.shiftKey ? 10 : 1);
							setSelectedKeyframeId(kf.id);
							onKeyframeMove(kf.id, kf.time + (forward ? step : -step));
						}}
						className="absolute top-8 -translate-y-[7px] grid size-6 place-items-center rounded-md cursor-grab active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-accent"
						style={{
							[direction === "rtl" ? "right" : "left"]: sidebarWidth + offset - 12,
							zIndex: isDragging ? 50 : 40,
						}}
						onMouseDown={(e) => {
							e.stopPropagation();
							setSelectedKeyframeId(kf.id);
							if (e.button !== 0) {
								return;
							}
							setDraggingKeyframeId(kf.id);
						}}
						onContextMenu={(e) => {
							e.preventDefault();
							e.stopPropagation();
							setSelectedKeyframeId(kf.id);
						}}
						title={`Keyframe @ ${Math.round(kf.time)}ms (drag to move, Delete/Backspace to remove)`}
					>
						<span
							className={`pointer-events-none motion-opacity ${isSelected ? "ring-2 ring-accent" : ""}`}
							style={{
								width: "10px",
								height: "10px",
								background: "#ffe100ff",
								transform: "rotate(45deg)",
								border: "none",
								opacity: isSelected ? 1 : 0.6,
							}}
						/>
					</button>
				);
			})}
		</>
	);
};

export default KeyframeMarkers;
