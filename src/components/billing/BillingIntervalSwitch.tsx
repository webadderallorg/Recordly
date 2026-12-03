import { Switch } from "@heroui/react";
import { type PointerEvent, useRef } from "react";

type Drag = {
	pointerId: number;
	startX: number;
	startY: number;
	thumb?: {
		start: number;
		min: number;
		max: number;
		position: number;
		rtl: boolean;
	};
};

export function BillingIntervalSwitch({
	label,
	isSelected,
	isDisabled,
	onChange,
}: {
	label: string;
	isSelected: boolean;
	isDisabled: boolean;
	onChange: (selected: boolean) => void;
}) {
	const trackRef = useRef<HTMLSpanElement>(null);
	const thumbRef = useRef<HTMLSpanElement>(null);
	const drag = useRef<Drag | null>(null);
	const suppressPointerClick = useRef(false);

	const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
		if (isDisabled || !event.isPrimary || event.button !== 0) return;
		suppressPointerClick.current = false;
		drag.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
		};
	};

	const onPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
		const current = drag.current;
		const track = trackRef.current;
		const thumb = thumbRef.current;
		if (isDisabled || current?.pointerId !== event.pointerId || !track || !thumb) return;
		const offset = event.clientX - current.startX;
		if (!current.thumb) {
			if (Math.abs(offset) < 3 || Math.abs(offset) < Math.abs(event.clientY - current.startY))
				return;
			const trackRect = track.getBoundingClientRect();
			const thumbRect = thumb.getBoundingClientRect();
			const start = thumbRect.left - trackRect.left;
			const min = (trackRect.height - thumbRect.height) / 2;
			const max = trackRect.width - thumbRect.width - min;
			const rtl = getComputedStyle(track).direction === "rtl";

			current.thumb = { start, min, max, position: start, rtl };
			event.currentTarget.setPointerCapture(event.pointerId);
			event.currentTarget.querySelector("input")?.focus({ preventScroll: true });
			thumb.style.transition = "none";
			thumb.style.marginInlineStart = `${rtl ? min + max - start : start}px`;
		}

		const bounds = current.thumb;
		const target = bounds.start + offset;
		const clamped = Math.min(bounds.max, Math.max(bounds.min, target));
		const overshoot = target - clamped;
		bounds.position = clamped + Math.sign(overshoot) * Math.min(2, Math.abs(overshoot) * 0.2);
		thumb.style.transform = `translateX(${bounds.position - bounds.start}px)`;
	};

	const finishDrag = (event: PointerEvent<HTMLSpanElement>, commit: boolean) => {
		const current = drag.current;
		if (current?.pointerId !== event.pointerId) return;
		drag.current = null;
		const bounds = current.thumb;
		const thumb = thumbRef.current;
		if (!bounds || !thumb) return;

		const { min, max, position, rtl } = bounds;
		// Continue HeroUI's margin transition from the position where the thumb was released.
		thumb.style.marginInlineStart = `${rtl ? min + max - position : position}px`;
		thumb.style.removeProperty("transform");
		void thumb.offsetWidth;
		thumb.style.removeProperty("transition");
		thumb.style.removeProperty("margin-inline-start");

		if (commit) {
			suppressPointerClick.current = true;
			const midpoint = (min + max) / 2;
			const selected = rtl ? position <= midpoint : position >= midpoint;
			if (!isDisabled && selected !== isSelected) onChange(selected);
		}
	};

	return (
		<span
			className="inline-flex touch-pan-y"
			onPointerDownCapture={onPointerDown}
			onPointerMoveCapture={onPointerMove}
			onPointerUpCapture={(event) => finishDrag(event, true)}
			onPointerCancelCapture={(event) => finishDrag(event, false)}
			onLostPointerCapture={(event) => {
				if (event.target === event.currentTarget) finishDrag(event, false);
			}}
			onClickCapture={(event) => {
				if (suppressPointerClick.current && event.detail > 0) {
					suppressPointerClick.current = false;
					event.preventDefault();
					event.stopPropagation();
				}
			}}
		>
			<Switch
				aria-label={label}
				size="sm"
				isSelected={isSelected}
				isDisabled={isDisabled}
				onChange={onChange}
			>
				<Switch.Content className="min-h-8 px-1">
					<Switch.Control ref={trackRef}>
						<Switch.Thumb ref={thumbRef} />
					</Switch.Control>
				</Switch.Content>
			</Switch>
		</span>
	);
}
