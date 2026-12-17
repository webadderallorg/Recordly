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
	const { sidebarWidth, range, valueToPixels, pixelsToValue } = useTimelineContext();
	const { clips } = useTimelinePresentation();
	const [draggingKeyframeId, setDraggingKeyframeId] = useState<string | null>(null);

	useEffect(() => {
		if (!draggingKeyframeId) return;

		const handleMouseMove = (e: MouseEvent) => {
			if (!timelineRef.current) return;

			const rect = timelineRef.current.getBoundingClientRect();
			const clickX = e.clientX - rect.left - sidebarWidth;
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
					<div
						key={kf.id}
						className={`absolute top-8 cursor-grab active:cursor-grabbing ${isSelected ? "ring-2 ring-[#2563EB]" : ""}`}
						style={{
							left: `${sidebarWidth + offset - 8}px`,
							zIndex: isDragging ? 50 : 40,
							transition: isDragging ? "none" : "left var(--ui-pointer)",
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
						<div
							className="motion-opacity"
							style={{
								width: "10px",
								height: "10px",
								background: "#ffe100ff",
								transform: "rotate(45deg)",
								border: "none",
								opacity: isSelected ? 1 : 0.6,
							}}
						/>
					</div>
				);
			})}
		</>
	);
};

export default KeyframeMarkers;
