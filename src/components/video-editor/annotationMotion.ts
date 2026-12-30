import { shortcutKeysMotion } from "./annotations/shortcuts";
import {
	type AnnotationRegion,
	type ClipRegion,
	type CropRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
	sortClipRegions,
} from "./types";
import { findPreviewClipAtTimelineTime } from "./videoPlayback/clipPlayback";
import { interpolateCursorPosition } from "./videoPlayback/cursorPosition";
import { getLatestCursorPress } from "./videoPlayback/cursorPress";
import { projectCursorPositionToViewport } from "./videoPlayback/cursorViewport";

export interface MotionKey {
	atMs: number;
	dx: number;
	dy: number;
	rotation: number;
	scale: number;
	opacity: number;
}
export interface AnnotationMotion {
	anchor: "overlay" | "cursor";
	trigger: "start" | "press";
	easing: "linear" | "smooth" | "easeOut";
	keys: MotionKey[];
	offsetMs?: number;
	playbackRate?: number;
}
// Built-in shortcut motion stores only the clock. Custom animations retain their authored keys.
export type TimelineMotion =
	| AnnotationMotion
	| {
			preset: "shortcut";
			anchor: "overlay";
			trigger: "start";
			offsetMs?: number;
			playbackRate?: number;
	  };
export function motionDuration(motion: TimelineMotion) {
	const keys = "preset" in motion ? shortcutKeysMotion : motion.keys;
	return keys[keys.length - 1].atMs;
}
const between = (v: unknown, min: number, max: number) =>
	typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
// Projects are untrusted. Keep only finite numeric transforms and bounded key counts.
export function normalizeAnnotationMotion(value: unknown): AnnotationMotion | undefined {
	if (!value || typeof value !== "object") return;
	const { anchor, trigger, easing, keys, offsetMs, playbackRate } = value as AnnotationMotion;
	if (
		(anchor !== "overlay" && anchor !== "cursor") ||
		(trigger !== "start" && trigger !== "press") ||
		!["linear", "smooth", "easeOut"].includes(easing) ||
		!Array.isArray(keys) ||
		keys.length < 2 ||
		keys.length > 64
	)
		return;
	const result: MotionKey[] = [];
	let previous = -1;
	for (const k of keys) {
		if (
			!k ||
			!Number.isInteger(k.atMs) ||
			k.atMs <= previous ||
			k.atMs > 86400000 ||
			!between(k.dx, -200, 200) ||
			!between(k.dy, -200, 200) ||
			!between(k.rotation, -1440, 1440) ||
			!between(k.opacity, 0, 1) ||
			!between(k.scale, 0.01, 8)
		)
			return;
		const { atMs, dx, dy, scale, opacity, rotation } = k;
		result.push({ atMs, dx, dy, scale, opacity, rotation });
		previous = atMs;
	}
	if (result[0].atMs !== 0) return;
	return {
		anchor,
		trigger,
		easing,
		keys: result,
		...(trigger === "start" && between(offsetMs, 0, 86400000) && { offsetMs }),
		...(trigger === "start" &&
			between(playbackRate, Number.MIN_VALUE, 1e6) && { playbackRate }),
	};
}

// Only cross a split when both the timeline and the source continue without a cut.
function findPressClip(clips: ClipRegion[], timeMs: number, pressMs: number) {
	let clip = findPreviewClipAtTimelineTime(timeMs, clips);
	if (!clip || pressMs >= getClipSourceStartMs(clip)) return clip;
	const sorted = sortClipRegions(clips);
	let index = sorted.indexOf(clip);
	while (pressMs < getClipSourceStartMs(clip)) {
		const previous = sorted[--index];
		if (
			!previous ||
			previous.endMs !== clip.startMs ||
			getClipSourceEndMs(previous) !== getClipSourceStartMs(clip)
		)
			return null;
		clip = previous;
	}
	return clip;
}

export function resolveAnnotationMotion(
	a: AnnotationRegion,
	timeMs: number,
	telemetry: CursorTelemetryPoint[] = [],
	cursorTimeMs = timeMs,
	crop?: CropRegion,
	clips?: ClipRegion[],
) {
	const base = { ...a.position, opacity: 1, scale: 1, rotation: 0 };
	const m: AnnotationMotion | undefined =
		a.motion && "preset" in a.motion
			? { ...a.motion, easing: "smooth", keys: shortcutKeysMotion }
			: a.motion;
	if (!m || a.type === "blur") return base;
	let elapsed = timeMs - a.startMs;
	const last = m.keys[m.keys.length - 1];
	if (m.trigger === "press") {
		const press = getLatestCursorPress(telemetry, cursorTimeMs);
		if (!press) return { ...base, opacity: 0 };
		// Resolve within this occurrence of the clip, even if its source is reused.
		const clip = clips?.length ? findPressClip(clips, timeMs, press.timeMs) : null;
		if (clips?.length && !clip) return { ...base, opacity: 0 };
		const speed = clip && Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
		const ageMs = clip
			? timeMs -
				(clip.freezeFrames?.length
					? Math.round(projectClipSourceTime(press.timeMs, clip))
					: clip.startMs + (press.timeMs - getClipSourceStartMs(clip)) / speed)
			: cursorTimeMs - press.timeMs;
		if (ageMs < 0 || ageMs > elapsed || ageMs > last.atMs) return { ...base, opacity: 0 };
		elapsed = ageMs;
	} else {
		elapsed = elapsed * (m.playbackRate ?? 1) + (m.offsetMs ?? 0);
	}
	if (m.anchor === "cursor") {
		const cursor = interpolateCursorPosition(telemetry, cursorTimeMs);
		if (!cursor) return { ...base, opacity: 0 };
		const { cx, cy, visible } = projectCursorPositionToViewport(cursor, crop);
		if (!visible) return { ...base, opacity: 0 };
		base.x = cx * 100 - a.size.width / 2;
		base.y = cy * 100 - a.size.height / 2;
	}
	let i = 1;
	while (i < m.keys.length - 1 && m.keys[i].atMs < elapsed) i++;
	const left = m.keys[i - 1],
		right = m.keys[i];
	const t = Math.max(0, Math.min(1, (elapsed - left.atMs) / (right.atMs - left.atMs)));
	const eased =
		m.easing === "linear" ? t : m.easing === "smooth" ? t * t * (3 - 2 * t) : 1 - (1 - t) ** 3;
	const mix = (x: number, y: number) => x + (y - x) * eased;
	return {
		x: base.x + mix(left.dx, right.dx),
		y: base.y + mix(left.dy, right.dy),
		opacity: mix(left.opacity, right.opacity),
		scale: mix(left.scale, right.scale),
		rotation: mix(left.rotation, right.rotation),
	};
}

export function annotationMotionBounds(
	a: AnnotationRegion,
	pose: ReturnType<typeof resolveAnnotationMotion>,
	aspectRatio: number,
) {
	const angle = (pose.rotation * Math.PI) / 180,
		c = Math.abs(Math.cos(angle)),
		s = Math.abs(Math.sin(angle));
	const ratio = aspectRatio > 0 ? aspectRatio : 1;
	const width = pose.scale * (a.size.width * c + (a.size.height * s) / ratio);
	const height = pose.scale * (a.size.height * c + a.size.width * s * ratio);
	return {
		x: pose.x + (a.size.width - width) / 2,
		y: pose.y + (a.size.height - height) / 2,
		width,
		height,
	};
}
