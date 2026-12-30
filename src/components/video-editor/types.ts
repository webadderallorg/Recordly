import type { CursorVisualType } from "@/shared/cursorVisualTypes";

export type ZoomDepth = 1 | 2 | 3 | 4 | 5 | 6;

export interface ZoomFocus {
	cx: number; // normalized horizontal center (0-1)
	cy: number; // normalized vertical center (0-1)
}

export type ZoomMode = "auto" | "manual";

export interface ZoomRegion {
	id: string;
	startMs: number;
	endMs: number;
	depth: ZoomDepth;
	focus: ZoomFocus;
	/** Telemetry targets use source coordinates; editor-picked targets use the cropped viewport. */
	focusSpace?: "source" | "viewport";
	mode?: ZoomMode;
}

export interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
	/** Compositor visibility transition. Missing values retain the current state. */
	cursorVisible?: boolean;
	pressure?: number;
	interactionType?:
		| "move"
		| "click"
		| "double-click"
		| "right-click"
		| "middle-click"
		| "mouseup";
	/** Button whose down/up transition this sample records. */
	mouseButton?: 1 | 2 | 3;
	cursorType?: CursorVisualType;
}

export interface CursorVisualSettings {
	size: number;
	smoothing: number;
	motionBlur: number;
	clickBounce: number;
	clickBounceDuration: number;
	clickEffect: CursorClickEffectStyle;
	clickEffectColor: string;
	perButtonClickEffects: CursorPerButtonClickEffects;
	clickEffectScale: number;
	clickEffectOpacity: number;
	clickEffectDurationMs: number;
	sway: number;
	style: CursorStyle;
}

export type CursorStyle =
	| "macos"
	| "tahoe"
	| "tahoe-inverted"
	| "windows11"
	| "dot"
	| "figma"
	| "bold-outline"
	| "pixel-hand"
	| "bee"
	| "catppuccin-pink"
	| "breezex"
	| (string & {});
export const DEFAULT_CURSOR_STYLE: CursorStyle = "tahoe";

export type ClickPulseStyle = "ripple" | "ink";
export type CursorClickEffectStyle =
	| "none"
	| "spotlight"
	| "water-ripple"
	| "echo"
	| "burst"
	| ClickPulseStyle;
export function isClickPulse(value: unknown): value is ClickPulseStyle {
	return value === "ripple" || value === "ink";
}
export const DEFAULT_CURSOR_CLICK_EFFECT: CursorClickEffectStyle = "none";
export const DEFAULT_CURSOR_CLICK_EFFECT_COLOR = "#9CA3AF";
export const DEFAULT_CURSOR_RIPPLE_COLOR = DEFAULT_CURSOR_CLICK_EFFECT_COLOR;
export const DEFAULT_CURSOR_BURST_COLOR = DEFAULT_CURSOR_CLICK_EFFECT_COLOR;
export const DEFAULT_CURSOR_CLICK_EFFECT_SCALE = 1;
export const DEFAULT_CURSOR_CLICK_EFFECT_OPACITY = 1;
export const DEFAULT_CURSOR_CLICK_EFFECT_DURATION_MS = 600;

export function normalizeCursorClickEffectStyle(
	value: unknown,
	fallback: CursorClickEffectStyle = DEFAULT_CURSOR_CLICK_EFFECT,
): CursorClickEffectStyle {
	return value === "none" ||
		value === "spotlight" ||
		isClickPulse(value) ||
		value === "water-ripple" ||
		value === "echo" ||
		value === "burst"
		? value
		: fallback;
}

export function normalizeCursorClickEffectColor(
	value: unknown,
	fallback: string = DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
): string {
	if (typeof value !== "string") {
		return fallback;
	}

	const trimmed = value.trim();
	if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) {
		return fallback;
	}

	if (trimmed.length === 4) {
		const [red, green, blue] = trimmed.slice(1).split("");
		return `#${red}${red}${green}${green}${blue}${blue}`.toUpperCase();
	}

	return trimmed.toUpperCase();
}

/** Mouse buttons that can have their own click effect. The left button uses the shared one. */
export const CURSOR_CLICK_EFFECT_BUTTONS = ["right", "middle"] as const;
export type CursorClickEffectButton = (typeof CURSOR_CLICK_EFFECT_BUTTONS)[number];

/**
 * Everything a press draws: the click effect and the cursor's bounce.
 * A right or middle button can override all of it. To make another press setting
 * per-button, add it here and to normalizeCursorClickEffectOverride, pass its shared
 * value to resolveRenderClickEffect, and point its settings control at the edited button.
 */
export interface CursorClickEffectOverride {
	effect: CursorClickEffectStyle;
	color: string;
	scale: number;
	opacity: number;
	durationMs: number;
	/** Scale-on-click strength; 0 turns the bounce off. */
	bounce: number;
	bounceDurationMs: number;
}

export interface CursorPerButtonClickEffects {
	/** Off: every button uses the shared effect. Saved overrides are kept for when it is turned back on. */
	enabled: boolean;
	/** A missing button copies the shared effect the first time it is edited. */
	buttons: Partial<Record<CursorClickEffectButton, CursorClickEffectOverride>>;
	/** Set when turning Advanced off paused per-button effects; turning Advanced on resumes them. */
	restoreWithAdvanced?: boolean;
}

export const DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS: CursorPerButtonClickEffects = {
	enabled: false,
	buttons: {},
};

/** The settings used to draw one press. */
export type ResolvedClickEffect = CursorClickEffectOverride;

/** Recorded mouse button number (1 left, 2 right, 3 middle) to its per-button key. */
export function getClickEffectButton(mouseButton: number): CursorClickEffectButton | null {
	return mouseButton === 2 ? "right" : mouseButton === 3 ? "middle" : null;
}

export function resolveClickEffectForButton(
	shared: ResolvedClickEffect,
	perButton: CursorPerButtonClickEffects | undefined,
	mouseButton: number,
): ResolvedClickEffect {
	const button = getClickEffectButton(mouseButton);
	const override = perButton?.enabled && button ? perButton.buttons[button] : undefined;
	return override ? { ...shared, ...override } : shared;
}

function normalizeRange(value: unknown, min: number, max: number, fallback: number) {
	return typeof value === "number" && Number.isFinite(value)
		? Math.min(max, Math.max(min, value))
		: fallback;
}

/** Same ranges as the shared settings' sliders. */
/**
 * Whether right or middle clicks draw anything the shared settings don't: an effect,
 * or a bounce of their own. Renderers that only support the shared settings must not be used then.
 */
export function hasCustomButtonClickEffects(
	perButton: CursorPerButtonClickEffects | undefined,
	shared: Pick<CursorClickEffectOverride, "bounce" | "bounceDurationMs">,
): boolean {
	if (!perButton?.enabled) return false;
	return CURSOR_CLICK_EFFECT_BUTTONS.some((button) => {
		const override = perButton.buttons[button];
		return (
			override !== undefined &&
			(override.effect !== "none" ||
				override.bounce !== shared.bounce ||
				override.bounceDurationMs !== shared.bounceDurationMs)
		);
	});
}

export function normalizeCursorClickEffectOverride(
	value: unknown,
): CursorClickEffectOverride | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Partial<CursorClickEffectOverride>;
	return {
		effect: normalizeCursorClickEffectStyle(raw.effect),
		color: normalizeCursorClickEffectColor(raw.color),
		scale: normalizeRange(raw.scale, 0.5, 2, DEFAULT_CURSOR_CLICK_EFFECT_SCALE),
		opacity: normalizeRange(raw.opacity, 0, 1, DEFAULT_CURSOR_CLICK_EFFECT_OPACITY),
		durationMs: normalizeRange(
			raw.durationMs,
			120,
			1200,
			DEFAULT_CURSOR_CLICK_EFFECT_DURATION_MS,
		),
		bounce: normalizeRange(raw.bounce, 0, 5, DEFAULT_CURSOR_CLICK_BOUNCE),
		bounceDurationMs: normalizeRange(
			raw.bounceDurationMs,
			60,
			500,
			DEFAULT_CURSOR_CLICK_BOUNCE_DURATION,
		),
	};
}

export function normalizeCursorPerButtonClickEffects(
	value: unknown,
	fallback: CursorPerButtonClickEffects = DEFAULT_CURSOR_PER_BUTTON_CLICK_EFFECTS,
): CursorPerButtonClickEffects {
	if (!value || typeof value !== "object") return fallback;
	const raw = value as Partial<CursorPerButtonClickEffects>;
	const buttons: CursorPerButtonClickEffects["buttons"] = {};
	for (const button of CURSOR_CLICK_EFFECT_BUTTONS) {
		const override = normalizeCursorClickEffectOverride(raw.buttons?.[button]);
		if (override) buttons[button] = override;
	}
	return raw.restoreWithAdvanced === true && raw.enabled !== true
		? { enabled: false, buttons, restoreWithAdvanced: true }
		: { enabled: raw.enabled === true, buttons };
}

export type EditorEffectSection =
	| "scene"
	| "cursor"
	| "captions"
	| "caption"
	| "webcam"
	| "settings"
	| "zoom"
	| "frame"
	| "crop"
	| "extensions"
	| "clip"
	| "audio"
	| `ext:${string}`;

export type ZoomTransitionEasing = "recordly" | "glide" | "smooth" | "snappy" | "linear";

export type WebcamShape = "circle" | "squircle" | "rectangle";

export type WebcamCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type WebcamPositionPreset =
	| WebcamCorner
	| "top-center"
	| "center-left"
	| "center"
	| "center-right"
	| "bottom-center"
	| "custom";

export interface WebcamOverlaySettings {
	/** Missing in legacy projects, which retain the squircle mask. */
	shape?: WebcamShape;
	/** Shared edge appearance in the editor and exported video. */
	previewFrame?: "standard" | "soft-blur";
	/** Exclusive timeline cutoff, independent of edits that rewind the source. */
	hideAfterMs?: number;
	/** Source-time intervals containing webcam footage in an imported sequence. */
	visibleRanges?: { startMs: number; endMs: number }[];
	/** Repeat independently uploaded webcam footage. */
	loop?: boolean;
	enabled: boolean;
	sourcePath: string | null;
	timeOffsetMs: number;
	mirror: boolean;
	cropRegion: CropRegion;
	corner: WebcamCorner;
	positionPreset: WebcamPositionPreset;
	positionX: number;
	positionY: number;
	size: number;
	width: number;
	height: number;
	reactToZoom: boolean;
	roundness: number;
	/** Older saves use the shape preset's roundness on load. */
	roundnessVersion?: typeof WEBCAM_ROUNDNESS_VERSION;
	shadow: number;
	margin: number;
}

export const DEFAULT_CURSOR_SIZE = 3.0;
export const DEFAULT_CURSOR_SMOOTHING = 0.67;
export const DEFAULT_CURSOR_MOTION_BLUR = 0.6;
export const DEFAULT_CURSOR_CLICK_BOUNCE = 1.5;
export const DEFAULT_CURSOR_CLICK_BOUNCE_DURATION = 230;
export const DEFAULT_CURSOR_SWAY = 0.4;
/** Full zoom scaling is 0% on the editor's inverse "Keep cursor size constant" slider. */
export const DEFAULT_CURSOR_ZOOM_SCALING = 1;
export const DEFAULT_ZOOM_SMOOTHNESS = 0.5;
export const DEFAULT_ZOOM_MOTION_BLUR = 0.35;
export interface ZoomMotionBlurTuning {
	panVelocityThreshold: number;
	zoomVelocityThreshold: number;
	maxDirectionalBlurPx: number;
	maxRadialBlurStrength: number;
	panResponsePerSecond: number;
	zoomResponsePerSecond: number;
	zoomSafeZoneRadiusPx: number;
}

export const DEFAULT_ZOOM_MOTION_BLUR_TUNING: ZoomMotionBlurTuning = {
	panVelocityThreshold: 0,
	zoomVelocityThreshold: 0,
	maxDirectionalBlurPx: 41.8,
	maxRadialBlurStrength: 1,
	panResponsePerSecond: 11,
	zoomResponsePerSecond: 9,
	zoomSafeZoneRadiusPx: 6,
};
export const DEFAULT_ZOOM_IN_DURATION_MS = 1522.575;
export const DEFAULT_ZOOM_IN_OVERLAP_MS = 500;
export const DEFAULT_ZOOM_OUT_DURATION_MS = 1015.05;
export const DEFAULT_CONNECTED_ZOOM_GAP_MS = 500;
export const DEFAULT_CONNECTED_ZOOM_DURATION_MS = 1000;
export const DEFAULT_ZOOM_IN_EASING: ZoomTransitionEasing = "recordly";
export const DEFAULT_ZOOM_OUT_EASING: ZoomTransitionEasing = "recordly";
export const DEFAULT_CONNECTED_ZOOM_EASING: ZoomTransitionEasing = "glide";
export const DEFAULT_WEBCAM_SIZE = 50;
export const DEFAULT_WEBCAM_REACT_TO_ZOOM = true;
export const DEFAULT_WEBCAM_ROUNDNESS = 20;
export const WEBCAM_ROUNDNESS_VERSION = 1;
export const DEFAULT_SHADOW_INTENSITY = 0.5;
export const DEFAULT_WEBCAM_SHADOW = 0.2;
export const DEFAULT_WEBCAM_MARGIN = 24;
export const DEFAULT_WEBCAM_POSITION_PRESET: WebcamPositionPreset = "bottom-right";
export const DEFAULT_WEBCAM_POSITION_X = 1;
export const DEFAULT_WEBCAM_POSITION_Y = 1;
export const DEFAULT_WEBCAM_TIME_OFFSET_MS = 0;

export const DEFAULT_WEBCAM_OVERLAY: WebcamOverlaySettings = {
	previewFrame: "soft-blur",
	shape: "circle",
	enabled: false,
	sourcePath: null,
	timeOffsetMs: DEFAULT_WEBCAM_TIME_OFFSET_MS,
	mirror: true,
	cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	corner: "bottom-right",
	positionPreset: DEFAULT_WEBCAM_POSITION_PRESET,
	positionX: DEFAULT_WEBCAM_POSITION_X,
	positionY: DEFAULT_WEBCAM_POSITION_Y,
	size: DEFAULT_WEBCAM_SIZE,
	width: DEFAULT_WEBCAM_SIZE,
	height: DEFAULT_WEBCAM_SIZE,
	reactToZoom: DEFAULT_WEBCAM_REACT_TO_ZOOM,
	roundness: DEFAULT_WEBCAM_ROUNDNESS,
	roundnessVersion: WEBCAM_ROUNDNESS_VERSION,
	shadow: DEFAULT_WEBCAM_SHADOW,
	margin: DEFAULT_WEBCAM_MARGIN,
};

export interface TrimRegion {
	id: string;
	startMs: number;
	endMs: number;
}

export const MIN_FREEZE_FRAME_DURATION_MS = 100;
export const MAX_FREEZE_FRAME_DURATION_MS = 30_000;
export const DEFAULT_FREEZE_FRAME_DURATION_MS = 2_000;

/** Holds one source frame of a clip on screen while output time keeps running. */
export interface ClipFreezeFrame {
	id: string;
	/** Source-time offset (ms) from the clip start of the frame to hold. */
	offsetMs: number;
	/** How long the frame stays on screen in the output (ms). */
	durationMs: number;
}

export interface ClipRegion {
	id: string;
	/** Where the clip sits on the timeline. */
	startMs: number;
	/** Where the clip ends on the timeline (`startMs` + source duration / speed). */
	endMs: number;
	/**
	 * Where the clip reads from in the recording. Defaults to `startMs`, which is
	 * only the same thing while everything before it plays at 1x — splitting or
	 * left-trimming a sped-up clip moves the source in without moving the clip.
	 */
	sourceStartMs?: number;
	/** Exact out-point when rounding playback duration would lose source time. */
	sourceEndMs?: number;
	/** Bounds of this recording within the shared media source. */
	sourceMinMs?: number;
	sourceMaxMs?: number;
	speed: number;
	muted?: boolean;
	showSourceAudio?: boolean;
	/** Held frames. The clip's endMs already includes their total duration. */
	freezeFrames?: ClipFreezeFrame[];
}

export interface ClipFreezeTimelineSpan {
	id: string;
	clipId: string;
	startMs: number;
	endMs: number;
	sourceMs: number;
	durationMs: number;
}

export function getClipFreezeTotalMs(clip: ClipRegion): number {
	return (clip.freezeFrames ?? []).reduce(
		(totalMs, freezeFrame) => totalMs + Math.max(0, freezeFrame.durationMs),
		0,
	);
}

export function getSortedClipFreezeFrames(clip: ClipRegion): ClipFreezeFrame[] {
	return [...(clip.freezeFrames ?? [])].sort((left, right) => left.offsetMs - right.offsetMs);
}

/** Timeline spans of a clip's holds, in playback order. */
export function getClipFreezeTimelineSpans(clip: ClipRegion): ClipFreezeTimelineSpan[] {
	const speed = getSafeClipSpeed(clip);
	let heldBeforeMs = 0;

	return getSortedClipFreezeFrames(clip).map((freezeFrame) => {
		const durationMs = Math.max(0, freezeFrame.durationMs);
		const startMs = Math.round(clip.startMs + freezeFrame.offsetMs / speed + heldBeforeMs);
		heldBeforeMs += durationMs;
		return {
			id: freezeFrame.id,
			clipId: clip.id,
			startMs,
			endMs: startMs + durationMs,
			sourceMs: Math.round(getClipSourceStartMs(clip) + freezeFrame.offsetMs),
			durationMs,
		};
	});
}

/** A trim can leave a held frame exactly at the moving footage's exclusive end. */
export function terminalHoldSourceMs(clip: ClipRegion) {
	if (!clip.freezeFrames?.length) return undefined;
	const holds = getClipFreezeTimelineSpans(clip);
	const last = holds[holds.length - 1];
	return last?.endMs === clip.endMs ? last.sourceMs : undefined;
}

export function isFreezeFrameAtTime(timeMs: number, clips: ClipRegion[]): boolean {
	const clip = findClipAtTimelineTime(timeMs, clips);
	return Boolean(
		clip?.freezeFrames?.length &&
			getClipFreezeTimelineSpans(clip).some(
				(span) => span.startMs <= timeMs && timeMs < span.endMs,
			),
	);
}

/** Constant-rate sections for the preview and export clocks. A zero rate holds a single frame. */
export function getClipPlaybackSections(clips: ClipRegion[]) {
	return clips.flatMap((item) => {
		if (!item.freezeFrames?.length) return [item];
		const sections: ClipRegion[] = [];
		let startMs = item.startMs;
		let sourceStartMs = getClipSourceStartMs(item);
		const { freezeFrames: _holds, ...rest } = item;
		function appendMovingSection(endMs: number, sourceEndMs: number) {
			if (endMs <= startMs) return;
			const section = { ...rest, startMs, endMs, sourceStartMs, sourceEndMs };
			// Hold boundaries round independently. Even when the out-point rounds
			// back to the same duration, the nominal rate can miss it in source time.
			if (sourceEndMs > sourceStartMs) {
				section.speed = (sourceEndMs - sourceStartMs) / (endMs - startMs);
			}
			sections.push(section);
		}
		for (const hold of getClipFreezeTimelineSpans(item)) {
			appendMovingSection(hold.startMs, hold.sourceMs);
			sections.push({
				...rest,
				startMs: hold.startMs,
				endMs: hold.endMs,
				sourceStartMs: hold.sourceMs,
				sourceEndMs: hold.sourceMs,
				speed: 0,
			});
			startMs = hold.endMs;
			sourceStartMs = hold.sourceMs;
		}
		appendMovingSection(item.endMs, getClipSourceEndMs(item));
		return sections;
	});
}
export function getClipSourceStartMs(clip: ClipRegion): number {
	return Number.isFinite(clip.sourceStartMs) ? (clip.sourceStartMs as number) : clip.startMs;
}

export function getClipSourceEndMs(clip: ClipRegion): number {
	const displayDurationMs = Math.max(0, clip.endMs - clip.startMs - getClipFreezeTotalMs(clip));
	const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
	const start = getClipSourceStartMs(clip);
	// Trims and splits may copy a stale out-point. Only honor it if it still
	// projects to this exact display duration.
	const end = clip.sourceEndMs;
	if (
		end !== undefined &&
		Number.isSafeInteger(end) &&
		end > start &&
		end <= (clip.sourceMaxMs ?? Infinity) &&
		Math.max(1, Math.round((end - start) / speed)) === displayDurationMs
	)
		return end;
	return Math.round(start + displayDurationMs * speed);
}

export function getTimelineDurationMs(clips: ClipRegion[], sourceDurationMs: number): number {
	const baseDurationMs = Math.max(0, Math.round(sourceDurationMs));
	if (clips.length === 0) {
		return baseDurationMs;
	}

	return clips.reduce(
		(durationMs, clip) => Math.max(durationMs, Math.max(0, Math.round(clip.endMs))),
		0,
	);
}

export function sortClipRegions(clips: ClipRegion[]): ClipRegion[] {
	return [...clips].sort((left, right) => left.startMs - right.startMs);
}

export function getSafeClipSpeed(clip: ClipRegion) {
	return Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
}

function mapNearestClipBoundary(timeMs: number, clips: ClipRegion[], from: "timeline" | "source") {
	let nearestTimeMs = Math.round(timeMs);
	let nearestDistance = Number.POSITIVE_INFINITY;

	for (const clip of clips) {
		const boundaries = [
			[clip.startMs, getClipSourceStartMs(clip)],
			[clip.endMs, getClipSourceEndMs(clip)],
		];

		for (const [timelineTimeMs, sourceTimeMs] of boundaries) {
			const inputTimeMs = from === "timeline" ? timelineTimeMs : sourceTimeMs;
			const distance = Math.abs(timeMs - inputTimeMs);
			if (distance < nearestDistance) {
				nearestDistance = distance;
				nearestTimeMs = Math.round(from === "timeline" ? sourceTimeMs : timelineTimeMs);
			}
		}
	}

	return nearestTimeMs;
}

export function projectClipTimelineTime(timeMs: number, clip: ClipRegion): number {
	let heldBeforeMs = 0;
	let resumedSourceMs: number | undefined;
	for (const span of getClipFreezeTimelineSpans(clip)) {
		if (timeMs < span.startMs) break;
		if (timeMs < span.endMs) return span.sourceMs;
		// Playback resumes at the held source even if the timeline boundary rounded.
		// A second hold starting here takes precedence.
		if (timeMs === span.endMs) resumedSourceMs = span.sourceMs;
		heldBeforeMs += span.durationMs;
	}
	if (resumedSourceMs !== undefined) return resumedSourceMs;

	return (
		getClipSourceStartMs(clip) + (timeMs - clip.startMs - heldBeforeMs) * getSafeClipSpeed(clip)
	);
}

/** Preserve sub-millisecond boundaries until each caller chooses how to round. */
export function projectClipSourceTime(timeMs: number, clip: ClipRegion): number {
	let heldBeforeMs = 0;
	for (const span of getClipFreezeTimelineSpans(clip)) {
		if (span.sourceMs >= timeMs) break;
		heldBeforeMs += span.durationMs;
	}

	return (
		clip.startMs + (timeMs - getClipSourceStartMs(clip)) / getSafeClipSpeed(clip) + heldBeforeMs
	);
}

export function mapTimelineTimeToSourceTime(timeMs: number, clips: ClipRegion[]): number {
	const roundedTimeMs = Math.round(timeMs);
	const sortedClips = sortClipRegions(clips);

	for (const clip of sortedClips) {
		if (timeMs < clip.startMs || timeMs >= clip.endMs) {
			continue;
		}

		return Math.round(projectClipTimelineTime(roundedTimeMs, clip));
	}

	if (sortedClips.length === 0) {
		return roundedTimeMs;
	}

	return mapNearestClipBoundary(roundedTimeMs, sortedClips, "timeline");
}

export function mapSourceTimeToTimelineTime(timeMs: number, clips: ClipRegion[]): number {
	const roundedTimeMs = Math.round(timeMs);
	const sortedClips = sortClipRegions(clips);

	for (const clip of sortedClips) {
		const sourceStartMs = getClipSourceStartMs(clip);
		const sourceEndMs = getClipSourceEndMs(clip);
		if (timeMs < sourceStartMs || timeMs >= sourceEndMs) {
			continue;
		}

		return Math.round(projectClipSourceTime(roundedTimeMs, clip));
	}

	if (sortedClips.length === 0) {
		return roundedTimeMs;
	}

	return mapNearestClipBoundary(roundedTimeMs, sortedClips, "source");
}

export function findClipAtTimelineTime(timeMs: number, clips: ClipRegion[]): ClipRegion | null {
	return (
		sortClipRegions(clips).find((clip) => timeMs >= clip.startMs && timeMs < clip.endMs) ?? null
	);
}

export function extendAutoFullTrackClip(
	clips: ClipRegion[],
	autoClipId: string | null,
	previousAutoEndMs: number | null,
	nextTotalDurationMs: number,
): ClipRegion[] | null {
	if (
		!autoClipId ||
		!Number.isFinite(previousAutoEndMs) ||
		!Number.isFinite(nextTotalDurationMs) ||
		nextTotalDurationMs <= (previousAutoEndMs ?? 0) ||
		clips.length !== 1
	) {
		return null;
	}

	const [clip] = clips;
	if (
		clip.id !== autoClipId ||
		clip.startMs !== 0 ||
		clip.speed !== 1 ||
		clip.endMs !== previousAutoEndMs
	) {
		return null;
	}

	return [{ ...clip, endMs: nextTotalDurationMs }];
}

/** Convert clip regions (kept segments) to trim regions (gaps to remove). */
export function clipsToTrims(clips: ClipRegion[], totalDurationMs: number): TrimRegion[] {
	if (clips.length === 0) return [];
	// Clips are ordered on the timeline, but a moved clip keeps its source
	// in-point, so timeline order says nothing about source order. Walk the
	// source ranges the clips claim and trim whatever is left uncovered.
	const coveredSpans = clips
		.map((clip) => ({
			startMs: getClipSourceStartMs(clip),
			endMs: getClipSourceEndMs(clip),
		}))
		.filter((span) => span.endMs > span.startMs)
		.sort((left, right) => left.startMs - right.startMs);
	const trims: TrimRegion[] = [];
	let cursor = 0;
	let trimId = 1;
	for (const span of coveredSpans) {
		if (span.startMs > cursor) {
			trims.push({ id: `trim-gap-${trimId++}`, startMs: cursor, endMs: span.startMs });
		}
		cursor = Math.max(cursor, span.endMs);
	}
	if (cursor < totalDurationMs) {
		trims.push({ id: `trim-gap-${trimId++}`, startMs: cursor, endMs: totalDurationMs });
	}
	return trims;
}

/** Convert legacy trim regions to clip regions (complement). */
export function trimsToClips(trims: TrimRegion[], totalDurationMs: number): ClipRegion[] {
	if (trims.length === 0) return [{ id: "clip-1", startMs: 0, endMs: totalDurationMs, speed: 1 }];
	const sorted = [...trims].sort((a, b) => a.startMs - b.startMs);
	const clips: ClipRegion[] = [];
	let cursor = 0;
	let clipId = 1;
	for (const trim of sorted) {
		if (trim.startMs > cursor) {
			clips.push({ id: `clip-${clipId++}`, startMs: cursor, endMs: trim.startMs, speed: 1 });
		}
		cursor = Math.max(cursor, trim.endMs);
	}
	if (cursor < totalDurationMs) {
		clips.push({ id: `clip-${clipId++}`, startMs: cursor, endMs: totalDurationMs, speed: 1 });
	}
	return clips;
}

export type AnnotationType = "shortcut" | "text" | "image" | "figure" | "blur";
/** How a mask hides the source: a soft blur or coarse pixel blocks. */
export type BlurMode = "blur" | "pixelate";
export const BLUR_ANNOTATION_STRENGTH = 20;
export const BASE_PREVIEW_WIDTH = 1920;
export const BASE_PREVIEW_HEIGHT = 1080;

export type ArrowDirection =
	| "up"
	| "down"
	| "left"
	| "right"
	| "up-right"
	| "up-left"
	| "down-right"
	| "down-left";

export interface FigureData {
	arrowDirection: ArrowDirection;
	color: string;
	strokeWidth: number;
}

export interface AnnotationPosition {
	x: number;
	y: number;
}

export interface AnnotationSize {
	width: number;
	height: number;
}

export interface AnnotationTextStyle {
	color: string;
	backgroundColor: string;
	fontSize: number; // pixels
	fontFamily: string;
	fontWeight: "normal" | "bold";
	fontStyle: "normal" | "italic";
	textDecoration: "none" | "underline";
	textAlign: "left" | "center" | "right";
	borderRadius: number;
}

function getDefaultAnnotationFontFamily() {
	return '"SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif';
}

export function getDefaultCaptionFontFamily() {
	return '"SF Pro Text", "SF Pro Display", "Helvetica Neue", sans-serif';
}

export type ShortcutStyle = "flat" | "raised" | "keyboard";
export interface AnnotationRegion {
	shortcutStyle?: ShortcutStyle;
	maskGroup?: import("./annotations/tracking").MaskGroup;
	maskTrack?: import("./annotations/tracking").MaskTrack;
	motion?: import("./annotationMotion").TimelineMotion;
	id: string;
	startMs: number;
	endMs: number;
	type: AnnotationType;
	content: string; // Active text or image payload
	textContent?: string; // Inactive text draft
	imageContent?: string; // Inactive image draft
	position: AnnotationPosition;
	size: AnnotationSize;
	style: AnnotationTextStyle;
	zIndex: number;
	trackIndex?: number;
	figureData?: FigureData;
	blurIntensity?: number;
	blurColor?: string;
	/** Defaults to `"blur"`. */
	blurMode?: BlurMode;
}

export const DEFAULT_ANNOTATION_POSITION: AnnotationPosition = {
	x: 50,
	y: 50,
};

export const DEFAULT_ANNOTATION_SIZE: AnnotationSize = {
	width: 30,
	height: 20,
};

export const DEFAULT_ANNOTATION_STYLE: AnnotationTextStyle = {
	color: "#000000",
	backgroundColor: "transparent",
	fontSize: 32,
	fontFamily: getDefaultAnnotationFontFamily(),
	fontWeight: "bold",
	fontStyle: "normal",
	textDecoration: "none",
	textAlign: "center",
	borderRadius: 8,
};

export const DEFAULT_FIGURE_DATA: FigureData = {
	arrowDirection: "right",
	color: "#2563EB",
	strokeWidth: 4,
};

export interface CropRegion {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const DEFAULT_CROP_REGION: CropRegion = {
	x: 0,
	y: 0,
	width: 1,
	height: 1,
};

export const ADVANCED_VERTICAL_PADDING_MAX = 250;

export interface Padding {
	top: number;
	bottom: number;
	left: number;
	right: number;
	linked?: boolean;
}

export const DEFAULT_PADDING: Padding = {
	top: 0,
	bottom: 0,
	left: 0,
	right: 0,
	linked: true,
};

/** Window captures look best framed on the wallpaper; screen captures fill the canvas. */
export const DEFAULT_WINDOW_PADDING: Padding = {
	top: 25,
	bottom: 25,
	left: 25,
	right: 25,
	linked: true,
};

export type CaptureSourceKind = "screen" | "window";

export function getDefaultPaddingForCaptureSource(kind: CaptureSourceKind | null): Padding {
	return kind === "window" ? DEFAULT_WINDOW_PADDING : DEFAULT_PADDING;
}
export type {
	SourceAudioTrackSetting,
	SourceAudioTrackSettings,
} from "@/components/video-editor/audio/audioTypes";

export interface AudioRegion {
	id: string;
	startMs: number;
	endMs: number;
	audioPath: string;
	/** Offset into the audio file where playback begins (set by trimming the region start). */
	sourceStartMs?: number;
	volume: number;
	normalize?: boolean;
	trackIndex?: number;
}

export function getAudioRegionEarliestStartMs(
	region: Pick<AudioRegion, "startMs" | "sourceStartMs">,
): number {
	return Math.max(0, region.startMs - (region.sourceStartMs ?? 0));
}

export interface CaptionVariant {
	language: string;
	text: string;
	words?: CaptionCueWord[];
}

export interface CaptionCue {
	/** Active text and words render normally. Inactive languages stay on the source cue. */
	language?: string;
	alternates?: CaptionVariant[];
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	words?: CaptionCueWord[];
}

export interface CaptionCueWord {
	text: string;
	startMs: number;
	endMs: number;
	leadingSpace?: boolean;
}

export type AutoCaptionAnimation = "none" | "fade" | "rise" | "pop";
export type AutoCaptionStyle =
	| "classic"
	| "tiktok"
	| "karaoke"
	| "minimal"
	| "neon"
	| "paper"
	| "reveal"
	| "serif"
	| "hormozi"
	| "beast"
	| "hustle"
	| "box"
	| "softAi"
	| "poppin"
	| "aliAbdaal"
	| "imanLuxury"
	| "crimsonPop"
	| "yellowBox"
	| "karaokeBlue"
	| "neonTube"
	| "cyber"
	| "podcast"
	| "vox"
	| "sunset"
	| "aurora"
	| "arcade"
	| "doodle"
	| "shorts"
	| "hormoziBox"
	| "aliPill"
	| "karaokeBox"
	| "typewriter"
	| "wave"
	| "slideIn"
	| "dreamy"
	| "stamp"
	| "retro3d"
	| "handwritten"
	| "lowerThird"
	| "headline"
	| "shake"
	| "classicBox"
	| "cinema"
	| "flip"
	| "drop"
	| "beatSync"
	| "punch";

export interface AutoCaptionSettings {
	/** Legacy style IDs remain supported when reopening older projects. */
	style?: AutoCaptionStyle;
	enabled: boolean;
	/** Show the hover ghost on the timeline caption track for click-to-add. */
	timelineQuickAdd: boolean;
	language: string;
	fontFamily: string;
	fontSize: number;
	bottomOffset: number;
	horizontalPosition: number;
	maxWidth: number;
	maxRows: number;
	animationStyle: AutoCaptionAnimation;
	boxRadius: number;
	textColor: string;
	inactiveTextColor: string;
	backgroundOpacity: number;
}

export const DEFAULT_AUTO_CAPTION_SETTINGS: AutoCaptionSettings = {
	style: "reveal",
	enabled: false,
	timelineQuickAdd: true,
	language: "auto",
	fontFamily: getDefaultCaptionFontFamily(),
	fontSize: 30,
	bottomOffset: 3,
	horizontalPosition: 50,
	maxWidth: 62,
	maxRows: 1,
	animationStyle: "none",
	boxRadius: 8,
	textColor: "#FFFFFF",
	inactiveTextColor: "#FFFFFF",
	backgroundOpacity: 1,
};

export type PlaybackSpeed = 0.25 | 0.5 | 0.75 | 1.25 | 1.5 | 1.75 | 2;

export interface SpeedRegion {
	id: string;
	startMs: number;
	endMs: number;
	speed: PlaybackSpeed;
}

export const SPEED_OPTIONS: Array<{ speed: PlaybackSpeed; label: string }> = [
	{ speed: 0.25, label: "0.25×" },
	{ speed: 0.5, label: "0.5×" },
	{ speed: 0.75, label: "0.75×" },
	{ speed: 1.25, label: "1.25×" },
	{ speed: 1.5, label: "1.5×" },
	{ speed: 1.75, label: "1.75×" },
	{ speed: 2, label: "2×" },
];

export const DEFAULT_PLAYBACK_SPEED: PlaybackSpeed = 1.5;

export const ZOOM_DEPTH_SCALES: Record<ZoomDepth, number> = {
	1: 1.25,
	2: 1.5,
	3: 1.8,
	4: 2.2,
	5: 3.5,
	6: 5.0,
};

export const DEFAULT_ZOOM_DEPTH: ZoomDepth = 3;
export const DEFAULT_AUTO_ZOOM_DEPTH: ZoomDepth = DEFAULT_ZOOM_DEPTH;

export function clampFocusToDepth(focus: ZoomFocus, _depth: ZoomDepth): ZoomFocus {
	return {
		cx: clamp(focus.cx, 0, 1),
		cy: clamp(focus.cy, 0, 1),
	};
}

function clamp(value: number, min: number, max: number) {
	if (Number.isNaN(value)) return (min + max) / 2;
	return Math.min(max, Math.max(min, value));
}
