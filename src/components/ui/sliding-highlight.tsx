import { type ComponentPropsWithoutRef, useId, useLayoutEffect, useRef } from "react";
import { pointerOffset } from "@/lib/buttonMotion";
import { springTiming, UI_SPRING_DURATION, uiSpringEasing } from "@/lib/uiSpring";
import { cn } from "@/lib/utils";
import "./sliding-highlight.css";

function borderBoxSize(element: HTMLElement, style: CSSStyleDeclaration) {
	const px = (value: string) => Number.parseFloat(value) || 0;
	const width = Number.parseFloat(style.width);
	const height = Number.parseFloat(style.height);
	const contentBox = style.boxSizing !== "border-box";
	return {
		width: Number.isNaN(width)
			? element.offsetWidth
			: width +
				(contentBox
					? px(style.paddingLeft) +
						px(style.paddingRight) +
						px(style.borderLeftWidth) +
						px(style.borderRightWidth)
					: 0),
		height: Number.isNaN(height)
			? element.offsetHeight
			: height +
				(contentBox
					? px(style.paddingTop) +
						px(style.paddingBottom) +
						px(style.borderTopWidth) +
						px(style.borderBottomWidth)
					: 0),
	};
}

function boundsWithin(item: HTMLElement, style: CSSStyleDeclaration, group: HTMLElement) {
	const box = item.getBoundingClientRect();
	if (!box.width || !box.height) return;
	const container = group.getBoundingClientRect();
	const groupSize = borderBoxSize(group, getComputedStyle(group));
	const scaleX = container.width / groupSize.width || 1;
	const scaleY = container.height / groupSize.height || 1;
	const { width, height } = borderBoxSize(item, style);
	// Use the visual center and the layout size so a press transform doesn't
	// leave the indicator smaller than its control after the press settles.
	return {
		x:
			(box.left + box.width / 2 - container.left) / scaleX -
			width / 2 -
			group.clientLeft +
			group.scrollLeft,
		y:
			(box.top + box.height / 2 - container.top) / scaleY -
			height / 2 -
			group.clientTop +
			group.scrollTop,
		width,
		height,
	};
}

const selected =
	'[data-selected="true"], [aria-selected="true"], [aria-current="page"], [aria-pressed="true"]';
const boxedControl =
	'.button:not(.button--ghost), .toggle-button--default, [data-slot="select-trigger"]';
const POINTER_MOTION_WINDOW = 100;
const HOVER_ENTRY_TRAVEL = 24;
const HIGHLIGHT_SCALE = 0.94;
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
	width?: number;
	height?: number;
	entry?: { offset: Vector; easing: string };
	animation?: Animation;
};

function hoverSpringEasing(displacement: Vector, pointerVelocity: Vector) {
	const { x, y } = displacement;
	const distanceSquared = x * x + y * y;
	const projectedVelocity = Math.max(0, x * pointerVelocity.x + y * pointerVelocity.y);
	const velocity = distanceSquared ? projectedVelocity / distanceSquared : 0;
	return uiSpringEasing(Math.min(HOVER_ENTRY_MAX_VELOCITY, velocity));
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
		const main: Indicator = { element: highlight };
		const preview: Indicator | undefined =
			previewSelection && previewRef.current ? { element: previewRef.current } : undefined;
		const previewLayer = preview?.element.parentElement;
		const cutout = cutoutRef.current;
		let cutoutAnimation: Animation | undefined;
		const clearCutout = () => {
			cutoutAnimation?.cancel();
			cutout?.removeAttribute("width");
		};
		const animateHover = document.documentElement.dataset.platform === "macos";
		const unsubscribe =
			animateHover && (!selection || preview) ? subscribeToPointerMotion() : undefined;
		const keepPreviewInBounds = (position: Vector, width: number, height: number) => ({
			x: Math.max(0, Math.min(position.x, group.clientWidth - width)),
			y: Math.max(0, Math.min(position.y, group.clientHeight - height)),
		});

		const pull = (indicator: Indicator, value: string) => {
			if (indicator.element.style.translate === value) return;
			indicator.element.style.translate = value;
			if (indicator === main && cutout) cutout.style.translate = value;
		};
		const center = () => {
			pull(main, "");
			if (preview) pull(preview, "");
		};
		const followPointer = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || !finePointer.matches || reducedMotion.matches)
				return;
			const follow = (indicator: Indicator) => {
				const target = indicator.previous;
				if (
					!target?.contains(event.target as Node) ||
					!indicator.element.hasAttribute("data-visible") ||
					target.matches(
						'[data-focus-visible="true"], :disabled, [aria-disabled="true"], [data-disabled="true"]',
					)
				) {
					pull(indicator, "");
					return;
				}
				const bounds =
					indicator === preview ? previewLayer?.getBoundingClientRect() : undefined;
				pull(indicator, pointerOffset(target, event, bounds));
			};
			follow(main);
			if (preview) follow(preview);
		};

		// Keep the live indicator available for the next item. Only the outgoing
		// paint survives, inside the same layer so the selection mask still applies.
		const exits = new Map<HTMLElement, HTMLSpanElement>();
		const removeExit = (item: HTMLElement) => {
			const layer = exits.get(item);
			if (!layer) return;
			exits.delete(item);
			for (const animation of layer.getAnimations()) animation.cancel();
			layer.remove();
		};
		const clearExits = () => {
			for (const item of exits.keys()) removeExit(item);
		};
		const leaveItem = (indicator: Indicator, item: HTMLElement, style: CSSStyleDeclaration) => {
			const { element, animation, entry } = indicator;
			removeExit(item);
			const layer = document.createElement("span");
			layer.setAttribute("aria-hidden", "true");
			layer.className = "highlight-exit-layer";
			layer.style.cssText = element.style.cssText;
			layer.style.background = style.background;
			layer.style.zIndex = style.zIndex;
			layer.style.transform = style.transform;
			layer.style.translate = style.translate;
			element.after(layer);
			exits.set(item, layer);

			// Crossing a gap may have already started an exit. Let it finish
			// on its own layer instead of restarting it or moving it to the new item.
			let exit: Animation;
			if (animation?.id === "highlight-exit" && animation.effect instanceof KeyframeEffect) {
				animation.effect.target = layer;
				indicator.animation = undefined;
				exit = animation;
			} else {
				exit = layer.animate([{ opacity: style.opacity }, { opacity: 0 }], {
					id: "highlight-exit",
					duration: entry ? UI_SPRING_DURATION : 150,
					easing: entry?.easing ?? enterEasing,
				});
			}
			exit.onfinish = exit.oncancel = () => {
				if (exits.get(item) === layer) removeExit(item);
			};
		};

		const place = (indicator: Indicator, target: HTMLElement | undefined, animate = true) => {
			const { element, previous } = indicator;
			const selectionCutout = indicator === main ? cutout : null;
			const tracksSelection = selection && indicator === main;
			const motion = animate && !reducedMotion.matches && (tracksSelection || animateHover);
			if (
				!animate ||
				reducedMotion.matches ||
				!finePointer.matches ||
				!target ||
				target !== previous ||
				target.matches('[data-focus-visible="true"]')
			)
				pull(indicator, "");
			if (!target) {
				if (element.hasAttribute("data-visible")) {
					const { opacity, transform } = getComputedStyle(element);
					indicator.animation?.cancel();

					element.removeAttribute("data-visible");
					if (!motion || Number(opacity) <= 0) {
						if (selectionCutout) clearCutout();
						return;
					}
					// Shrink around the current visual center, even mid-entry.
					const inset = (1 - HIGHLIGHT_SCALE) / 2;
					// Keep the quick start of the entry spring and travel toward the departing pointer.
					const entry = indicator.entry;
					const velocity =
						entry &&
						pointerMotion &&
						performance.now() - pointerMotion.receivedAt < POINTER_MOTION_WINDOW
							? pointerMotion.velocity
							: still;
					const speed = Math.hypot(velocity.x, velocity.y);
					const offset = speed
						? {
								x: (velocity.x * HOVER_ENTRY_TRAVEL) / speed,
								y: (velocity.y * HOVER_ENTRY_TRAVEL) / speed,
							}
						: (entry?.offset ?? still);
					const endMatrix = new DOMMatrixReadOnly(transform)
						.translate(offset.x, offset.y)
						.translate((indicator.width ?? 0) * inset, (indicator.height ?? 0) * inset)
						.scale(HIGHLIGHT_SCALE);
					if (indicator === preview) {
						const end = keepPreviewInBounds(
							{ x: endMatrix.e, y: endMatrix.f },
							(indicator.width ?? 0) * endMatrix.a,
							(indicator.height ?? 0) * endMatrix.d,
						);
						endMatrix.e = end.x;
						endMatrix.f = end.y;
					}
					const end = endMatrix.toString();
					const timing: KeyframeAnimationOptions = {
						duration: entry ? UI_SPRING_DURATION : 150,
						easing: entry?.easing ?? enterEasing,
					};
					const exit = element.animate(
						[
							{ opacity, transform },
							{ opacity: 0, transform: end },
						],
						{ ...timing, id: "highlight-exit" },
					);
					indicator.animation = exit;
					if (selectionCutout) {
						cutoutAnimation?.cancel();
						cutoutAnimation = selectionCutout.animate(
							[{ transform }, { transform: end }],
							timing,
						);
						exit.onfinish = () => {
							if (indicator.animation === exit) clearCutout();
						};
					}
				}
				return;
			}

			const targetStyle = getComputedStyle(target);
			const bounds = boundsWithin(target, targetStyle, group);
			if (!bounds) {
				place(indicator, undefined, false);
				return;
			}
			const { x, y, width, height } = bounds;
			const transform = `translate(${x}px, ${y}px)`;
			const cornerShape = targetStyle.getPropertyValue("corner-shape");
			const nextDestination = `${transform} ${width} ${height} ${targetStyle.borderRadius} ${cornerShape}`;
			const wasVisible = element.hasAttribute("data-visible");
			if (!wasVisible || target !== previous || nextDestination !== indicator.destination) {
				const style = getComputedStyle(element);
				const opacity = Number(style.opacity);
				const springToHover =
					!tracksSelection &&
					finePointer.matches &&
					target.matches('[data-hovered="true"]:not([data-focus-visible="true"])');
				const changed = previous !== target;
				removeExit(target);
				// Only the committed selection travels. Hover previews enter and exit independently.
				const switching = motion && changed && previous && group.contains(previous);
				const slide = tracksSelection && switching && (wasVisible || opacity > 0);
				if (!tracksSelection && switching && opacity > 0) {
					leaveItem(indicator, previous, style);
				}
				const enter = motion && (!wasVisible || changed);
				let from: Keyframe | undefined;
				let displacement: Vector | undefined;
				// Keep the approach when the hover state commits late for the same control.
				const enteredFromPointer = enter && target.contains(pointerMotion?.target ?? null);
				const impulse =
					springToHover &&
					pointerMotion &&
					(enteredFromPointer ||
						performance.now() - pointerMotion.receivedAt < POINTER_MOTION_WINDOW)
						? pointerMotion.velocity
						: still;
				const returning = enter && !changed && opacity > 0;
				if (slide || returning) {
					// Sample the on-screen transform so a quick reversal starts from the current shape.
					const { a, d, e, f } = new DOMMatrixReadOnly(style.transform);
					from = {
						opacity,
						transform: `translate(${e}px, ${f}px) scale(${((indicator.width ?? width) * a) / width}, ${((indicator.height ?? height) * d) / height})`,
					};
					displacement = { x: x - e, y: y - f };
				} else if (enter && changed && wasVisible && !springToHover) {
					// Keep keyboard previews anchored at the destination.
					from = { opacity: HOVER_ENTRY_OPACITY, transform };
				} else if (enter) {
					const scale = HIGHLIGHT_SCALE;
					const inset = (1 - scale) / 2;
					const speed = Math.hypot(impulse.x, impulse.y);
					const travel = speed ? HOVER_ENTRY_TRAVEL / speed : 0;
					const lift = springToHover && !speed ? HOVER_ENTRY_TRAVEL / 2 : 0;
					const start = {
						x: x + width * inset - impulse.x * travel,
						y: y + height * inset - impulse.y * travel + lift,
					};
					const { x: startX, y: startY } =
						indicator === preview
							? keepPreviewInBounds(start, width * scale, height * scale)
							: start;
					from = {
						opacity: springToHover ? HOVER_ENTRY_OPACITY : 0,
						transform: `translate(${startX}px, ${startY}px) scale(${scale})`,
					};
					displacement = { x: x - startX, y: y - startY };
				}
				const springEasing =
					springToHover && displacement
						? hoverSpringEasing(displacement, impulse)
						: undefined;
				if (!springToHover || !motion) {
					indicator.entry = undefined;
				} else if (springEasing && !returning && displacement) {
					indicator.entry = {
						easing: springEasing,
						offset: {
							x: (width * (1 - HIGHLIGHT_SCALE)) / 2 - displacement.x,
							y: (height * (1 - HIGHLIGHT_SCALE)) / 2 - displacement.y,
						},
					};
				}
				indicator.animation?.cancel();
				element.style.width = `${width}px`;
				element.style.height = `${height}px`;
				element.style.transform = transform;
				element.style.borderRadius = targetStyle.borderRadius;
				element.style.setProperty("corner-shape", cornerShape);
				element.setAttribute("data-visible", "");
				const timing =
					slide && displacement
						? {
								duration: Math.min(
									280,
									180 + Math.hypot(displacement.x, displacement.y) * 0.25,
								),
								easing: springTiming.easing,
							}
						: {
								duration: springEasing ? UI_SPRING_DURATION : 150,
								easing: springEasing ?? enterEasing,
							};
				indicator.animation = from
					? element.animate([from, { opacity: 1, transform }], {
							...timing,
							id: slide ? "highlight-slide" : "highlight-enter",
						})
					: undefined;
				if (selectionCutout) {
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
					cutoutAnimation?.cancel();
					cutoutAnimation = from
						? selectionCutout.animate(
								[{ transform: from.transform }, { transform }],
								timing,
							)
						: undefined;
				}
				indicator.previous = target;
				indicator.destination = nextDestination;
				indicator.width = width;
				indicator.height = height;
			}
		};

		const size = new ResizeObserver(() => refresh(false));
		let measured = new Set<HTMLElement>();
		const refresh = (animate: boolean) => {
			const controls = Array.from(group.querySelectorAll<HTMLElement>(items)).filter(
				(control) => control.closest(".sliding-highlight-group") === group,
			);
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
			const targets = new Set([current, active].filter((target) => target !== undefined));
			for (const target of measured) {
				if (!targets.has(target)) size.unobserve(target);
			}
			for (const target of targets) {
				if (!measured.has(target)) size.observe(target, { box: "border-box" });
			}
			measured = targets;
			place(main, selection ? current : active, animate);
			if (!preview) return;
			// Once the pointer reaches the selected control, retire the gray layer
			// immediately. Its exit spring would otherwise chase the blue pill.
			if (current && (active === current || preview.previous === current)) {
				preview.animation?.cancel();

				preview.previous = undefined;
				preview.element.removeAttribute("data-visible");
				pull(preview, "");
			}
			place(preview, active === current ? undefined : active, animate);
		};
		const update = () => refresh(true);
		const handleScroll = () => {
			clearExits();
			refresh(false);
		};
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
		size.observe(group);
		const handleMotionChange = () => {
			center();
			if (reducedMotion.matches) {
				clearExits();
				main.animation?.cancel();
				preview?.animation?.cancel();
				cutoutAnimation?.cancel();
				if (!highlight.hasAttribute("data-visible")) clearCutout();
			}
		};
		reducedMotion.addEventListener("change", handleMotionChange);
		finePointer.addEventListener("change", update);
		group.addEventListener("pointermove", followPointer, { passive: true });
		group.addEventListener("pointerleave", center);
		group.addEventListener("pointercancel", center);
		group.addEventListener("scroll", handleScroll, true);
		group.setAttribute("data-sliding-highlight-ready", "");
		refresh(false);
		return () => {
			states.disconnect();
			clearExits();
			size.disconnect();
			main.animation?.cancel();
			preview?.animation?.cancel();
			clearCutout();
			reducedMotion.removeEventListener("change", handleMotionChange);
			finePointer.removeEventListener("change", update);
			unsubscribe?.();
			group.removeEventListener("pointermove", followPointer);
			group.removeEventListener("pointerleave", center);
			group.removeEventListener("pointercancel", center);
			center();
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
							<rect className="sliding-highlight-cutout" ref={cutoutRef} />
						</mask>
					</svg>
					<span
						aria-hidden="true"
						className="sliding-highlight-preview-layer"
						style={{
							maskImage: `linear-gradient(black, black), url("#${maskId}")`,
						}}
					>
						<span ref={previewRef} className="sliding-highlight" data-preview />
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
