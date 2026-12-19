import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";
import { useI18n } from "@/contexts/I18nContext";

type Props = {
	zoomPosition: number | null;
	onChange: (position: number) => void;
};

export function TimelineZoomSlider({ zoomPosition, onChange }: Props) {
	const { locale, t } = useI18n();
	const formatPercent = useMemo(
		() => new Intl.NumberFormat(locale, { style: "percent" }),
		[locale],
	);
	const trackRef = useRef<HTMLDivElement>(null);
	const thumbRef = useRef<HTMLDivElement>(null);
	const drag = useRef<{ left: number; width: number; offset: number } | null>(null);
	const position = zoomPosition ?? 0;
	const disabled = zoomPosition === null;
	const valueText = formatPercent.format(position);
	const sliderPosition = `${position * 100}%`;

	const setPosition = (next: number) => onChange(Math.max(0, Math.min(1, next)));

	const updateFromPointer = (event: PointerEvent<HTMLDivElement>) => {
		if (disabled || !drag.current || !event.currentTarget.hasPointerCapture(event.pointerId))
			return;
		const { left, width, offset } = drag.current;
		setPosition((event.clientX - left - offset) / width);
	};

	const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (disabled || !event.isPrimary || event.button !== 0) return;
		const track = trackRef.current?.getBoundingClientRect();
		if (!track?.width) return;

		event.currentTarget.focus({ preventScroll: true });
		event.currentTarget.setPointerCapture(event.pointerId);
		const grabbedThumb = event.target === thumbRef.current;
		drag.current = {
			left: track.left,
			width: track.width,
			offset: grabbedThumb ? event.clientX - (track.left + position * track.width) : 0,
		};
		if (!grabbedThumb) updateFromPointer(event);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
		let next: number;
		switch (event.key) {
			case "ArrowLeft":
			case "ArrowDown":
				next = position - 0.025;
				break;
			case "ArrowRight":
			case "ArrowUp":
				next = position + 0.025;
				break;
			case "PageDown":
				next = position - 0.1;
				break;
			case "PageUp":
				next = position + 0.1;
				break;
			case "Home":
				next = 0;
				break;
			case "End":
				next = 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		event.stopPropagation();
		setPosition(next);
	};

	return (
		<div className="flex shrink-0 items-center gap-2" dir="ltr">
			<div
				className="editor-timeline-zoom-slider rounded-md focus-visible:ring-2 focus-visible:ring-accent"
				role="slider"
				tabIndex={disabled ? -1 : 0}
				aria-disabled={disabled || undefined}
				aria-label={t("shortcuts.actions.zoomTimeline")}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={Math.round(position * 100)}
				aria-valuetext={valueText}
				onKeyDown={handleKeyDown}
				onPointerDown={handlePointerDown}
				onPointerMove={updateFromPointer}
				onLostPointerCapture={() => {
					drag.current = null;
				}}
			>
				<div ref={trackRef} className="editor-timeline-zoom-track" aria-hidden="true">
					<div className="editor-timeline-zoom-fill" style={{ width: sliderPosition }} />
					<div
						ref={thumbRef}
						className="editor-timeline-zoom-thumb"
						style={{ left: sliderPosition }}
					/>
				</div>
			</div>
			<span
				className="grid text-right text-xs font-medium tabular-nums text-foreground/70"
				aria-hidden="true"
			>
				<span className="invisible col-start-1 row-start-1">{formatPercent.format(1)}</span>
				<span className="col-start-1 row-start-1">{valueText}</span>
			</span>
		</div>
	);
}
