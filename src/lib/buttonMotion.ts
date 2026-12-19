import "./buttonMotion.css";

const POINTER_PULL = 2;

export function pointerOffset(target: HTMLElement, event: PointerEvent, bounds?: DOMRect) {
	const box = target.getBoundingClientRect();
	if (!box.width || !box.height) return "";
	const x = ((event.clientX - box.left) / box.width - 0.5) * 2;
	const y = ((event.clientY - box.top) / box.height - 0.5) * 2;
	const strength = POINTER_PULL / Math.max(1, Math.hypot(x, y));
	const dx = x * strength;
	const dy = y * strength;
	if (!bounds) return `${dx}px ${dy}px`;
	const boundedX = Math.max(
		Math.min(0, bounds.left - box.left),
		Math.min(Math.max(0, bounds.right - box.right), dx),
	);
	const boundedY = Math.max(
		Math.min(0, bounds.top - box.top),
		Math.min(Math.max(0, bounds.bottom - box.bottom), dy),
	);
	return `${boundedX}px ${boundedY}px`;
}

// Shared by direct HeroUI imports, wrappers and portals. Custom controls can
// opt in with motion-surface. Media tiles have their own glass treatment.
const surfaces = ["button.button", ".toggle-button", ".tag", ".tabs__tab", ".motion-surface"].join(
	", ",
);
const excluded = [
	".wallpaper-tile",
	".wallpaper-tile-action",
	".wallpaper-upload-tile",
	"[data-sliding-highlight-ready] .button--ghost",
	"[data-sliding-highlight-ready] .toggle-button--ghost",
].join(", ");

export function installButtonMotion() {
	const motion = matchMedia(
		"(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
	);
	let active: HTMLElement | undefined;
	const reset = () => {
		if (!active) return;
		active.style.removeProperty("--button-pull");
		active.removeEventListener("pointermove", move);
		active.removeEventListener("pointerleave", reset);
		active.removeEventListener("pointercancel", reset);
		active = undefined;
	};
	const move = (event: PointerEvent) => {
		if (!active || event.pointerType !== "mouse") return;
		active.style.setProperty("--button-pull", pointerOffset(active, event));
	};
	const enter = (event: PointerEvent) => {
		if (!motion.matches || event.pointerType !== "mouse" || !(event.target instanceof Element))
			return;
		const button = event.target.closest<HTMLElement>(surfaces);
		if (button === active) return;
		reset();
		if (
			!button ||
			button.matches(excluded) ||
			button.matches(
				':disabled, [aria-disabled="true"], [data-disabled="true"], [data-pending="true"]',
			)
		)
			return;
		// Keep the backing layer mounted after leave so it can ease back to rest.
		button.setAttribute("data-motion-surface", "");
		active = button;
		button.addEventListener("pointermove", move, { passive: true });
		button.addEventListener("pointerleave", reset);
		button.addEventListener("pointercancel", reset);
		move(event);
	};
	window.addEventListener("pointerover", enter, true);
	window.addEventListener("blur", reset);
	motion.addEventListener("change", reset);
	return () => {
		reset();
		window.removeEventListener("pointerover", enter, true);
		window.removeEventListener("blur", reset);
		motion.removeEventListener("change", reset);
	};
}
