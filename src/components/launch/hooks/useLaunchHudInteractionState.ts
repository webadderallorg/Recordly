import { type MouseEvent, type RefObject, useCallback, useEffect, useRef } from "react";
import {
	HUD_MOUSE_PASSTHROUGH_RECHECK_EVENT,
	type HudMousePassthroughRecheckDetail,
	isHudInteractiveElement,
	isHudInteractivePoint,
} from "../hudMousePassthrough";

export function useLaunchHudInteractionState({
	openId,
	interactionKey = "",
	isHudDraggingRef,
	isWebcamPreviewDraggingRef,
	webcamPreviewDragStartRef,
}: {
	openId: string | null;
	interactionKey?: string;
	isHudDraggingRef: RefObject<boolean>;
	isWebcamPreviewDraggingRef: RefObject<boolean>;
	webcamPreviewDragStartRef: RefObject<unknown>;
}) {
	const isMouseOverHudRef = useRef(false);
	const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
	const lastIgnoreStateRef = useRef<boolean | null>(null);
	const rafRef = useRef<number | null>(null);
	const settleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastInteractionStateKeyRef = useRef<string | null>(null);
	const interactionStateKey = `${openId ?? ""}:${interactionKey}`;

	const clearScheduledWork = useCallback(() => {
		if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(rafRef.current);
		}
		rafRef.current = null;
		if (settleTimeoutRef.current !== null) {
			clearTimeout(settleTimeoutRef.current);
			settleTimeoutRef.current = null;
		}
	}, []);

	const applyIgnoreMouse = useCallback((ignore: boolean) => {
		if (lastIgnoreStateRef.current === ignore) {
			return;
		}
		lastIgnoreStateRef.current = ignore;
		window.electronAPI?.hudOverlaySetIgnoreMouse?.(ignore);
	}, []);

	const isDragActive = useCallback(() => {
		return Boolean(
			isHudDraggingRef.current ||
				isWebcamPreviewDraggingRef.current ||
				webcamPreviewDragStartRef.current,
		);
	}, [isHudDraggingRef, isWebcamPreviewDraggingRef, webcamPreviewDragStartRef]);

	const evaluateAtPoint = useCallback(
		(clientX: number, clientY: number) => {
			const interactive = isDragActive() || isHudInteractivePoint(clientX, clientY);
			isMouseOverHudRef.current = interactive;
			applyIgnoreMouse(!interactive);
			return interactive;
		},
		[applyIgnoreMouse, isDragActive],
	);

	const evaluateFromLastPointer = useCallback(() => {
		if (isDragActive()) {
			isMouseOverHudRef.current = true;
			applyIgnoreMouse(false);
			return;
		}
		const pointer = lastPointerRef.current;
		if (!pointer) {
			return;
		}
		evaluateAtPoint(pointer.clientX, pointer.clientY);
	}, [applyIgnoreMouse, evaluateAtPoint, isDragActive]);

	const scheduleEvaluateFromLastPointer = useCallback(() => {
		if (rafRef.current !== null) {
			return;
		}
		const run = () => {
			rafRef.current = null;
			evaluateFromLastPointer();
		};
		if (typeof requestAnimationFrame === "function") {
			rafRef.current = requestAnimationFrame(run);
		} else {
			run();
		}
	}, [evaluateFromLastPointer]);

	useEffect(() => {
		const updatePointer = (event: { clientX?: number; clientY?: number }) => {
			if (
				typeof event.clientX === "number" &&
				typeof event.clientY === "number" &&
				Number.isFinite(event.clientX) &&
				Number.isFinite(event.clientY)
			) {
				lastPointerRef.current = { clientX: event.clientX, clientY: event.clientY };
			}
		};

		const handlePointerEvent = (event: { clientX?: number; clientY?: number }) => {
			updatePointer(event);
			scheduleEvaluateFromLastPointer();
		};

		const handleImmediatePointerEvent = (event: {
			clientX?: number;
			clientY?: number;
			target?: EventTarget | null;
		}) => {
			updatePointer(event);
			const target = event.target;
			if (target instanceof Element && isHudInteractiveElement(target)) {
				isMouseOverHudRef.current = true;
				applyIgnoreMouse(false);
				return;
			}
			evaluateFromLastPointer();
		};

		const handleRecheck = (event: Event) => {
			const detail = (event as CustomEvent<HudMousePassthroughRecheckDetail>).detail;
			if (
				typeof detail?.clientX === "number" &&
				typeof detail?.clientY === "number" &&
				Number.isFinite(detail.clientX) &&
				Number.isFinite(detail.clientY)
			) {
				lastPointerRef.current = { clientX: detail.clientX, clientY: detail.clientY };
			}
			lastIgnoreStateRef.current = null;
			evaluateFromLastPointer();
		};

		const handleMouseLeave = (event?: Event) => {
			const mouseEvent = event as globalThis.MouseEvent | undefined;
			const relatedTarget = mouseEvent?.relatedTarget;
			if (relatedTarget instanceof Node) {
				return;
			}
			if (isDragActive()) {
				return;
			}
			if (
				typeof mouseEvent?.clientX === "number" &&
				typeof mouseEvent?.clientY === "number" &&
				Number.isFinite(mouseEvent.clientX) &&
				Number.isFinite(mouseEvent.clientY)
			) {
				evaluateAtPoint(mouseEvent.clientX, mouseEvent.clientY);
				return;
			}
			isMouseOverHudRef.current = false;
			applyIgnoreMouse(true);
		};

		const handleBlur = () => {
			if (isDragActive()) {
				return;
			}
			lastPointerRef.current = null;
			isMouseOverHudRef.current = false;
			applyIgnoreMouse(true);
		};

		const handleVisibilityChange = () => {
			if (document.visibilityState === "hidden" && !isDragActive()) {
				lastPointerRef.current = null;
				isMouseOverHudRef.current = false;
				applyIgnoreMouse(true);
			}
		};

		const handleFocus = () => {
			lastIgnoreStateRef.current = null;
			evaluateFromLastPointer();
		};

		window.addEventListener("mousemove", handlePointerEvent, { passive: true });
		window.addEventListener("pointermove", handlePointerEvent, { passive: true });
		window.addEventListener("mouseover", handleImmediatePointerEvent, { passive: true });
		window.addEventListener("pointerdown", handleImmediatePointerEvent, { passive: true });
		window.addEventListener("click", handleImmediatePointerEvent, { passive: true });
		window.addEventListener("mouseout", handleMouseLeave, { passive: true });
		window.addEventListener("blur", handleBlur);
		window.addEventListener("focus", handleFocus);
		window.addEventListener(HUD_MOUSE_PASSTHROUGH_RECHECK_EVENT, handleRecheck);
		document.addEventListener("mouseleave", handleMouseLeave);
		document.addEventListener("visibilitychange", handleVisibilityChange);

		return () => {
			window.removeEventListener("mousemove", handlePointerEvent);
			window.removeEventListener("pointermove", handlePointerEvent);
			window.removeEventListener("mouseover", handleImmediatePointerEvent);
			window.removeEventListener("pointerdown", handleImmediatePointerEvent);
			window.removeEventListener("click", handleImmediatePointerEvent);
			window.removeEventListener("mouseout", handleMouseLeave);
			window.removeEventListener("blur", handleBlur);
			window.removeEventListener("focus", handleFocus);
			window.removeEventListener(HUD_MOUSE_PASSTHROUGH_RECHECK_EVENT, handleRecheck);
			document.removeEventListener("mouseleave", handleMouseLeave);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			clearScheduledWork();
		};
	}, [
		applyIgnoreMouse,
		clearScheduledWork,
		evaluateAtPoint,
		evaluateFromLastPointer,
		isDragActive,
		scheduleEvaluateFromLastPointer,
	]);

	useEffect(() => {
		// Re-evaluate when the HUD layout/state changes (popover opens, bar switches
		// mode, webcam preview mounts) even if the pointer is stationary. Do not
		// force the whole overlay interactive just because a popover is open.
		if (lastInteractionStateKeyRef.current === interactionStateKey) {
			return;
		}
		lastInteractionStateKeyRef.current = interactionStateKey;
		lastIgnoreStateRef.current = null;
		scheduleEvaluateFromLastPointer();
		if (settleTimeoutRef.current !== null) {
			clearTimeout(settleTimeoutRef.current);
		}
		settleTimeoutRef.current = setTimeout(() => {
			settleTimeoutRef.current = null;
			evaluateFromLastPointer();
		}, 120);

		return () => {
			if (settleTimeoutRef.current !== null) {
				clearTimeout(settleTimeoutRef.current);
				settleTimeoutRef.current = null;
			}
		};
	}, [interactionStateKey, evaluateFromLastPointer, scheduleEvaluateFromLastPointer]);

	const beginInteractiveHudAction = useCallback(() => {
		isMouseOverHudRef.current = true;
		lastIgnoreStateRef.current = null;
		applyIgnoreMouse(false);
	}, [applyIgnoreMouse]);

	const handleHudMouseEnter = useCallback(() => {
		isMouseOverHudRef.current = true;
		lastIgnoreStateRef.current = null;
		applyIgnoreMouse(false);
	}, [applyIgnoreMouse]);

	const handleHudMouseLeave = useCallback(
		(event: MouseEvent<HTMLDivElement>) => {
			const nextTarget = event.relatedTarget;
			if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
				return;
			}
			scheduleEvaluateFromLastPointer();
		},
		[scheduleEvaluateFromLastPointer],
	);

	return {
		handleHudMouseEnter,
		handleHudMouseLeave,
		beginInteractiveHudAction,
	};
}
