import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Swap views immediately while the surrounding layout follows the new content.
 * Measure a stable inner box so the outer height never feeds back into itself. */
export function MotionPanel({ view, children }: { view: string; children: ReactNode }) {
	const panel = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const outer = panel.current;
		const inner = content.current;
		if (!outer || !inner) return;
		const measure = () => {
			outer.style.height = `${inner.offsetHeight}px`;
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(inner);
		return () => observer.disconnect();
	}, []);

	return (
		<div
			ref={panel}
			className="motion-height w-full min-w-0 shrink-0 overflow-clip [overflow-clip-margin:4px]"
		>
			<div ref={content}>
				<div key={view} className="motion-enter flow-root">
					{children}
				</div>
			</div>
		</div>
	);
}
