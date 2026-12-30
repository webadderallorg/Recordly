import { useEffect, useRef } from "react";
import {
	type DrawingBoard,
	type DrawingStroke,
	groupStrokesIntoBoards,
} from "@/shared/drawingStrokes";
import type { ClipRegion } from "../types";

interface Input {
	sourcePath: string | null;
	ready: boolean;
	isSavedProject: boolean;
	totalMs: number;
	clipRegions: ClipRegion[];
	cursorTelemetrySourcePath: string | null;
	recordingDrawings: DrawingStroke[];
	/** Source path whose telemetry finished loading, so retries do not look like an empty take. */
	recordingDrawingsLoadedSourcePath: string | null;
	onDrawingBoards: (boards: DrawingBoard[]) => void;
}

/** Returns false while media or the recording's sidecar data is still loading. */
export function applyRecordedDrawings(input: Input): boolean {
	if (!input.ready || !input.sourcePath || !Number.isFinite(input.totalMs) || input.totalMs <= 0)
		return false;
	if (input.isSavedProject) return true;
	// Strokes are timed against the recording, so only place them on an unedited take.
	const clip = input.clipRegions[0];
	if (
		!clip ||
		input.cursorTelemetrySourcePath !== input.sourcePath ||
		input.recordingDrawingsLoadedSourcePath !== input.sourcePath
	)
		return false;
	// The previous source's clip may still be visible while the new duration settles.
	if (input.clipRegions.length === 1 && Math.abs(clip.endMs - input.totalMs) > 1) return false;
	if (
		input.clipRegions.length !== 1 ||
		clip.startMs !== 0 ||
		(clip.sourceStartMs ?? 0) !== 0 ||
		(clip.speed ?? 1) !== 1
	)
		return true;
	const boards = groupStrokesIntoBoards(input.recordingDrawings, Math.round(input.totalMs));
	if (boards.length > 0) input.onDrawingBoards(boards);
	return true;
}

export function useAutoApplyDrawings(input: Input) {
	const checked = useRef(new Set<string>());
	useEffect(() => {
		if (!input.sourcePath || checked.current.has(input.sourcePath)) return;
		// Latch per source so undo, deleting a drawing or an autosave never brings it back.
		if (applyRecordedDrawings(input)) checked.current.add(input.sourcePath);
	}, [input]);
}
