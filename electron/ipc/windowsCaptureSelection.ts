export type WindowsCaptureSourceArea = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type WindowsCaptureSourceLike = {
	id?: string;
	display_id?: string;
	sourceType?: string;
	area?: WindowsCaptureSourceArea;
};

export type WindowsCaptureDisplayBounds = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type WindowsCaptureDisplayLike = {
	id: number;
	bounds: WindowsCaptureDisplayBounds;
	scaleFactor?: number;
};

export type ResolvedWindowsCaptureDisplay = {
	displayId: number;
	bounds: WindowsCaptureDisplayBounds;
	scaleFactor: number;
};

/** Display-relative physical pixels with even extents, ready for H.264. */
export type WindowsCaptureRegion = {
	x: number;
	y: number;
	width: number;
	height: number;
};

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
			scaleFactor: number;
			/** Set for area sources: the recorded part of the display. */
			region?: WindowsCaptureRegion;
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

function isWindowCaptureSource(source: WindowsCaptureSourceLike | null | undefined) {
	return source?.sourceType === "window" || source?.id?.startsWith("window:") === true;
}

function isAreaCaptureSource(source: WindowsCaptureSourceLike | null | undefined) {
	return source?.sourceType === "area" || source?.id?.startsWith("area:") === true;
}

/**
 * Converts a display-relative area from DIP to even physical pixels using that
 * display's scale, so the recording maps onto screen pixels one to one and is
 * never resampled. Returns null when nothing usable remains.
 */
export function convertDipAreaToPhysicalRegion(
	area: WindowsCaptureSourceArea | null | undefined,
	display:
		| (Pick<WindowsCaptureDisplayLike, "bounds"> & { scaleFactor?: number })
		| null
		| undefined,
): WindowsCaptureRegion | null {
	if (!area || !display) return null;
	const scale = display.scaleFactor || 1;
	const x = Math.max(0, Math.round((area.x - display.bounds.x) * scale));
	const y = Math.max(0, Math.round((area.y - display.bounds.y) * scale));
	let width = Math.round(area.width * scale);
	let height = Math.round(area.height * scale);
	width -= width % 2;
	height -= height % 2;
	// Keep the region inside the display even if the source geometry drifted.
	const displayWidth = Math.round(display.bounds.width * scale);
	const displayHeight = Math.round(display.bounds.height * scale);
	width = Math.min(width, displayWidth - x);
	height = Math.min(height, displayHeight - y);
	width -= width % 2;
	height -= height % 2;
	if (width < 2 || height < 2) return null;
	return { x, y, width, height };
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
		scaleFactor: matchedDisplay.scaleFactor ?? 1,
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

	const resolvedDisplay = resolveWindowsCaptureDisplay(source, allDisplays, primaryDisplay);
	if (isAreaCaptureSource(source)) {
		const region = convertDipAreaToPhysicalRegion(source?.area, resolvedDisplay);
		if (!region) {
			return { kind: "invalid-area" };
		}
		return {
			kind: "display",
			...resolvedDisplay,
			region,
		};
	}
	return {
		kind: "display",
		...resolvedDisplay,
	};
}
