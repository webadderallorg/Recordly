import { isAreaCaptureSource, isWindowCaptureSource } from "../../src/shared/captureSourceKind";

import { validateAreaOnDisplay } from "./sourceArea";
import type { CaptureArea } from "./types";

export type WindowsCaptureSourceLike = {
	id?: string;
	display_id?: string;
	sourceType?: string;
	area?: CaptureArea;
};

export type WindowsCaptureDisplayBounds = CaptureArea;

export type WindowsCaptureDisplayLike = {
	id: number;
	bounds: WindowsCaptureDisplayBounds;
	scaleFactor?: number;
};

export type ResolvedWindowsCaptureDisplay = {
	displayId: number;
	bounds: WindowsCaptureDisplayBounds;
};

/** Display-relative physical pixels with even extents, ready for H.264. */
export type WindowsCaptureRegion = CaptureArea;

export function convertPhysicalBoundsToDip(
	bounds: WindowsCaptureDisplayBounds,
	convertPoint: (point: { x: number; y: number }) => { x: number; y: number },
): WindowsCaptureDisplayBounds {
	const topLeft = convertPoint({ x: bounds.x, y: bounds.y });
	const bottomRight = convertPoint({
		x: bounds.x + bounds.width,
		y: bounds.y + bounds.height,
	});

	return {
		x: topLeft.x,
		y: topLeft.y,
		width: Math.max(1, bottomRight.x - topLeft.x),
		height: Math.max(1, bottomRight.y - topLeft.y),
	};
}

export type ResolvedWindowsCaptureTarget =
	| {
			kind: "window";
			windowHandle: number;
	  }
	| {
			kind: "display";
			displayId: number;
			bounds: WindowsCaptureDisplayBounds;
			/** Set for area sources: the recorded part of the display. */
			region?: WindowsCaptureRegion & { maxEdgeRounding: number };
	  }
	| {
			kind: "invalid-area";
	  }
	| {
			kind: "invalid-window";
	  };

function parseDesktopCapturerWindowHandle(sourceId?: string) {
	if (!sourceId) {
		return null;
	}

	const match = sourceId.match(/^window:(\d+)/);
	if (!match) {
		return null;
	}

	const handle = Number.parseInt(match[1], 10);
	return Number.isFinite(handle) && handle > 0 ? handle : null;
}

/**
 * Converts a display-relative area from DIP to even physical pixels using that
 * display's scale, so the recording maps onto screen pixels one to one and is
 * never resampled. The original endpoints are intersected with the display
 * first, so an area wholly outside the display is rejected rather than moved
 * inside. Returns null when nothing usable remains.
 */
export function convertDipAreaToPhysicalRegion(
	area: CaptureArea | null | undefined,
	display: Pick<WindowsCaptureDisplayLike, "bounds" | "scaleFactor"> | null | undefined,
): WindowsCaptureRegion | null {
	if (!area || !display) return null;
	if (![area.x, area.y, area.width, area.height].every((value) => Number.isFinite(value))) {
		return null;
	}
	const scale = display.scaleFactor || 1;
	const displayWidth = Math.round(display.bounds.width * scale);
	const displayHeight = Math.round(display.bounds.height * scale);
	const left = Math.max(0, Math.round((area.x - display.bounds.x) * scale));
	const right = Math.min(
		displayWidth,
		Math.round((area.x + area.width - display.bounds.x) * scale),
	);
	const top = Math.max(0, Math.round((area.y - display.bounds.y) * scale));
	const bottom = Math.min(
		displayHeight,
		Math.round((area.y + area.height - display.bounds.y) * scale),
	);
	let width = right - left;
	let height = bottom - top;
	width -= width % 2;
	height -= height % 2;
	if (width < 2 || height < 2) return null;
	return { x: left, y: top, width, height };
}

export function resolveWindowsCaptureDisplay(
	source: WindowsCaptureSourceLike | null | undefined,
	allDisplays: WindowsCaptureDisplayLike[],
	primaryDisplay: WindowsCaptureDisplayLike,
): ResolvedWindowsCaptureDisplay {
	const requestedDisplayId = Number(source?.display_id);
	const primaryDisplayId = Number(primaryDisplay.id);
	const requestedOrPrimaryDisplayId =
		Number.isFinite(requestedDisplayId) && requestedDisplayId > 0
			? requestedDisplayId
			: primaryDisplayId;

	const matchedDisplay =
		allDisplays.find((display) => String(display.id) === String(requestedOrPrimaryDisplayId)) ??
		primaryDisplay;

	return {
		displayId: requestedOrPrimaryDisplayId,
		bounds: matchedDisplay.bounds,
	};
}

export function resolveWindowsCaptureTarget(
	source: WindowsCaptureSourceLike | null | undefined,
	allDisplays: WindowsCaptureDisplayLike[],
	primaryDisplay: WindowsCaptureDisplayLike,
): ResolvedWindowsCaptureTarget {
	if (isWindowCaptureSource(source)) {
		const windowHandle = parseDesktopCapturerWindowHandle(source?.id);
		if (windowHandle !== null) {
			return {
				kind: "window",
				windowHandle,
			};
		}

		return {
			kind: "invalid-window",
		};
	}

	if (isAreaCaptureSource(source)) {
		// An area is anchored to the display it was drawn on. When that display
		// is no longer connected, invalidate the pick instead of converting the
		// saved rectangle against the primary display's bounds.
		const holdingDisplay = allDisplays.find(
			(display) => String(display.id) === String(source?.display_id),
		);
		if (
			!holdingDisplay ||
			!source?.area ||
			!validateAreaOnDisplay(source.area, holdingDisplay)
		) {
			return { kind: "invalid-area" };
		}
		const region = convertDipAreaToPhysicalRegion(source.area, holdingDisplay);
		if (!region) {
			return { kind: "invalid-area" };
		}
		const scale = holdingDisplay.scaleFactor ?? 1;
		return {
			kind: "display",
			displayId: holdingDisplay.id,
			bounds: holdingDisplay.bounds,
			// A rounded-up display extent differs by less than one DIP. WGC
			// has the authoritative physical size and clamps only that excess.
			region: { ...region, maxEdgeRounding: scale === 1 ? 0 : Math.ceil(scale - 0.5) },
		};
	}
	return {
		kind: "display",
		...resolveWindowsCaptureDisplay(source, allDisplays, primaryDisplay),
	};
}
