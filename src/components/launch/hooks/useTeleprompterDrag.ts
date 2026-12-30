import { type PointerEvent, useCallback, useEffect, useRef } from "react";
import { getHudInteractiveBounds, isPointerOverHudSurface } from "../hudMousePassthrough";

type Position = { x: number; y: number };

export function useTeleprompterDrag(
	setDragging: (dragging: boolean, ignoreMouse: boolean) => void,
	offset: Position,
	move: (offset: Position) => void,
) {
	const dragRef = useRef<{
		pointerId: number;
		target: HTMLDivElement;
		origin: Position;
		last: Position;
	} | null>(null);

	const release = useCallback(
		(event?: PointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || (event && event.pointerId !== drag.pointerId)) return;
			dragRef.current = null;

			if (drag.target.hasPointerCapture(drag.pointerId))
				drag.target.releasePointerCapture(drag.pointerId);
			// Lost capture and cancellation can report synthetic (0,0) coordinates.
			const pointer =
				event?.type === "pointerup" ? { x: event.clientX, y: event.clientY } : drag.last;
			setDragging(
				false,
				!event ||
					!isPointerOverHudSurface(
						getHudInteractiveBounds(document),
						pointer.x,
						pointer.y,
					),
			);
		},
		[setDragging],
	);

	useEffect(() => {
		const onBlur = () => release();
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("blur", onBlur);
			release();
		};
	}, [release]);

	return {
		onPointerDown(event: PointerEvent<HTMLDivElement>) {
			if (
				dragRef.current ||
				event.button !== 0 ||
				(event.target as HTMLElement).closest("button")
			)
				return;
			event.preventDefault();
			event.currentTarget.setPointerCapture(event.pointerId);
			dragRef.current = {
				pointerId: event.pointerId,
				target: event.currentTarget,
				origin: { x: offset.x - event.clientX, y: offset.y - event.clientY },
				last: { x: event.clientX, y: event.clientY },
			};
			setDragging(true, false);
		},
		onPointerMove(event: PointerEvent<HTMLDivElement>) {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			drag.last = { x: event.clientX, y: event.clientY };
			move({ x: drag.origin.x + event.clientX, y: drag.origin.y + event.clientY });
		},
		onPointerUp: release,
		onPointerCancel: release,
		onLostPointerCapture: release,
	};
}
