import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
	type HTMLAttributes,
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

export type VirtualGridItemProps = HTMLAttributes<HTMLLIElement> & {
	"data-virtual-index"?: number;
};

type Props<T> = {
	items: readonly T[];
	getKey: (item: T) => string;
	renderItem: (item: T, props?: VirtualGridItemProps) => ReactNode;
	scrollRef: RefObject<HTMLElement | null>;
	label: string;
	/** These CSS tracks govern both the ordinary grid and the virtual layout. */
	gridClassName: string;
	estimateItemHeight: (width: number) => number;
	virtualizeAbove?: number;
	overscan?: number;
};

const tabStops = [
	"button:not([disabled])",
	"a[href]",
	"input:not([disabled])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	"[tabindex]",
].join(",");
const focusables = (item: HTMLElement) =>
	Array.from(item.querySelectorAll<HTMLElement>(tabStops)).filter(
		(element) => element.tabIndex >= 0 && element.checkVisibility(),
	);
const itemIndex = (target: EventTarget | null) => {
	if (!(target instanceof Element)) return -1;
	return Number(target.closest<HTMLElement>("[data-virtual-index]")?.dataset.virtualIndex ?? -1);
};
const sameTracks = (a: number[], b: number[]) =>
	a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * An ordinary semantic list below the threshold; a window of measured rows otherwise.
 * Actual list items remain keyed siblings as responsive column counts change.
 */
export function VirtualGrid<T>({
	items,
	getKey,
	renderItem,
	scrollRef,
	gridClassName,
	estimateItemHeight,
	label,
	virtualizeAbove = 40,
	overscan = 1,
}: Props<T>) {
	const root = useRef<HTMLUListElement>(null);
	const probe = useRef<HTMLLIElement>(null);
	const enabled = items.length > virtualizeAbove;
	const [metrics, setMetrics] = useState({
		layout: gridClassName,
		tracks: [280, 280, 280, 280],
		margin: 0,
		rowGap: 40,
		columnGap: 36,
	});
	const { layout, tracks, margin, rowGap, columnGap } = metrics;
	const columns = tracks.length;
	const offsets = tracks.map((_, col) =>
		tracks.slice(0, col).reduce((left, width) => left + width + columnGap, 0),
	);
	const itemCount = items.length;
	const indexByKey = useMemo(
		() => new Map(items.map((item, index) => [getKey(item), index])),
		[items, getKey],
	);
	const [focused, setFocused] = useState<string>();
	const [dragged, setDragged] = useState<string>();
	const [focusRequest, setFocusRequest] = useState<{ key: string; last: boolean }>();
	const pinnedRows = useMemo(
		() =>
			[focused, dragged, focusRequest?.key].flatMap((key) => {
				const index = key === undefined ? undefined : indexByKey.get(key);
				return index === undefined ? [] : [Math.floor(index / columns)];
			}),
		[columns, dragged, focused, focusRequest?.key, indexByKey],
	);
	const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
	const virtual = useVirtualizer({
		count: Math.ceil(itemCount / columns),
		enabled,
		getScrollElement,
		getItemKey: useCallback(
			(index: number) =>
				JSON.stringify(items.slice(index * columns, (index + 1) * columns).map(getKey)),
			[getKey, items, columns],
		),
		estimateSize: useCallback(
			() => estimateItemHeight(tracks[0]),
			[estimateItemHeight, tracks],
		),
		overscan,
		useAnimationFrameWithResizeObserver: true,
		scrollMargin: margin,
		gap: rowGap,
		rangeExtractor: useCallback(
			(range: Parameters<typeof defaultRangeExtractor>[0]) =>
				[...new Set([...defaultRangeExtractor(range), ...pinnedRows])].sort(
					(a, b) => a - b,
				),
			[pinnedRows],
		),
	});
	const virtualRows = virtual.getVirtualItems();
	const anchorKey = useRef<string | undefined>(undefined);
	const previousGeometry = useRef({ layout, tracks });
	useLayoutEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller || !enabled) return;
		const previous = previousGeometry.current;
		if (previous.tracks !== tracks || previous.layout !== layout) {
			const changedRows = previous.tracks.length !== columns || previous.layout !== layout;
			previousGeometry.current = { layout, tracks };
			virtual.measure();
			const anchor = anchorKey.current && indexByKey.get(anchorKey.current);
			if (changedRows && typeof anchor === "number" && scroller.scrollTop > margin) {
				virtual.scrollToIndex(Math.floor(anchor / columns), { align: "start" });
				return;
			}
		}
		const first = virtualRows.find((row) => row.end > scroller.scrollTop);
		if (first) anchorKey.current = getKey(items[first.index * columns]);
	});
	useLayoutEffect(() => {
		const grid = root.current;
		const cssProbe = probe.current;
		if (!enabled || !grid || !cssProbe) return;
		const measure = (scroller: HTMLElement) => {
			const css = getComputedStyle(cssProbe);
			const nextTracks = css.gridTemplateColumns
				.split(/\s+/)
				.map(Number.parseFloat)
				.filter(Number.isFinite);
			if (!nextTracks.length) return;
			const next = {
				layout: gridClassName,
				tracks: nextTracks,
				margin: Math.round(
					grid.getBoundingClientRect().top -
						scroller.getBoundingClientRect().top +
						scroller.scrollTop -
						scroller.clientTop,
				),
				rowGap: Number.parseFloat(css.rowGap) || 0,
				columnGap: Number.parseFloat(css.columnGap) || 0,
			};
			setMetrics((old) =>
				next.layout === old.layout &&
				next.margin === old.margin &&
				next.rowGap === old.rowGap &&
				next.columnGap === old.columnGap &&
				sameTracks(next.tracks, old.tracks)
					? old
					: {
							...next,
							tracks: sameTracks(next.tracks, old.tracks) ? old.tracks : next.tracks,
						},
			);
		};
		let frame: number | undefined;
		const scheduleMeasure = () => {
			if (frame !== undefined) return;
			frame = requestAnimationFrame(() => {
				frame = undefined;
				if (scrollRef.current) measure(scrollRef.current);
			});
		};
		const resize = new ResizeObserver(scheduleMeasure);
		const observe = () => {
			const scroller = scrollRef.current;
			if (!scroller) return;
			resize.disconnect();
			resize.observe(scroller);
			resize.observe(cssProbe);
			// Announcements, errors and shared previews can move the grid down.
			for (const sibling of scroller.children) {
				if (sibling === grid) break;
				resize.observe(sibling);
			}
		};
		const children = new MutationObserver(() => {
			observe();
			scheduleMeasure();
		});
		const start = () => {
			frame = undefined;
			const scroller = scrollRef.current;
			if (!scroller) return;
			children.observe(scroller, { childList: true });
			observe();
			measure(scroller);
		};
		// A populated library can mount with its scroller in the same commit.
		if (scrollRef.current) start();
		else frame = requestAnimationFrame(start);
		return () => {
			children.disconnect();
			resize.disconnect();
			if (frame !== undefined) cancelAnimationFrame(frame);
		};
	}, [enabled, gridClassName, scrollRef]);

	// Measure mounted cards with one observer. Elements stay at the same DOM
	// level when reorganized into different rows or when filtering toggles windowing.
	const itemObserver = useRef<ResizeObserver | undefined>(undefined);
	const observedItems = useRef(new Set<HTMLElement>());
	const itemSizes = useRef(new WeakMap<Element, number>());
	const measureRows = useCallback(() => {
		const rows = new Map<number, number>();
		for (const item of observedItems.current) {
			const height = itemSizes.current.get(item);
			if (!height) continue;
			const row = Math.floor(itemIndex(item) / columns);
			rows.set(row, Math.max(height, rows.get(row) ?? 0));
		}
		// Fractional thumbnails must keep the same row spacing as the CSS grid.
		for (const [row, height] of rows) virtual.resizeItem(row, height);
	}, [columns, virtual]);
	const rowMeasureFrame = useRef<number | undefined>(undefined);
	const scheduleRowMeasure = useCallback(() => {
		if (rowMeasureFrame.current !== undefined) return;
		// resizeItem can update scrollTop and the grid height. Do not write
		// either while Chromium is delivering resize notifications.
		rowMeasureFrame.current = requestAnimationFrame(() => {
			rowMeasureFrame.current = undefined;
			measureRows();
		});
	}, [measureRows]);
	useLayoutEffect(() => {
		if (!enabled) return;
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries)
				itemSizes.current.set(
					entry.target,
					entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height,
				);
			scheduleRowMeasure();
		});
		itemObserver.current = observer;
		return () => {
			observer.disconnect();
			observedItems.current.clear();
			itemObserver.current = undefined;
			if (rowMeasureFrame.current !== undefined)
				cancelAnimationFrame(rowMeasureFrame.current);
			rowMeasureFrame.current = undefined;
		};
	}, [enabled, scheduleRowMeasure]);
	useLayoutEffect(() => {
		const observer = itemObserver.current;
		if (!observer || !root.current) return;
		const next = new Set(root.current.querySelectorAll<HTMLElement>("[data-virtual-index]"));
		for (const item of observedItems.current) {
			if (!next.has(item)) observer.unobserve(item);
		}
		for (const item of next) {
			if (!observedItems.current.has(item)) observer.observe(item);
		}
		observedItems.current = next;
		// Sorting can move a card to a different row without changing its size.
		scheduleRowMeasure();
	});

	const elementAt = (index: number) =>
		root.current?.querySelector<HTMLElement>(`[data-virtual-index="${index}"]`);
	const navigate = (index: number, last = false) => {
		if (index < 0 || index >= itemCount) return;
		setFocusRequest({ key: getKey(items[index]), last });
		virtual.scrollToIndex(Math.floor(index / columns), { align: "auto" });
	};
	useLayoutEffect(() => {
		if (!focusRequest) return;
		const index = indexByKey.get(focusRequest.key);
		const card = index !== undefined ? elementAt(index) : null;
		if (index !== undefined && !card) return;
		const buttons = card ? focusables(card) : [];
		const target = focusRequest.last ? buttons[buttons.length - 1] : buttons[0];
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "nearest", inline: "nearest" });
		setFocusRequest(undefined);
	});
	const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
		if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
		const index = itemIndex(event.target);
		const card = index < 0 ? null : elementAt(index);
		if (!card) return;
		const buttons = focusables(card);
		if (
			event.key === "Tab" &&
			event.target === (event.shiftKey ? buttons[0] : buttons[buttons.length - 1]) &&
			// Busy/disabled collections should let Tab leave naturally.
			card.querySelector("button")?.disabled === false
		) {
			const next = index + (event.shiftKey ? -1 : 1);
			if (next >= 0 && next < itemCount && !elementAt(next)) {
				event.preventDefault();
				// The modal's document-level focus scope otherwise walks the
				// currently mounted DOM and can replace our pending focus target.
				event.stopPropagation();
				navigate(next, event.shiftKey);
			}
			return;
		}
		// Nested menus and inline editing retain their own arrow keys.
		if (event.target !== buttons[0]) return;
		const next = {
			ArrowUp: index - columns,
			ArrowDown: index + columns,
			ArrowLeft: index - 1,
			ArrowRight: index + 1,
			Home: 0,
			End: itemCount - 1,
		}[event.key];
		if (next === undefined) return;
		event.preventDefault();
		navigate(next);
	};
	const rememberInteraction = (target: EventTarget) => {
		const index = itemIndex(target);
		if (index >= 0) setFocused(getKey(items[index]));
	};

	return (
		<ul
			ref={root}
			aria-label={label}
			className={enabled ? "relative mt-2" : gridClassName + " pt-2"}
			style={enabled ? { height: virtual.getTotalSize(), overflowAnchor: "none" } : undefined}
			// Keep the most recent card pinned while its popover moves focus to a portal.
			onFocus={enabled ? (event) => rememberInteraction(event.target) : undefined}
			onPointerDownCapture={
				enabled ? (event) => rememberInteraction(event.target) : undefined
			}
			onDragStart={
				enabled
					? (event) => {
							const index = itemIndex(event.target);
							if (index >= 0) setDragged(getKey(items[index]));
						}
					: undefined
			}
			onDragEnd={enabled ? () => setDragged(undefined) : undefined}
			onKeyDown={enabled ? onKeyDown : undefined}
		>
			{enabled && (
				<li
					ref={probe}
					role="presentation"
					aria-hidden="true"
					className={
						gridClassName + " pointer-events-none invisible absolute inset-x-0 top-0"
					}
				/>
			)}
			{enabled
				? virtualRows.flatMap((row) =>
						items
							.slice(row.index * columns, (row.index + 1) * columns)
							.map((item, col) => {
								const index = row.index * columns + col;
								return renderItem(item, {
									"data-virtual-index": index,
									"aria-posinset": index + 1,
									"aria-setsize": itemCount,
									style: {
										position: "absolute",
										insetBlockStart: row.start - margin,
										insetInlineStart: offsets[col],
										width: tracks[col],
									},
								});
							}),
					)
				: items.map((item) => renderItem(item))}
		</ul>
	);
}
