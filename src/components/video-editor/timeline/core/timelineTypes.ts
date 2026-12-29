import type { Span } from "dnd-timeline";
import type { ShortcutBinding } from "@/lib/shortcuts";
import type { AudioRegionPlaybackSegment, TimelineSpeedSpan } from "../../audio/audioRegionTiming";
import type { AnnotationType, ZoomMode } from "../../types";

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
	audioSegments?: AudioRegionPlaybackSegment[];
	audioSpeedSpans?: TimelineSpeedSpan[];
	annotationType?: AnnotationType;
	zoomDepth?: number;
	zoomMode?: ZoomMode;
	speedValue?: number;
	showSourceAudio?: boolean;
	muted?: boolean;
	variant: "zoom" | "trim" | "clip" | "annotation" | "speed" | "audio" | "caption";
}

export interface AudioPeaksData {
	durationMs: number;
	peaks: Float32Array;
}
