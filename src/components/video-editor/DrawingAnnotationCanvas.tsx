import { useEffect, useRef } from "react";
import { drawDrawingStrokes } from "@/lib/drawingRender";
import type { AnnotationRegion } from "./types";

interface DrawingAnnotationCanvasProps {
	annotation: AnnotationRegion;
	timeMs: number;
	recordingRect: { x: number; y: number; width: number; height: number };
	sceneTransform: { scale: number; x: number; y: number };
}

/** Preview of a recorded drawing session. It never takes pointer input from the video. */
export function DrawingAnnotationCanvas({
	annotation,
	timeMs,
	recordingRect,
	sceneTransform,
}: DrawingAnnotationCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const sceneX = recordingRect.x + (annotation.position.x / 100) * recordingRect.width;
	const sceneY = recordingRect.y + (annotation.position.y / 100) * recordingRect.height;
	const width = Math.max(
		1,
		(annotation.size.width / 100) * recordingRect.width * sceneTransform.scale,
	);
	const height = Math.max(
		1,
		(annotation.size.height / 100) * recordingRect.height * sceneTransform.scale,
	);
	const x = sceneX * sceneTransform.scale + sceneTransform.x;
	const y = sceneY * sceneTransform.scale + sceneTransform.y;
	const strokes = annotation.drawingStrokes;
	const relativeTimeMs = timeMs - annotation.startMs;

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
