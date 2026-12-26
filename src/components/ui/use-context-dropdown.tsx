import { type KeyboardEvent, type MouseEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { focusContextTrigger } from "@/lib/pointerFocus";

export function isContextMenuKey(event: KeyboardEvent) {
	return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

export function isMenuTextTarget(target: EventTarget | null) {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable || Boolean(target.closest("input, textarea, select")))
	);
}

/** Use the same dropdown from its button, a pointer, or a focused item. */
export function useContextDropdown() {
	const [isOpen, setIsOpen] = useState(false);
	const [point, setPoint] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
	const triggerRef = useRef<HTMLSpanElement>(null);

	const openAt = (event: MouseEvent | KeyboardEvent, target: HTMLElement) => {
		event.preventDefault();
		event.stopPropagation();
		const keyboard = "key" in event || (event.clientX === 0 && event.clientY === 0);
		focusContextTrigger(target, keyboard);
		const { left, bottom } = target.getBoundingClientRect();
		setPoint({
			x: keyboard ? left : event.clientX,
			y: keyboard ? bottom : event.clientY,
			keyboard,
		});
		setIsOpen(true);
	};

	return {
		openAt,
		dropdownProps: {
			isOpen,
			onOpenChange: (open: boolean) => {
				setIsOpen(open);
				if (!open) setPoint(null);
			},
		},
		popoverProps: point ? { triggerRef, offset: 4, shouldSkipAnimation: point.keyboard } : {},
		anchor: point
			? createPortal(
					<span
						ref={triggerRef}
						aria-hidden
						className="pointer-events-none fixed size-px"
						style={{ left: point.x, top: point.y }}
					/>,
					document.body,
				)
			: null,
	};
}
