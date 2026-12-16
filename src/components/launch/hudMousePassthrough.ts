export interface HudInteractiveBounds {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export const HUD_MOUSE_PASSTHROUGH_RECHECK_EVENT = "recordly:hud-mouse-passthrough-recheck";

export interface HudMousePassthroughRecheckDetail {
	clientX?: number;
	clientY?: number;
}

export const HUD_INTERACTIVE_SELECTOR =
	'[data-hud-interactive], .pointer-events-auto, [data-slot="toast"], [data-slot="popover-dialog"]';

export function requestHudMousePassthroughRecheck(
	detail: HudMousePassthroughRecheckDetail = {},
): void {
	if (typeof window === "undefined") {
		return;
	}
	window.dispatchEvent(
		new CustomEvent<HudMousePassthroughRecheckDetail>(HUD_MOUSE_PASSTHROUGH_RECHECK_EVENT, {
			detail,
		}),
	);
}

export function isHudInteractiveElement(target: Element | null | undefined): boolean {
	if (!target || typeof target.closest !== "function") {
		return false;
	}
	return Boolean(target.closest(HUD_INTERACTIVE_SELECTOR));
}

export function isHudInteractivePoint(
	clientX: number,
	clientY: number,
	doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): boolean {
	if (!doc || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
		return false;
	}
	const elements =
		typeof doc.elementsFromPoint === "function" ? doc.elementsFromPoint(clientX, clientY) : [];
	if (elements.length > 0) {
		return elements.some((element) => isHudInteractiveElement(element));
	}
	if (typeof doc.elementFromPoint !== "function") {
		return false;
	}
	return isHudInteractiveElement(doc.elementFromPoint(clientX, clientY));
}

export function mergeHudInteractiveBounds(
	bounds: Array<HudInteractiveBounds | null | undefined>,
): HudInteractiveBounds | null {
	const presentBounds = bounds.filter((value): value is HudInteractiveBounds => Boolean(value));
	if (presentBounds.length === 0) {
		return null;
	}

	return presentBounds.reduce((merged, current) => ({
		left: Math.min(merged.left, current.left),
		top: Math.min(merged.top, current.top),
		right: Math.max(merged.right, current.right),
		bottom: Math.max(merged.bottom, current.bottom),
	}));
}

export function shouldRestoreHudMousePassthroughAfterDrag(
	bounds: HudInteractiveBounds | null,
	clientX: number,
	clientY: number,
): boolean {
	if (!bounds) {
		return true;
	}

	return (
		clientX < bounds.left ||
		clientX > bounds.right ||
		clientY < bounds.top ||
		clientY > bounds.bottom
	);
}
