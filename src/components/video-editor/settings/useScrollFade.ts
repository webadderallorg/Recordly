import { type RefObject, useLayoutEffect, useState } from "react";

export function useScrollableOverflow(
	ref: RefObject<HTMLElement | null>,
	contentIdentity?: unknown,
) {
	const [overflow, setOverflow] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: rebind observers when a keyed content/scroller node is replaced.
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) {
			setOverflow(false);
			return;
		}
		let active = true;
		const measure = () => {
			if (active) setOverflow(element.scrollHeight > element.clientHeight + 1);
		};
		const resize = new ResizeObserver(measure);
		const observeContents = () => {
			resize.disconnect();
			resize.observe(element);
			for (const child of element.children) resize.observe(child);
			measure();
		};
		const children = new MutationObserver(observeContents);
		children.observe(element, { childList: true });
		observeContents();
		return () => {
			active = false;
			resize.disconnect();
			children.disconnect();
		};
	}, [ref, contentIdentity]);
	return overflow;
}

/** CSS drives the fade while scrolling; measurements only gate containers with overflow. */
export function useScrollFade(ref: RefObject<HTMLElement | null>, contentIdentity?: unknown) {
	return useScrollableOverflow(ref, contentIdentity) ? "auto" : undefined;
}

export function useHorizontalScrollFade(
	ref: RefObject<HTMLElement | null>,
	contentIdentity: string | null,
) {
	const [edges, setEdges] = useState({ start: false, end: false });
	useLayoutEffect(() => {
		const row = ref.current;
		if (contentIdentity === null || !row) return;
		const measure = () => {
			const leading = Math.abs(row.scrollLeft);
			const trailing = Math.max(0, row.scrollWidth - row.clientWidth - leading);
			row.style.setProperty("--suggestions-fade-start", `${Math.min(leading, 24)}px`);
			row.style.setProperty("--suggestions-fade-end", `${Math.min(trailing, 24)}px`);
			const start = leading > 1;
			const end = trailing > 1;
			setEdges((previous) =>
				previous.start === start && previous.end === end ? previous : { start, end },
			);
		};
		const resize = new ResizeObserver(measure);
		resize.observe(row);
		for (const child of row.children) resize.observe(child);
		row.addEventListener("scroll", measure, { passive: true });
		measure();
		return () => {
			resize.disconnect();
			row.removeEventListener("scroll", measure);
		};
	}, [ref, contentIdentity]);
	return edges;
}
