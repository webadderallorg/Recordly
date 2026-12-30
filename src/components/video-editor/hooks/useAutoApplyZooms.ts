import type { Span } from "dnd-timeline";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { shouldDeferAnnouncements } from "@/lib/focusMode";
import { subscribeToFocusMode } from "@/lib/focusModeSync";
import type { ZoomPresentationOptions } from "../timeline/core/zoomPresentation";
import {
	buildManualRecordingZoomRegions,
	type RecordingZoomMarker,
} from "../timeline/recordingZoomMarkers";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";
import type { ClipRegion, CursorTelemetryPoint, ZoomFocus, ZoomMode, ZoomRegion } from "../types";

interface Input {
	enabled: boolean;
	sourcePath: string | null;
	ready: boolean;
	isSavedProject: boolean;
	totalMs: number;
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	cursorTelemetry: CursorTelemetryPoint[];
	cursorTelemetrySourcePath: string | null;
	recordingZoomMarkers: RecordingZoomMarker[];
	motion?: ZoomPresentationOptions;
	onZoomSuggested: (span: Span, focus: ZoomFocus, mode?: ZoomMode) => string;
}

/** Returns false while media or matching cursor data is still hydrating. */
export function applyAutomaticZooms(input: Input, onAdded?: (ids: string[]) => void): boolean {
	if (!input.ready || !input.sourcePath || !Number.isFinite(input.totalMs) || input.totalMs <= 0)
		return false;
	if (input.isSavedProject || input.zoomRegions.length > 0) return true;
	// Imported sequences get new media paths too. Only start on an unedited take;
	// adding/trimming clips while telemetry loads must preserve the user's timeline.
	const clip = input.clipRegions[0];
	if (!clip) return false;
	if (
		input.clipRegions.length !== 1 ||
		clip.startMs !== 0 ||
		Math.abs(clip.endMs - input.totalMs) > 1 ||
		(clip.sourceStartMs ?? 0) !== 0 ||
		(clip.speed ?? 1) !== 1
	)
		return true;
	if (input.cursorTelemetrySourcePath !== input.sourcePath) return false;
	const manual = buildManualRecordingZoomRegions(
		input.recordingZoomMarkers,
		Math.round(input.totalMs),
	);
	if (manual.length > 0) {
		for (const region of manual) {
			input.onZoomSuggested({ start: region.start, end: region.end }, region.focus, "manual");
		}
		return true;
	}
	if (!input.enabled) return input.cursorTelemetry.length > 0;
	if (input.cursorTelemetry.length < 2) return false;
	const result = buildInteractionZoomSuggestions({
		cursorTelemetry: input.cursorTelemetry,
		clipRegions: input.clipRegions,
		totalMs: input.totalMs,
		motion: input.motion,
	});
	const ids = result.suggestions.map(({ focus, ...span }) => input.onZoomSuggested(span, focus));
	if (ids.length) onAdded?.(ids);
	return true;
}

type Controls = {
	setEnabled: (enabled: boolean) => void;
	removeZooms: (ids: readonly string[]) => void;
};

export function useAutoApplyZooms(input: Input & Controls) {
	const checked = useRef(new Set<string>());
	const deferred = useSyncExternalStore(
		subscribeToFocusMode,
		shouldDeferAnnouncements,
		shouldDeferAnnouncements,
	);
	const [batch, setBatch] = useState<{
		source: string;
		ids: string[];
		regions?: ZoomRegion[];
	} | null>(null);
	const { sourcePath, isSavedProject, setEnabled, removeZooms, zoomRegions, enabled } = input;
	useEffect(() => {
		if (!sourcePath || checked.current.has(sourcePath)) return;
		// Latch per source through StrictMode, undo, preference changes and autosaves.
		if (applyAutomaticZooms(input, (ids) => setBatch({ source: sourcePath, ids })))
			checked.current.add(sourcePath);
	}, [input, sourcePath]);

	useEffect(() => {
		if (!batch) return;
		// Only fresh takes create batches. A saved timeline can reuse both the path and zoom IDs.
		// Timeline edits replace the regions array. Never offer a delayed action
		// that would remove zooms the user has since edited.
		if (
			isSavedProject ||
			!enabled ||
			batch.source !== sourcePath ||
			(batch.regions && batch.regions !== zoomRegions)
		) {
			setBatch(null);
			return;
		}
		if (!batch.regions) {
			setBatch({ ...batch, regions: zoomRegions });
			return;
		}
		if (deferred) return;
		let active = true;
		const count = batch.ids.length;
		const message =
			count === 1
				? translate(
						"timeline.zoom.automaticOne",
						"Added 1 interaction-based zoom suggestion",
					)
				: translate(
						"timeline.zoom.automaticMany",
						"Added {{count}} interaction-based zoom suggestions",
						{ count },
					);
		const id = toast.success(message, {
			duration: 9000,
			action: {
				label: translate("timeline.zoom.stopAutomatic", "Turn off"),
				onClick: () => {
					if (!active) return;
					active = false;
					setEnabled(false);
					removeZooms(batch.ids);
					setBatch(null);
				},
			},
			onDismiss: () => {
				if (active) setBatch(null);
			},
		});
		return () => {
			active = false;
			toast.dismiss(id);
		};
	}, [
		batch,
		sourcePath,
		isSavedProject,
		setEnabled,
		removeZooms,
		deferred,
		zoomRegions,
		enabled,
	]);
}
