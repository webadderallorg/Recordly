import type { Range, Span } from "dnd-timeline";
import { CLIP_ROW_ID, SHORTCUT_ROW_ID } from "../core/constants";
import type { ClipSequenceSpan, TimelineRegionSpan } from "../core/timelineTypes";

export interface DndEngineConfig {
	totalMs: number;
	minItemDurationMs: number;
	minVisibleRangeMs: number;
	allRegionSpans: TimelineRegionSpan[];
	hasOverlap: (newSpan: Span, excludeId?: string, rowId?: string) => boolean;
}

export function clampSpanToBounds(
	span: Span,
	config: Pick<DndEngineConfig, "totalMs" | "minItemDurationMs">,
): Span {
	const { totalMs, minItemDurationMs } = config;
	const rawDuration = Math.max(span.end - span.start, 0);
	const normalizedStart = Number.isFinite(span.start) ? span.start : 0;

	if (totalMs === 0) {
		const minDuration = Math.max(minItemDurationMs, 1);
		const duration = Math.max(rawDuration, minDuration);
		const start = Math.max(0, normalizedStart);
		return { start, end: start + duration };
	}

	const minDuration = Math.min(Math.max(minItemDurationMs, 1), totalMs);
	const duration = Math.min(Math.max(rawDuration, minDuration), totalMs);
	const start = Math.max(0, Math.min(normalizedStart, totalMs - duration));
	return { start, end: start + duration };
}

export function clampRange(
	candidate: Range,
	config: Pick<DndEngineConfig, "totalMs" | "minVisibleRangeMs">,
): Range {
	const { totalMs, minVisibleRangeMs } = config;
	if (totalMs === 0) {
		const minSpan = Math.max(minVisibleRangeMs, 1);
		const span = Math.max(candidate.end - candidate.start, minSpan);
		const start = Math.max(0, Math.min(candidate.start, candidate.end - span));
		return { start, end: start + span };
	}

	const rawStart = Math.max(0, candidate.start);
	const rawEnd = candidate.end;
	const clampedEnd = Math.min(rawEnd, totalMs);
	const minSpan = Math.min(Math.max(minVisibleRangeMs, 1), totalMs);
	const desiredSpan = clampedEnd - rawStart;
	const span = Math.min(Math.max(desiredSpan, minSpan), totalMs);

	let finalStart = rawStart;
	let finalEnd = finalStart + span;
	if (finalEnd > totalMs) {
		finalEnd = totalMs;
		finalStart = Math.max(0, finalEnd - span);
	}

	return { start: finalStart, end: finalEnd };
}

export function getSiblingSpans(
	activeItemId: string,
	rowId: string | undefined,
	allRegionSpans: TimelineRegionSpan[],
) {
	const activeItem = allRegionSpans.find((region) => region.id === activeItemId);
	const resolvedRowId = rowId ?? activeItem?.rowId;
	if (!resolvedRowId) {
		return [];
	}

	return allRegionSpans
		.filter((region) => region.id !== activeItemId && region.rowId === resolvedRowId)
		.sort((left, right) => left.start - right.start);
}

export function clampResizedSpanToNeighbours(
	span: Span,
	activeItemId: string,
	config: Pick<DndEngineConfig, "allRegionSpans" | "minItemDurationMs" | "totalMs">,
): Span {
	const { allRegionSpans, minItemDurationMs, totalMs } = config;
	const siblings = getSiblingSpans(activeItemId, undefined, allRegionSpans);
	const activeItem = allRegionSpans.find((region) => region.id === activeItemId);
	let { start, end } = span;

	for (const r of siblings) {
		if (end > r.start && start < r.start) {
			end = r.start;
		}
		if (start < r.end && end > r.end) {
			start = r.end;
		}
	}

	const minDur = Math.min(minItemDurationMs, totalMs || minItemDurationMs);
	if (end - start < minDur) {
		const resizedLeft = Boolean(
			activeItem && span.start !== activeItem.start && span.end === activeItem.end,
		);
		if (resizedLeft) {
			start = end - minDur;
		} else {
			end = start + minDur;
		}
	}

	return { start: Math.max(0, start), end: Math.min(end, totalMs || end) };
}

/** A primary-track drag inserts into the sequence; it never searches for empty time. */
function resolveClipSequenceDrag(
	activeItem: TimelineRegionSpan,
	siblings: TimelineRegionSpan[],
	proposedStart: number,
	resolvedSequenceIndex?: number,
): ClipSequenceSpan {
	const duration = activeItem.end - activeItem.start;
	const center = proposedStart + duration / 2;
	const movingRight = proposedStart > activeItem.start;
	// A drag preview already chose its insertion point. Its packed timestamp is
	// not a pointer position: resolving that timestamp again can select another
	// neighbor when the two clip durations differ, even by just a millisecond.
	const sequenceIndex =
		resolvedSequenceIndex !== undefined && Number.isInteger(resolvedSequenceIndex)
			? Math.max(0, Math.min(siblings.length, resolvedSequenceIndex))
			: siblings.filter((sibling) => {
					const siblingCenter = (sibling.start + sibling.end) / 2;
					return movingRight ? siblingCenter <= center : siblingCenter < center;
				}).length;
	const start = siblings
		.slice(0, sequenceIndex)
		.reduce((sum, sibling) => sum + sibling.end - sibling.start, 0);
	return { start, end: start + duration, sequenceIndex };
}

export function clampDraggedSpanToNeighbours(
	span: Span,
	activeItemId: string,
	rowId: string | undefined,
	config: Pick<DndEngineConfig, "allRegionSpans" | "minItemDurationMs" | "totalMs">,
): Span {
	const { allRegionSpans, minItemDurationMs, totalMs } = config;
	const activeItem = allRegionSpans.find((region) => region.id === activeItemId);
	if (!activeItem) {
		return clampSpanToBounds(span, { totalMs, minItemDurationMs });
	}

	const siblings = getSiblingSpans(activeItemId, rowId, allRegionSpans);
	const duration = Math.max(
		activeItem.end - activeItem.start,
		Math.min(minItemDurationMs, totalMs || minItemDurationMs),
	);
	const proposedStart = Number.isFinite(span.start) ? span.start : activeItem.start;

	if (activeItem.rowId === CLIP_ROW_ID && (rowId ?? activeItem.rowId) === CLIP_ROW_ID) {
		return resolveClipSequenceDrag(activeItem, siblings, proposedStart);
	}

	const effectiveTotalMs = totalMs;

	const previousSibling = [...siblings]
		.reverse()
		.find((region) => region.end <= activeItem.start);
	const nextSibling = siblings.find((region) => region.start >= activeItem.end);
	const minStart = previousSibling ? previousSibling.end : 0;
	const maxStart = nextSibling
		? nextSibling.start - duration
		: effectiveTotalMs > 0
			? effectiveTotalMs - duration
			: proposedStart;

	const start = Math.max(minStart, Math.min(proposedStart, maxStart));
	return clampSpanToBounds(
		{ start, end: start + duration },
		{ totalMs: effectiveTotalMs, minItemDurationMs },
	);
}

export function resolveResizeEnd(
	activeItemId: string,
	updatedSpan: Span,
	config: Pick<
		DndEngineConfig,
		"totalMs" | "minItemDurationMs" | "allRegionSpans" | "hasOverlap"
	>,
): Span | null {
	if (!Number.isFinite(updatedSpan.start) || !Number.isFinite(updatedSpan.end)) return null;

	const { totalMs, minItemDurationMs, allRegionSpans, hasOverlap } = config;
	const activeItem = allRegionSpans.find((region) => region.id === activeItemId);
	const resizedStart =
		activeItem && updatedSpan.start !== activeItem.start && updatedSpan.end === activeItem.end;
	if (activeItem?.rowId === CLIP_ROW_ID) {
		// Source limits are enforced by the clip command. Negative left edges and
		// extension beyond the old sequence end reveal trimmed source before repacking.
		const minDuration = Math.max(1, minItemDurationMs);
		return resizedStart
			? {
					start: Math.min(updatedSpan.start, updatedSpan.end - minDuration),
					end: updatedSpan.end,
				}
			: {
					start: updatedSpan.start,
					end: Math.max(updatedSpan.end, updatedSpan.start + minDuration),
				};
	}
	if (resizedStart && activeItem?.minResizeStartMs !== undefined) {
		// Audio left trims are bounded by the file start and the preceding
		// region. Moving the right edge would also change which audio plays.
		const earliestStart = getSiblingSpans(
			activeItemId,
			activeItem.rowId,
			allRegionSpans,
		).reduce(
			(start, sibling) =>
				sibling.end <= activeItem.start ? Math.max(start, sibling.end) : start,
			activeItem.minResizeStartMs,
		);
		const minDuration = Math.min(
			Math.max(1, minItemDurationMs),
			activeItem.end - activeItem.start,
		);
		const latestStart = activeItem.end - minDuration;
		if (earliestStart > latestStart || (totalMs > 0 && activeItem.end > totalMs)) return null;

		const span = {
			start: Math.max(earliestStart, Math.min(updatedSpan.start, latestStart)),
			end: activeItem.end,
		};
		return hasOverlap(span, activeItemId) ? null : span;
	}
	let clamped = clampSpanToBounds(updatedSpan, { totalMs, minItemDurationMs });
	const effectiveMinDuration =
		totalMs > 0 ? Math.min(minItemDurationMs, totalMs) : minItemDurationMs;
	if (clamped.end - clamped.start < effectiveMinDuration) {
		return null;
	}

	if (hasOverlap(clamped, activeItemId)) {
		clamped = clampSpanToBounds(
			clampResizedSpanToNeighbours(clamped, activeItemId, {
				allRegionSpans,
				minItemDurationMs,
				totalMs,
			}),
			{ totalMs, minItemDurationMs },
		);
		if (hasOverlap(clamped, activeItemId)) {
			return null;
		}
	}

	return clamped;
}

export function resolveDragEnd(
	activeItemId: string,
	updatedSpan: ClipSequenceSpan,
	proposedRowId: string,
	config: Pick<
		DndEngineConfig,
		"allRegionSpans" | "totalMs" | "minItemDurationMs" | "hasOverlap"
	>,
	resolveTargetRowId?: (id: string, proposedRowId: string) => string,
): { span: ClipSequenceSpan; rowId: string } | null {
	const { allRegionSpans, totalMs, hasOverlap } = config;
	const resolvedRowId = resolveTargetRowId?.(activeItemId, proposedRowId) ?? proposedRowId;

	const activeItem = allRegionSpans.find((r) => r.id === activeItemId);
	const originalDuration = activeItem
		? activeItem.end - activeItem.start
		: updatedSpan.end - updatedSpan.start;
	const dragSpan: Span = { start: updatedSpan.start, end: updatedSpan.start + originalDuration };
	if (activeItem?.rowId === CLIP_ROW_ID && resolvedRowId === CLIP_ROW_ID) {
		const proposedStart = Number.isFinite(updatedSpan.start)
			? updatedSpan.start
			: activeItem.start;
		return {
			span: resolveClipSequenceDrag(
				activeItem,
				getSiblingSpans(activeItemId, resolvedRowId, allRegionSpans),
				proposedStart,
				updatedSpan.sequenceIndex,
			),
			rowId: resolvedRowId,
		};
	}
	// Cuts and closely spaced presses can leave shortcuts shorter than the resize minimum.
	const minItemDurationMs =
		activeItem?.rowId === SHORTCUT_ROW_ID && originalDuration > 0
			? Math.min(config.minItemDurationMs, originalDuration)
			: config.minItemDurationMs;
	let clamped = clampSpanToBounds(dragSpan, { totalMs, minItemDurationMs });
	if (hasOverlap(clamped, activeItemId, resolvedRowId)) {
		clamped = clampDraggedSpanToNeighbours(clamped, activeItemId, resolvedRowId, {
			allRegionSpans,
			minItemDurationMs,
			totalMs,
		});
		if (hasOverlap(clamped, activeItemId, resolvedRowId)) {
			return null;
		}
	}

	return { span: clamped, rowId: resolvedRowId };
}
