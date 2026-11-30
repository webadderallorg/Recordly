import { spring } from "motion";
import { type ComponentPropsWithoutRef, useId, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import "./sliding-highlight.css";

function offsetWithin(item: HTMLElement, group: HTMLElement) {
	let x = 0;
	let y = 0;
	for (let node: HTMLElement | null = item; node && node !== group; ) {
		x += node.offsetLeft;
		y += node.offsetTop;
		node = node.offsetParent as HTMLElement | null;
	}
	for (
		let parent = item.parentElement;
		parent && parent !== group;
		parent = parent.parentElement
	) {
		x -= parent.scrollLeft;
		y -= parent.scrollTop;
	}
	return { x, y };
}

const selected =
	'[data-selected="true"], [aria-selected="true"], [aria-current="page"], [aria-pressed="true"]';
const boxedControl =
	'.button:not(.button--ghost), .toggle-button--default, [data-slot="select-trigger"]';
const MAX_HIGHLIGHT_GAP = 32;
const HOVER_SPRING_DURATION = 250;
const HOVER_SPRING_FREQUENCY = 30;
const POINTER_MOTION_WINDOW = 100;
const HOVER_ENTRY_TRAVEL = 24;
const PREVIEW_GUTTER = HOVER_ENTRY_TRAVEL * 2;
const HOVER_ENTRY_OPACITY = 0.7;
const HOVER_ENTRY_MAX_VELOCITY = 12;

type Vector = { x: number; y: number };
const still: Vector = { x: 0, y: 0 };

let pointer: (Vector & { time: number }) | undefined;
let pointerMotion: { velocity: Vector; receivedAt: number; target: Node | null } | undefined;
let pointerSubscribers = 0;

function trackPointer(event: PointerEvent) {
	if (event.pointerType !== "mouse") return;
	const dx = pointer ? event.clientX - pointer.x : event.movementX;
	const dy = pointer ? event.clientY - pointer.y : event.movementY;
	if (dx || dy) {
		const elapsed = pointer ? event.timeStamp - pointer.time : 0;
		const rate = elapsed > 0 && elapsed < POINTER_MOTION_WINDOW ? 1000 / elapsed : 60;
		// Use delivery time for freshness so queued input can still direct the hover.
		pointerMotion = {
			velocity: { x: dx * rate, y: dy * rate },
			receivedAt: performance.now(),
			target: event.target instanceof Node ? event.target : null,
		};
	}
	pointer = { x: event.clientX, y: event.clientY, time: event.timeStamp };
}

function subscribeToPointerMotion() {
	if (pointerSubscribers++ === 0) {
		const options = { capture: true, passive: true };
		// Hover can change on pointer-over, before the corresponding pointer-move.
		window.addEventListener("pointerover", trackPointer, options);
		window.addEventListener("pointermove", trackPointer, options);
	}
	return () => {
		if (--pointerSubscribers !== 0) return;
		window.removeEventListener("pointerover", trackPointer, true);
		window.removeEventListener("pointermove", trackPointer, true);
		pointer = undefined;
		pointerMotion = undefined;
	};
}

type Indicator = {
	element: HTMLSpanElement;
	previous?: HTMLElement;
	destination?: string;
	animation?: Animation;
	hoverSpring?: { displacement: Vector; progress: ReturnType<typeof spring> };
};

function hoverSpringEasing(
	indicator: Indicator,
	displacement: Vector,
	pointerVelocity: Vector,
	entering: boolean,
) {
	const { animation, hoverSpring: previous } = indicator;
	const { x, y } = displacement;
	const time = animation?.currentTime;
	const distanceSquared = x * x + y * y;
	let projectedVelocity = Math.max(0, x * pointerVelocity.x + y * pointerVelocity.y);
	if (previous && typeof time === "number" && time < HOVER_SPRING_DURATION) {
		// Momentum is signed, so a quick reversal continues briefly along the old path.
		const velocity = previous.progress.velocity?.(time) ?? 0;
		projectedVelocity = velocity * (previous.displacement.x * x + previous.displacement.y * y);
	}
	const velocity = distanceSquared ? projectedVelocity / distanceSquared : 0;
	const frequency = HOVER_SPRING_FREQUENCY;
	const maxVelocity = entering ? HOVER_ENTRY_MAX_VELOCITY : frequency;
	const progress = spring({
		keyframes: [0, 1],
		stiffness: frequency ** 2,
		damping: 2 * frequency,
		velocity: Math.max(-frequency, Math.min(maxVelocity, velocity)),
	});
	indicator.hoverSpring = { displacement, progress };

	// Sample the spring once so the browser can animate the transform on the compositor.
	const samples = 30;
	const stops = Array.from({ length: samples - 1 }, (_, i) =>
		progress.next(((i + 1) * HOVER_SPRING_DURATION) / samples).value.toFixed(5),
	);
	return `linear(0, ${stops.join(", ")}, 1)`;
}

function areNeighbors(previous: HTMLElement, next: HTMLElement, group: HTMLElement) {
	const from = offsetWithin(previous, group);
	const to = offsetWithin(next, group);
	const gapX = Math.max(
		to.x - (from.x + previous.offsetWidth),
		from.x - (to.x + next.offsetWidth),
	);
	const gapY = Math.max(
		to.y - (from.y + previous.offsetHeight),
		from.y - (to.y + next.offsetHeight),
	);
	return (gapX <= MAX_HIGHLIGHT_GAP && gapY < 0) || (gapY <= MAX_HIGHLIGHT_GAP && gapX < 0);
}

export function SlidingHighlight({
	items = ":scope > button",
	selection = false,
	previewSelection = false,
}: {
	items?: string;
	selection?: boolean;
	previewSelection?: boolean;
}) {
	const ref = useRef<HTMLSpanElement>(null);
	const previewRef = useRef<HTMLSpanElement>(null);
	const cutoutRef = useRef<SVGRectElement>(null);
	const maskId = useId();
	useLayoutEffect(() => {
		const highlight = ref.current;
		const group = highlight?.parentElement;
		if (!highlight || !group) return;

		const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
		const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
		const tokens = getComputedStyle(highlight);
		const enterEasing = tokens.getPropertyValue("--ease-out-quint").trim() || "ease-out";
		const slideEasing = tokens.getPropertyValue("--ease-out-cubic").trim() || "ease-out";
		const main: Indicator = { element: highlight };
		const preview: Indicator | undefined =
			previewSelection && previewRef.current ? { element: previewRef.current } : undefined;
		const cutout = cutoutRef.current;
		let cutoutAnimation: Animation | undefined;
		const unsubscribe = !selection || preview ? subscribeToPointerMotion() : undefined;
		const clearCutout = () => {
			cutoutAnimation?.cancel();
			cutout?.removeAttribute("width");
		};

		const place = (
			indicator: Indicator,
			target: HTMLElement | undefined,
			controls: HTMLElement[],
			animate = true,
		) => {
			const { element, previous } = indicator;
			const selectionCutout = indicator === main ? cutout : null;
			const motion = animate && !reducedMotion.matches;
			if (!target) {
				if (element.hasAttribute("data-visible")) {
					const { opacity, transform } = getComputedStyle(element);
					indicator.animation?.cancel();
					indicator.hoverSpring = undefined;
					element.removeAttribute("data-visible");
					indicator.animation =
						motion && Number(opacity) > 0
							? element.animate(
									[
										{ opacity, transform },
										{ opacity: 0, transform },
									],
									{
										id: "highlight-exit",
										duration: 100,
										easing: enterEasing,
									},
								)
							: undefined;
					if (selectionCutout) {
						const exit = indicator.animation;
						if (exit) {
							cutoutAnimation?.cancel();
							selectionCutout.style.transform = transform;
							exit.onfinish = () => {
								if (indicator.animation === exit) clearCutout();
							};
						} else clearCutout();
					}
				}
				return;
			}

			const { x, y } = offsetWithin(target, group);
			const width = target.offsetWidth;
			const height = target.offsetHeight;
			if (!width || !height) return;
			const transform = `translate(${x}px, ${y}px)`;
			const nextDestination = `${transform} ${width} ${height}`;
			const wasVisible = element.hasAttribute("data-visible");
			if (!wasVisible || target !== previous || nextDestination !== indicator.destination) {
				const style = getComputedStyle(element);
				const opacity = Number(style.opacity);
				const springToHover =
					(!selection || indicator === preview) &&
					finePointer.matches &&
					target.matches('[data-hovered="true"]:not([data-focus-visible="true"])');
				// A selection moves within one list, so it always slides however far it travels.
				// Hover may still jump across gaps between unrelated controls.
				const tracksSelection = selection && indicator === main;
				const slide =
					motion &&
					previous &&
					previous !== target &&
					controls.includes(previous) &&
					(tracksSelection || springToHover || areNeighbors(previous, target, group)) &&
					(wasVisible || opacity > 0);
				const enter = motion && (!wasVisible || previous !== target);
				let from: Keyframe | undefined;
				let displacement: Vector | undefined;
				// Keep the approach when the hover state commits late for the same control.
				const enteredFromPointer =
					enter && !slide && target.contains(pointerMotion?.target ?? null);
				const impulse =
					springToHover &&
					pointerMotion &&
					(enteredFromPointer ||
						performance.now() - pointerMotion.receivedAt < POINTER_MOTION_WINDOW)
						? pointerMotion.velocity
						: still;
				if (slide) {
					// Sample the on-screen transform so a quick reversal starts from the current shape.
					const { a, d, e, f } = new DOMMatrixReadOnly(style.transform);
					from = {
						opacity,
						transform: `translate(${e}px, ${f}px) scale(${(element.offsetWidth * a) / width}, ${(element.offsetHeight * d) / height})`,
					};
					displacement = { x: x - e, y: y - f };
				} else if (enter) {
					const scale = 0.94;
					const inset = (1 - scale) / 2;
					const speed = Math.hypot(impulse.x, impulse.y);
					const travel = speed ? HOVER_ENTRY_TRAVEL / speed : 0;
					const startX = x + width * inset - impulse.x * travel;
					const lift = springToHover && !speed ? HOVER_ENTRY_TRAVEL / 2 : 0;
					const startY = y + height * inset - impulse.y * travel + lift;
					from = {
						opacity: springToHover ? HOVER_ENTRY_OPACITY : 0,
						transform: `translate(${startX}px, ${startY}px) scale(${scale})`,
					};
					displacement = { x: x - startX, y: y - startY };
				}
				const springEasing =
					springToHover && displacement
						? hoverSpringEasing(indicator, displacement, impulse, !slide)
						: undefined;
				if (!springEasing) indicator.hoverSpring = undefined;
				indicator.animation?.cancel();
				element.style.width = `${width}px`;
				element.style.height = `${height}px`;
				element.style.transform = transform;
				const targetStyle = getComputedStyle(target);
				element.style.borderRadius = targetStyle.borderRadius;
				element.setAttribute("data-visible", "");
				// Longer trips get a little more time so distant jumps glide instead of snapping.
				const slideDuration = displacement
					? Math.min(280, 180 + Math.hypot(displacement.x, displacement.y) * 0.25)
					: 180;
				const timing = {
					duration: springEasing ? HOVER_SPRING_DURATION : slide ? slideDuration : 150,
					easing: springEasing ?? (slide ? slideEasing : enterEasing),
				};
				indicator.animation = from
					? element.animate([from, { opacity: 1, transform }], {
							...timing,
							id: slide ? "highlight-slide" : "highlight-enter",
						})
					: undefined;
				if (selectionCutout) {
					cutoutAnimation?.cancel();
					const [rx, ry = rx] = targetStyle.borderTopLeftRadius.split(" ");
					selectionCutout.setAttribute("width", String(width));
					selectionCutout.setAttribute("height", String(height));
					selectionCutout.setAttribute(
						"rx",
						rx.endsWith("%") ? String((width * Number.parseFloat(rx)) / 100) : rx,
					);
					selectionCutout.setAttribute(
						"ry",
						ry.endsWith("%") ? String((height * Number.parseFloat(ry)) / 100) : ry,
					);
					selectionCutout.style.transform = transform;
					cutoutAnimation = from
						? selectionCutout.animate(
								[{ transform: from.transform }, { transform }],
								timing,
							)
						: undefined;
				}
				indicator.previous = target;
				indicator.destination = nextDestination;
			}
		};

		const refresh = (animate: boolean) => {
			const controls = Array.from(group.querySelectorAll<HTMLElement>(items));
			const current = selection
				? controls.find((control) => control.matches(selected))
				: undefined;
			const available = controls.filter(
				(control) =>
					!control.matches(boxedControl) &&
					!control.matches(':disabled, [aria-disabled="true"], [data-disabled="true"]'),
			);
			const active =
				available.find((control) => control.matches('[data-focus-visible="true"]')) ??
				(finePointer.matches
					? available.find((control) => control.matches('[data-hovered="true"]'))
					: undefined) ??
				available.find((control) => control.matches('[aria-expanded="true"]'));
			place(main, selection ? current : active, controls, animate);
			if (preview) place(preview, active === current ? undefined : active, controls, animate);
		};
		const update = () => refresh(true);
		const handleScroll = () => refresh(false);
		const states = new MutationObserver(update);
		states.observe(group, {
			attributes: true,
			attributeFilter: [
				"data-focus-visible",
				"data-hovered",
				"data-disabled",
				"disabled",
				"aria-disabled",
				"aria-expanded",
				"data-selected",
				"aria-selected",
				"aria-current",
				"aria-pressed",
			],
			childList: true,
			characterData: true,
			subtree: true,
		});
		const size = new ResizeObserver(update);
		size.observe(group);
		const handleMotionChange = () => {
			if (reducedMotion.matches) {
				main.animation?.cancel();
				preview?.animation?.cancel();
				cutoutAnimation?.cancel();
				if (!highlight.hasAttribute("data-visible")) clearCutout();
			}
		};
		reducedMotion.addEventListener("change", handleMotionChange);
		finePointer.addEventListener("change", update);
		group.addEventListener("scroll", handleScroll, true);
		group.setAttribute("data-sliding-highlight-ready", "");
		refresh(false);
		return () => {
			states.disconnect();
			size.disconnect();
			main.animation?.cancel();
			preview?.animation?.cancel();
			clearCutout();
			reducedMotion.removeEventListener("change", handleMotionChange);
			finePointer.removeEventListener("change", update);
			unsubscribe?.();
			group.removeEventListener("scroll", handleScroll, true);
			group.removeAttribute("data-sliding-highlight-ready");
			highlight.removeAttribute("data-visible");
			preview?.element.removeAttribute("data-visible");
		};
	}, [items, selection, previewSelection]);

	return (
		<>
			{selection && previewSelection && (
				<>
					<svg className="absolute" width="0" height="0" aria-hidden="true">
						<mask
							id={maskId}
							x="0"
							y="0"
							width="1"
							height="1"
							style={{ maskType: "alpha" }}
						>
							<g transform={`translate(${PREVIEW_GUTTER} ${PREVIEW_GUTTER})`}>
								<rect ref={cutoutRef} />
							</g>
						</mask>
					</svg>
					<span
						aria-hidden="true"
						className="sliding-highlight-preview-layer"
						style={{
							inset: -PREVIEW_GUTTER,
							maskImage: `linear-gradient(black, black), url("#${maskId}")`,
						}}
					>
						<span
							ref={previewRef}
							className="sliding-highlight"
							style={{ left: PREVIEW_GUTTER, top: PREVIEW_GUTTER }}
							data-preview
						/>
					</span>
				</>
			)}
			<span
				ref={ref}
				aria-hidden="true"
				className="sliding-highlight"
				data-selection={selection || undefined}
			/>
		</>
	);
}

export function SlidingHighlightGroup({
	children,
	className,
	items,
	selection,
	previewSelection,
	...props
}: ComponentPropsWithoutRef<"div"> & {
	items?: string;
	selection?: boolean;
	previewSelection?: boolean;
}) {
	return (
		<div {...props} className={cn("sliding-highlight-group", className)}>
			<SlidingHighlight
				items={items}
				selection={selection}
				previewSelection={previewSelection}
			/>
			{children}
		</div>
	);
}
