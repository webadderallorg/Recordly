import { flushSync } from "react-dom";
import { type AnnotationMotion, normalizeAnnotationMotion } from "../annotationMotion";
import {
	applyAnnotationCommand,
	createAnnotation,
	nextAnnotationLayer,
} from "../annotations/model";
import {
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
	terminalHoldSourceMs,
} from "../types";
import { isCursorPress } from "../videoPlayback/cursorPress";
import type { TimelineInput } from "./agentTimeline";

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Shape = { color: string } & (
	| ({ kind: "ellipse" } & Box)
	| ({ kind: "rectangle"; radius: number } & Box)
	| { kind: "polygon"; points: Point[] }
	| { kind: "line"; points: Point[]; stroke: number }
);
type Draw = Box & {
	op: "draw";
	startMs: number;
	endMs: number;
	aspect: number;
	layers: Shape[];
	motion?: AnnotationMotion;
};
export type AgentEffectsEdit = { action: "effects" } & (
	| Draw
	| { op: "animate"; id: string; motion: AnnotationMotion }
	| { op: "clear"; id: string }
);
const inRange = (v: number, lo = 0, hi = 100) => Number.isFinite(v) && lo <= v && v <= hi;
function validBox(b: Box) {
	return (
		inRange(b.x) &&
		inRange(b.y) &&
		inRange(b.width, 1) &&
		inRange(b.height, 1) &&
		b.x + b.width <= 100 &&
		b.y + b.height <= 100
	);
}
// Rasterize only known drawing commands. No scripts, URLs or SVG fragments enter the image.
function rasterize({ aspect, layers }: Draw) {
	if (!inRange(aspect, 0.1, 10) || !Array.isArray(layers) || !inRange(layers.length, 1, 32))
		return;
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(1536 * Math.min(aspect, 1));
	canvas.height = Math.round(1536 * Math.min(1 / aspect, 1));
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const w = canvas.width / 100,
		h = canvas.height / 100;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	for (const layer of layers) {
		if (!/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(layer.color)) return;
		ctx.beginPath();
		ctx.fillStyle = layer.color;
		if (layer.kind === "line" || layer.kind === "polygon") {
			const { points } = layer;
			if (
				!Array.isArray(points) ||
				!inRange(points.length, layer.kind === "line" ? 2 : 3, 64)
			)
				return;
			for (const [index, { x, y }] of points.entries()) {
				if (!inRange(x) || !inRange(y)) return;
				if (!index) ctx.moveTo(x * w, y * h);
				else ctx.lineTo(x * w, y * h);
			}
			if (layer.kind === "line") {
				if (!inRange(layer.stroke, 0.1, 25)) return;
				ctx.strokeStyle = layer.color;
				ctx.lineWidth = layer.stroke * Math.min(w, h);
				ctx.stroke();
				continue;
			}
		} else {
			if (!validBox(layer)) return;
			const { x, y, width, height } = layer;
			if (layer.kind === "ellipse")
				ctx.ellipse(
					(x + width / 2) * w,
					(y + height / 2) * h,
					(width * w) / 2,
					(height * h) / 2,
					0,
					0,
					2 * Math.PI,
				);
			else if (layer.kind === "rectangle" && inRange(layer.radius, 0, 50))
				ctx.roundRect(x * w, y * h, width * w, height * h, layer.radius * Math.min(w, h));
			else return;
		}
		ctx.fill();
	}
	return canvas.toDataURL("image/png");
}

export function agentEffects(
	{ t, editing, nextLayer }: Pick<TimelineInput, "t" | "editing" | "nextLayer">,
	edit: AgentEffectsEdit,
) {
	const regions = t.annotationRegions;
	const prior = edit.op === "draw" ? undefined : regions.find((a) => a.id === edit.id);
	if (edit.op !== "draw" && !prior) return { error: "Unknown overlay." };
	if (prior?.type === "blur") return { error: "Cannot animate a privacy mask." };
	const span = prior ?? (edit.op === "draw" ? edit : null);
	if (!span) return { error: "Missing overlay." };
	const motion = edit.op === "clear" ? undefined : normalizeAnnotationMotion(edit.motion);
	if (edit.op === "animate" || (edit.op === "draw" && edit.motion)) {
		if (!motion || motion.keys[motion.keys.length - 1].atMs > span.endMs - span.startMs)
			return { error: "Invalid keyframes or effect exceeds overlay duration." };
		const telemetry = editing.cursor.normalizedCursorTelemetry;
		if (motion.anchor === "cursor" && !telemetry.length)
			return { error: "No cursor telemetry." };
		if (
			motion.trigger === "press" &&
			!telemetry.some((point) => {
				if (!isCursorPress(point)) return false;
				const active = (time: number) => time >= span.startMs && time < span.endMs;
				if (!t.clipRegions.length) return active(point.timeMs);
				return t.clipRegions.some((clip) => {
					const start = getClipSourceStartMs(clip);
					return (
						point.timeMs >= start &&
						(point.timeMs < getClipSourceEndMs(clip) ||
							point.timeMs === terminalHoldSourceMs(clip)) &&
						active(
							clip.freezeFrames?.length
								? Math.round(projectClipSourceTime(point.timeMs, clip))
								: projectClipSourceTime(point.timeMs, clip),
						)
					);
				});
			})
		)
			return { error: "No recorded presses inside the overlay." };
	}
	if (edit.op === "draw") {
		const end = t.clipRegions.reduce((max, c) => Math.max(max, c.endMs), 0);
		if (
			!validBox(edit) ||
			!inRange(edit.startMs, 0, end) ||
			!inRange(edit.endMs, edit.startMs + 1, end)
		)
			return { error: "Graphic outside recording or timeline." };
		const content = rasterize(edit);
		if (!content || content.length > 7 * 1024 * 1024)
			return { error: "Invalid graphic or image too large." };
		const { startMs, endMs, x, y, width, height } = edit;
		const layer = nextAnnotationLayer(regions);
		const id = "annotation-" + crypto.randomUUID();
		const region = createAnnotation({
			id,
			type: "image",
			startMs,
			endMs,
			content,
			position: { x, y },
			size: { width, height },
			trackIndex: layer,
			zIndex: layer + 1,
			motion,
		});
		flushSync(() =>
			t.setAnnotationRegions(
				applyAnnotationCommand(regions, { op: "insert", regions: [region] }),
			),
		);
		nextLayer.current = Math.max(nextLayer.current, layer + 2);
		return { applied: edit.op, id };
	}
	flushSync(() =>
		t.setAnnotationRegions(
			applyAnnotationCommand(regions, {
				op: "edit",
				id: edit.id,
				edit: { op: "motion", motion },
			}),
		),
	);
	return { applied: edit.op, id: edit.id };
}
