import type { Range } from "dnd-timeline";
import {
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type WheelEvent,
} from "react";
import {
	createInitialRange,
	normalizeWheelDeltaToPixels,
	resizeTimelineRange,
	scaleTimelineRange,
} from "../core/time";

interface UseTimelineRangeParams {
	totalMs: number;
	minimumSpanMs: number;
	sourceKey?: string | null;
	timelineContainerRef: RefObject<HTMLDivElement | null>;
	onZoomPositionChange?: (position: number | null) => void;
}

export interface TimelineWheelPanDeltaInput {
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	shiftKey?: boolean;
	ctrlKey?: boolean;
	metaKey?: boolean;
	canScrollVertically?: boolean;
}

export function resolveTimelineWheelPanDeltaPx({
	deltaX,
	deltaY,
	deltaMode,
	shiftKey = false,
	ctrlKey = false,
	metaKey = false,
	canScrollVertically = true,
}: TimelineWheelPanDeltaInput) {
	if ((ctrlKey || metaKey) && !shiftKey) {
		return 0;
	}

	if (Math.abs(deltaX) > 0) {
		return normalizeWheelDeltaToPixels(deltaX, deltaMode);
	}

	if ((shiftKey || !canScrollVertically) && Math.abs(deltaY) > 0) {
		return normalizeWheelDeltaToPixels(deltaY, deltaMode);
	}

	return 0;
}

export function useTimelineRange({
	totalMs,
	minimumSpanMs,
	sourceKey,
	timelineContainerRef,
	onZoomPositionChange,
}: UseTimelineRangeParams) {
	const [range, setRange] = useState<Range>(() => createInitialRange(totalMs));
	const previousTimeline = useRef({ totalMs, sourceKey });

	useEffect(() => {
		const previous = previousTimeline.current;
		previousTimeline.current = { totalMs, sourceKey };
		if (previous.sourceKey !== sourceKey) {
			setRange(createInitialRange(totalMs));
		} else if (previous.totalMs !== totalMs) {
			setRange((current) =>
				resizeTimelineRange(current, previous.totalMs, totalMs, minimumSpanMs),
			);
		}
	}, [minimumSpanMs, sourceKey, totalMs]);

	const clampedRange = useMemo(
		() => scaleTimelineRange(range, totalMs, minimumSpanMs, 1),
		[range, totalMs, minimumSpanMs],
	);

	const maxZoom = Math.max(1, totalMs / minimumSpanMs);
	const visibleSpan = Math.max(1, clampedRange.end - clampedRange.start);
	const zoom = Math.max(1, Math.min(maxZoom, totalMs / visibleSpan));
	const zoomPosition =
		maxZoom > 1 ? Math.round((Math.log(zoom) / Math.log(maxZoom)) * 10000) / 10000 : null;
	useEffect(() => {
		onZoomPositionChange?.(zoomPosition);
	}, [zoomPosition, onZoomPositionChange]);

	const setZoomPosition = useCallback(
		(position: number) => {
			if (maxZoom <= 1) return;
			// Equal slider travel gives equal relative changes in magnification.
			const span = totalMs / maxZoom ** position;
			setRange((previous) => {
				const factor = span / Math.max(1, previous.end - previous.start);
				return scaleTimelineRange(previous, totalMs, minimumSpanMs, factor);
			});
		},
		[maxZoom, minimumSpanMs, totalMs],
	);

	const panTimelineRange = useCallback(
		(deltaMs: number) => {
			if (!Number.isFinite(deltaMs) || deltaMs === 0 || totalMs <= 0) {
				return;
			}

			setRange((previous) => {
				const visibleSpan = Math.max(1, previous.end - previous.start);
				const maxStart = Math.max(0, totalMs - visibleSpan);
				const nextStart = Math.max(0, Math.min(previous.start + deltaMs, maxStart));
				return { start: nextStart, end: nextStart + visibleSpan };
			});
		},
		[totalMs],
	);

	const handleTimelineWheel = useCallback(
		(event: WheelEvent<HTMLDivElement>) => {
			if (((event.ctrlKey || event.metaKey) && !event.shiftKey) || totalMs <= 0) {
				return;
			}

			const container = timelineContainerRef.current;
			const horizontalDeltaPx = resolveTimelineWheelPanDeltaPx({
				deltaX: event.deltaX,
				deltaY: event.deltaY,
				deltaMode: event.deltaMode,
				shiftKey: event.shiftKey,
				ctrlKey: event.ctrlKey,
				metaKey: event.metaKey,
				canScrollVertically: container
					? container.scrollHeight > container.clientHeight + 1
					: true,
			});

			if (horizontalDeltaPx === 0) {
				return;
			}

			const containerWidth = container?.clientWidth ?? 0;
			const visibleRangeMs = clampedRange.end - clampedRange.start;
			if (containerWidth <= 0 || visibleRangeMs <= 0) {
				return;
			}

			event.preventDefault();
			const deltaMs = (horizontalDeltaPx / containerWidth) * visibleRangeMs;
			panTimelineRange(deltaMs);
		},
		[clampedRange.end, clampedRange.start, panTimelineRange, timelineContainerRef, totalMs],
	);

	return {
		range,
		setRange,
		clampedRange,
		handleTimelineWheel,
		setZoomPosition,
	};
}
