import { type Span, useTimelineContext } from "dnd-timeline";
import { useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { FilmstripHold } from "../../core/filmstrip";
import { filmstripKeyframeTolerance, filmstripSampleTimes } from "../../core/filmstrip";
import { extractFilmstrip } from "./frameCache";

export function ClipFilmstrip({
	freezeSpans,
	path,
	span,
	sourceSpan,
}: {
	path: string;
	span: Span;
	sourceSpan: Span;
	freezeSpans?: FilmstripHold[];
}) {
	const { range } = useTimelineContext();
	const ref = useRef<HTMLDivElement>(null);
	const [count, setCount] = useState(0);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			setCount(
				width > 0
					? Math.min(32, Math.max(1, Math.ceil(width / Math.max(60, (height * 16) / 9))))
					: 0,
			);
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const start = Math.max(span.start, range.start);
	const end = Math.min(span.end, range.end);

	const [windowRange, setWindowRange] = useState<(Span & { count: number }) | null>(null);
	useEffect(() => {
		if (!count || end <= start) {
			setWindowRange(null);
			return;
		}
		if (!windowRange) {
			// Start at the first positive layout. Debounce only subsequent pans and resizes.
			setWindowRange({ start, end, count });
			return;
		}
		if (windowRange.start === start && windowRange.end === end && windowRange.count === count)
			return;
		const timer = setTimeout(() => setWindowRange({ start, end, count }), 150);
		return () => clearTimeout(timer);
	}, [start, end, count, windowRange]);

	return (
		<div
			ref={ref}
			data-testid="clip-filmstrip"
			className="pointer-events-none absolute inset-0 flex overflow-hidden rounded-[inherit]"
			aria-hidden="true"
		>
			{windowRange && (
				<FilmstripTiles
					freezeSpans={freezeSpans}
					key={JSON.stringify([
						path,
						span.start,
						span.end,
						sourceSpan.start,
						sourceSpan.end,
						freezeSpans,
						windowRange,
					])}
					path={path}
					span={span}
					sourceSpan={sourceSpan}
					windowRange={windowRange}
				/>
			)}
		</div>
	);
}

// A new sampling window owns its request and its slots. Keep completed tiles
// fixed in place as others arrive; never stretch the first image over the clip.
function FilmstripTiles({
	freezeSpans,
	path,
	span,
	sourceSpan,
	windowRange,
}: {
	path: string;
	span: Span;
	sourceSpan: Span;
	freezeSpans?: FilmstripHold[];
	windowRange: Span & { count: number };
}) {
	const [frames, setFrames] = useState<string[]>([]);
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		const controller = new AbortController();
		const times = filmstripSampleTimes(
			{ start: span.start, end: span.end },
			{ start: sourceSpan.start, end: sourceSpan.end },
			windowRange,
			windowRange.count,
			freezeSpans,
		);
		const slots = new Array<string>(times.length);
		void extractFilmstrip(path, times, controller.signal, {
			toleranceMs: freezeSpans?.length ? 0 : filmstripKeyframeTolerance(times),
			onFrame(index, frame) {
				if (controller.signal.aborted) return;
				slots[index] = frame;
				setFrames(slots.slice());
			},
		})
			.catch(() => {
				/* Keep successful frames and the clip's color for any missing slots. */
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [path, span.start, span.end, sourceSpan.start, sourceSpan.end, windowRange, freezeSpans]);

	return (
		<>
			{loading && <Skeleton className="absolute inset-0 h-full w-full rounded-none" />}
			{frames.map((frame, index) => (
				<img
					key={index}
					src={frame}
					alt=""
					draggable={false}
					className="absolute top-0 h-full object-cover"
					style={{
						insetInlineStart: `${(100 * index) / frames.length}%`,
						width: `${100 / frames.length}%`,
					}}
				/>
			))}
		</>
	);
}
