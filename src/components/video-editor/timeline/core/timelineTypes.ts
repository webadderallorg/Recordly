import type { Span } from "dnd-timeline";
import type { ShortcutBinding } from "@/lib/shortcuts";
import type { AnnotationType, ZoomMode } from "../../types";
import type { FilmstripHold } from "./filmstrip";

export interface ClipSequenceSpan extends Span {
	/** Insertion index after removing the active clip from the ordered sequence. */
	sequenceIndex?: number;
}

export interface TimelineRegionSpan {
	id: string;
	start: number;
	end: number;
	rowId: string;
	minResizeStartMs?: number;
}

export interface TimelineRegion {
	id: string;
	startMs: number;
	endMs: number;
}

export interface TimelineAudioRegion extends TimelineRegion {
	trackIndex?: number;
}

export interface TimelineShortcutBindings {
	addKeyframe: ShortcutBinding;
	addZoom: ShortcutBinding;
	splitClip: ShortcutBinding;
	trimStart: ShortcutBinding;
	trimEnd: ShortcutBinding;
	addAnnotation: ShortcutBinding;
	deleteSelected: ShortcutBinding;
	duplicateSelected: ShortcutBinding;
	playPause: ShortcutBinding;
}

export interface TimelineRenderItem {
	id: string;
	rowId: string;
	span: Span;
	sourceSpan?: Span;
	label: string;
	audioPath?: string;
	audioGain?: number;
	audioNormalize?: boolean;
	annotationType?: AnnotationType;
	zoomDepth?: number;
	zoomMode?: ZoomMode;
	speedValue?: number;
	showSourceAudio?: boolean;
	muted?: boolean;
	/** Freeze frame holds inside a clip, in ms relative to the clip's timeline start. */
	freezeSpans?: FilmstripHold[];
	variant: "zoom" | "trim" | "clip" | "annotation" | "speed" | "audio" | "caption";
}

export interface AudioPeaksData {
	durationMs: number;
	peaks: Float32Array;
}
