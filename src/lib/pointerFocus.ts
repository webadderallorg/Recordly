import "./pointerFocus.css";

let contextPointerTarget: HTMLElement | null = null;

export function focusContextTrigger(target: HTMLElement, keyboard: boolean) {
	contextPointerTarget = null;
	if (keyboard) target.removeAttribute("data-pointer-focus");
	target.focus({ preventScroll: true });
	if (!keyboard) contextPointerTarget = target;
}

/** Keep editor shortcuts from adding a ring to a mouse-focused control.
 * Tab releases the override before moving focus to another control.
 */
export function installPointerFocusGuard() {
	let pointerInput = false;
	let pointerFocused: HTMLElement | null = null;
	const clear = () => {
		pointerFocused?.removeAttribute("data-pointer-focus");
		pointerFocused = null;
	};
	const mark = (element: HTMLElement) => {
		// Text entry keeps its existing focus treatment, regardless of modality.
		if (
			element.matches("input, textarea, select, [role='textbox']") ||
			element.isContentEditable
		)
			return;
		pointerFocused = element;
		element.setAttribute("data-pointer-focus", "");
	};
	const onPointerDown = (event: MouseEvent) => {
		pointerInput = true;
		contextPointerTarget = null;
		clear();
		const active = document.activeElement;
		// Clicking an already-focused control does not emit another focusin.
		if (
			active instanceof HTMLElement &&
			event.target instanceof Node &&
			active.contains(event.target)
		)
			mark(active);
	};
	const onContextMenu = (event: MouseEvent) => {
		// A secondary click can reach the renderer without a matching pointerdown.
		// Leave keyboard-triggered context menus in keyboard modality.
		if (event.button === 2 || (event.button === 0 && event.ctrlKey)) onPointerDown(event);
	};
	const onFocusIn = (event: FocusEvent) => {
		clear();
		// Escape can restore focus to a pointer-opened menu's trigger after
		// keyboard input. Treat that restoration as part of the right click.
		const restoredContextTrigger = event.target === contextPointerTarget;
		if (restoredContextTrigger) contextPointerTarget = null;
		if (event.target instanceof HTMLElement && (pointerInput || restoredContextTrigger))
			mark(event.target);
	};
	const onFocusOut = (event: FocusEvent) => {
		if (event.target === pointerFocused) clear();
	};
	const onKeyDown = (event: KeyboardEvent) => {
		pointerInput = false;
		// Arrow keys and other editor shortcuts must not reveal a ring on the
		// control last clicked. Real focus changes still clear it via focusout.
		if (event.key === "Tab") {
			contextPointerTarget = null;
			clear();
		}
	};
	const onWindowBlur = () => {
		pointerInput = false;
		contextPointerTarget = null;
		clear();
	};
	window.addEventListener("pointerdown", onPointerDown, true);
	window.addEventListener("contextmenu", onContextMenu, true);
	window.addEventListener("focusin", onFocusIn, true);
	window.addEventListener("focusout", onFocusOut, true);
	window.addEventListener("keydown", onKeyDown, true);
	window.addEventListener("blur", onWindowBlur);
	return () => {
		contextPointerTarget = null;
		clear();
		window.removeEventListener("pointerdown", onPointerDown, true);
		window.removeEventListener("contextmenu", onContextMenu, true);
		window.removeEventListener("focusin", onFocusIn, true);
		window.removeEventListener("focusout", onFocusOut, true);
		window.removeEventListener("keydown", onKeyDown, true);
		window.removeEventListener("blur", onWindowBlur);
	};
}
