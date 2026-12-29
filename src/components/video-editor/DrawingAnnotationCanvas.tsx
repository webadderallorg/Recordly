import { useEffect, useRef } from "react";
import { drawDrawingStrokes } from "@/lib/drawingRender";
import type { resolveAnnotationMotion } from "./annotationMotion";
import { annotationGeometry } from "./annotations/geometry";
import type { AnnotationRegion } from "./types";

interface DrawingAnnotationCanvasProps {
	annotation: AnnotationRegion;
	pose?: ReturnType<typeof resolveAnnotationMotion>;
	timeMs: number;
	recordingRect: { x: number; y: number; width: number; height: number };
	sceneTransform: { scale: number; x: number; y: number };
}

/** Preview of a recorded drawing session. It never takes pointer input from the video. */
export function DrawingAnnotationCanvas({
	annotation,
	pose,
	timeMs,
	recordingRect,
	sceneTransform,
}: DrawingAnnotationCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const {
		frame: { x, y, width, height },
	} = annotationGeometry(annotation, recordingRect, sceneTransform, pose);
	const strokes = annotation.drawingStrokes;
	const relativeTimeMs =
		(timeMs - annotation.startMs) * (annotation.drawingPlaybackRate ?? 1) +
		(annotation.drawingOffsetMs ?? 0);

	useEffect(() => {
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		const ratio = window.devicePixelRatio || 1;
		const pixelWidth = Math.ceil(width * ratio);
		const pixelHeight = Math.ceil(height * ratio);
		if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
			canvas.width = pixelWidth;
			canvas.height = pixelHeight;
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		ctx.scale(ratio, ratio);
		drawDrawingStrokes(ctx, strokes ?? [], width, height, relativeTimeMs);
	}, [strokes, width, height, relativeTimeMs]);

	return (
		<canvas
			ref={canvasRef}
			aria-hidden="true"
			data-drawing-annotation={annotation.id}
			className="absolute transition-none"
			style={{
				opacity: pose?.opacity,
				transform: pose
					? "rotate(" + pose.rotation + "deg) scale(" + pose.scale + ")"
					: undefined,
				left: x,
				top: y,
				width,
				height,
				pointerEvents: "none",
				zIndex: annotation.zIndex,
			}}
		/>
	);
}
