import { springTiming } from "@/lib/uiSpring";

export function animateProjectOpen(button: Element) {
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	const thumbnail = button.querySelector("img");
	if (!thumbnail?.complete || !thumbnail.naturalWidth) return;

	const { left, top, width, height } = thumbnail.getBoundingClientRect();
	if (!width || !height) return;
	const { innerWidth, innerHeight } = window;
	const x = (innerWidth - width) / 2 - left;
	const y = (innerHeight - height) / 2 - top;
	const scale = 1.2 * Math.max(innerWidth / width, innerHeight / height);

	// Keep the still above both views while Home hands off to the ready editor.
	const overlay = document.createElement("div");
	overlay.className = "project-open-overlay";
	overlay.setAttribute("aria-hidden", "true");
	const image = document.createElement("img");
	image.src = thumbnail.currentSrc;
	image.alt = "";
	Object.assign(image.style, {
		left: `${left}px`,
		top: `${top}px`,
		width: `${width}px`,
		height: `${height}px`,
		borderRadius: getComputedStyle(button).borderRadius,
	});
	overlay.append(image);
	document.body.append(overlay);

	const duration = 520;
	image.animate(
		[
			{ transform: "translate(0px, 0px) scale(1)" },
			{ transform: `translate(${x}px, ${y}px) scale(${scale})` },
		],
		{ duration, easing: springTiming.easing, fill: "forwards" },
	);
	const fade = image.animate([{ opacity: 1 }, { opacity: 0 }], {
		duration,
		fill: "forwards",
	});
	void fade.finished.then(
		() => overlay.remove(),
		() => overlay.remove(),
	);
}
