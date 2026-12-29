import {
	getClipSourceStartMs,
	getClipSourceEndMs,
	mapSourceTimeToTimelineTime,
} from "../../../types";
import type { Span } from "dnd-timeline";
import { useCallback, useMemo } from "react";
import type {
	ClipRegion,
	CursorTelemetryPoint,
	TypingTelemetryPoint,
	ZoomFocus,
	ZoomRegion,
} from "../../../types";
import { DEFAULT_ZOOM_BLOCK_DURATION_MS } from "../../core/constants";
import type { ZoomPresentationOptions } from "../../core/zoomPresentation";
import { buildInteractionZoomSuggestions } from "../../zoomSuggestionUtils";
import {
	buildTypingZoomSuggestions,
	resolveTypingZoomDepth,
} from "../../typingZoomSuggestionUtils";
import { timelineNotifications } from "../utils/timelineNotifications";

interface UseTimelineZoomActionsParams {
	timeline: {
		videoDuration: number;
		totalMs: number;
		currentTimeMs: number;
	};
	regions: {
		zoom: ZoomRegion[];
		clip: ClipRegion[];
	};
	cursorTelemetry: CursorTelemetryPoint[];
	zoomPresentationOptions?: ZoomPresentationOptions;
	typingTelemetry?: TypingTelemetryPoint[];
	onZoomAdded: (span: Span) => void;
	onZoomSuggested?: (
		span: Span,
		focus: ZoomFocus,
		mode?: ZoomRegion["mode"],
		depth?: ZoomRegion["depth"],
	) => void;
}

export function useTimelineZoomActions({
	timeline,
	regions,
	cursorTelemetry,
	zoomPresentationOptions,
	typingTelemetry = [],
	onZoomAdded,
	onZoomSuggested,
}: UseTimelineZoomActionsParams) {
	const { videoDuration, totalMs, currentTimeMs } = timeline;
	const { zoom: zoomRegions, clip: clipRegions } = regions;
	const defaultRegionDurationMs = useMemo(() => Math.min(1000, totalMs), [totalMs]);
	const defaultZoomDurationMs = Math.min(DEFAULT_ZOOM_BLOCK_DURATION_MS, totalMs);

	const canPlaceZoomAtMs = useCallback(
		(startMs: number) => {
			if (!videoDuration || videoDuration === 0 || totalMs === 0) {
				return false;
			}

			const defaultDuration = defaultZoomDurationMs;
			if (defaultDuration <= 0) {
				return false;
			}

			const startPos = Math.max(0, Math.min(startMs, totalMs));
			const activeClip =
				clipRegions.length === 0
					? { startMs: 0, endMs: totalMs }
					: clipRegions.find((clip) => startPos >= clip.startMs && startPos < clip.endMs);
			if (!activeClip) {
				return false;
			}

			const sorted = [...zoomRegions].sort((a, b) => a.startMs - b.startMs);
			const nextRegion = sorted.find((region) => region.startMs > startPos);
			const gapToNextClipEdge = activeClip.endMs - startPos;
			const gapToNextRegion = nextRegion ? nextRegion.startMs - startPos : gapToNextClipEdge;
			const availableDuration = Math.min(gapToNextClipEdge, gapToNextRegion);

			const isOverlapping = sorted.some(
				(region) => startPos >= region.startMs && startPos < region.endMs,
			);

			return !isOverlapping && availableDuration >= defaultDuration;
		},
		[videoDuration, totalMs, defaultZoomDurationMs, clipRegions, zoomRegions],
	);

	const addZoomAtMs = useCallback(
		(startMs: number) => {
			if (!videoDuration || videoDuration === 0 || totalMs === 0) {
				return;
			}

			const defaultDuration = defaultZoomDurationMs;
			if (defaultDuration <= 0) {
				return;
			}

			const startPos = Math.max(0, Math.min(startMs, totalMs));
			if (!canPlaceZoomAtMs(startPos)) {
				timelineNotifications.error(
					"Cannot place zoom here",
					"Zoom already exists here or there is not enough room before the next zoom or clip end.",
				);
				return;
			}

			onZoomAdded({ start: startPos, end: startPos + defaultDuration });
		},
		[videoDuration, totalMs, defaultZoomDurationMs, canPlaceZoomAtMs, onZoomAdded],
	);

	const handleAddZoom = useCallback(() => {
		if (!videoDuration || videoDuration === 0 || totalMs === 0) {
			return;
		}

		addZoomAtMs(currentTimeMs);
	}, [videoDuration, totalMs, currentTimeMs, addZoomAtMs]);

	// The prompt takes over click-to-add, so only offer it for an actionable batch.
	// Keep playback and unrelated appearance changes out of the telemetry scan.
	const { zoomInDurationMs, zoomOutDurationMs } = zoomPresentationOptions ?? {};
	const hasHandler = Boolean(onZoomSuggested);
	const emptyTrackSuggestions = useMemo(() => {
		if (!hasHandler || !videoDuration || zoomRegions.length || cursorTelemetry.length < 2)
			return null;
		return buildInteractionZoomSuggestions({
			cursorTelemetry,
			clipRegions,
			totalMs,
			motion: { zoomInDurationMs, zoomOutDurationMs },
		});
	}, [
		hasHandler,
		videoDuration,
		zoomRegions.length,
		cursorTelemetry,
		clipRegions,
		totalMs,
		zoomInDurationMs,
		zoomOutDurationMs,
	]);

	const handleSuggestZooms = useCallback(() => {
		if (!videoDuration || videoDuration === 0 || totalMs === 0) {
			return;
		}

		if (!onZoomSuggested) {
			timelineNotifications.error("Zoom suggestion handler unavailable");
			return;
		}

		if (cursorTelemetry.length < 2) {
			timelineNotifications.info(
				"No cursor telemetry available",
				"Record a screencast first to generate cursor-based suggestions.",
			);
			return;
		}

		const result =
			emptyTrackSuggestions ??
			buildInteractionZoomSuggestions({
				cursorTelemetry,
				clipRegions,
				totalMs,
				motion: zoomPresentationOptions,
				reservedSpans: zoomRegions
					.map((region) => ({ start: region.startMs, end: region.endMs }))
					.sort((a, b) => a.start - b.start),
			});

		if (result.status === "no-telemetry") {
			timelineNotifications.info(
				"No usable cursor telemetry",
				"The recording does not include enough cursor movement data.",
			);
			return;
		}

		if (result.status === "no-interactions") {
			timelineNotifications.info(
				"No clear interaction moments found",
				"Try a recording with pauses or clicks around important actions.",
			);
			return;
		}

		if (result.status === "no-slots" || result.suggestions.length === 0) {
			timelineNotifications.info(
				"No auto-zoom slots available",
				"Detected dwell points overlap existing zoom regions.",
			);
			return;
		}

		for (const { focus, ...span } of result.suggestions) {
			onZoomSuggested(span, focus);
		}

		timelineNotifications.success(
			`Added ${result.suggestions.length} interaction-based zoom suggestion${result.suggestions.length === 1 ? "" : "s"}`,
		);
	}, [
		videoDuration,
		totalMs,
		onZoomSuggested,
		cursorTelemetry,
		clipRegions,
		zoomPresentationOptions,
		emptyTrackSuggestions,
		zoomRegions,
	]);

	const handleSuggestTypingZooms = useCallback(() => {
		if (!videoDuration || videoDuration === 0 || totalMs === 0) {
			return;
		}

		if (!onZoomSuggested) {
			timelineNotifications.error("Zoom suggestion handler unavailable");
			return;
		}

		if (typingTelemetry.length === 0) {
			timelineNotifications.info(
				"No typing telemetry available",
				"Record a screencast while typing to generate typing-based zoom suggestions.",
			);
			return;
		}

		const result = buildTypingZoomSuggestions({
			// Like click suggestions, project retained source events through every
			// matching clip, including duplicates, and ignore trimmed-out events.
			typingTelemetry: clipRegions.length
				? clipRegions.flatMap((clip) => {
						const start = getClipSourceStartMs(clip);
						const end = getClipSourceEndMs(clip);
						return typingTelemetry
							.filter(({ timeMs }) => timeMs >= start && timeMs < end)
							.map((sample) => ({
								...sample,
								timeMs: mapSourceTimeToTimelineTime(sample.timeMs, [clip]),
							}));
					})
				: typingTelemetry,
			totalMs,
			reservedSpans: zoomRegions
				.map((region) => ({ start: region.startMs, end: region.endMs }))
				.sort((a, b) => a.start - b.start),
		});

		if (result.status !== "ok" || result.suggestions.length === 0) {
			timelineNotifications.info(
				"No clear typing moments found",
				"Try a recording with longer stretches of typing, or with existing zoom regions removed.",
			);
			return;
		}

		for (const suggestion of result.suggestions) {
			onZoomSuggested(
				{ start: suggestion.start, end: suggestion.end },
				suggestion.focus,
				"auto",
				resolveTypingZoomDepth(suggestion.keyCount),
			);
		}

		timelineNotifications.success(
			`Added ${result.suggestions.length} typing-based zoom suggestion${result.suggestions.length === 1 ? "" : "s"}`,
		);
	}, [videoDuration, totalMs, onZoomSuggested, typingTelemetry, clipRegions, zoomRegions]);

	return {
		defaultRegionDurationMs,
		canPlaceZoomAtMs,
		addZoomAtMs,
		handleAddZoom,
		handleSuggestZooms,
		onApplyAutoZooms: emptyTrackSuggestions?.suggestions.length
			? handleSuggestZooms
			: undefined,
		handleSuggestTypingZooms,
	};
}
