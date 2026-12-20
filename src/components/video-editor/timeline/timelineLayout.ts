export const TIMELINE_AXIS_HEIGHT_PX = 36;
export const TIMELINE_ROW_MIN_HEIGHT_PX = 32;
export const TIMELINE_CLIP_ROW_HEIGHT_PX = TIMELINE_ROW_MIN_HEIGHT_PX * 2;
export const TIMELINE_COMPACT_TRACK_LIMIT = 4;
export const TIMELINE_PANEL_BOTTOM_PADDING_PX = 16;

function normalizeRowCount(rowCount: number) {
	if (!Number.isFinite(rowCount)) {
		return 0;
	}

	return Math.max(0, Math.floor(rowCount));
}

export function getTimelineRowsMinHeightPx(rowCount: number) {
	const count = normalizeRowCount(rowCount);
	// Two lanes fit at full height. With more lanes, only the last hovered track is full height.
	return count
		? TIMELINE_CLIP_ROW_HEIGHT_PX +
				(count === 2 ? 2 : count - 1) * TIMELINE_ROW_MIN_HEIGHT_PX +
				count * 2
		: 0;
}

export function getTimelineContentMinHeightPx(rowCount: number) {
	return TIMELINE_AXIS_HEIGHT_PX + getTimelineRowsMinHeightPx(rowCount);
}

export function getCompactTimelineMinHeightPx(rowCount: number) {
	const compactRowCount = Math.min(TIMELINE_COMPACT_TRACK_LIMIT, normalizeRowCount(rowCount));
	return Math.max(
		188,
		getTimelineContentMinHeightPx(compactRowCount) + TIMELINE_PANEL_BOTTOM_PADDING_PX,
	);
}
