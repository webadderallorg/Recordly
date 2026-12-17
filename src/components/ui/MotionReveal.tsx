import type { ReactNode } from "react";

/** Place spacing inside the panel so it collapses with its contents. */
export function MotionReveal({
	open,
	id,
	children,
}: {
	open: boolean;
	id?: string;
	children: ReactNode;
}) {
	return (
		<div className="motion-reveal" id={id} inert={!open} aria-hidden={!open}>
			<div>{children}</div>
		</div>
	);
}
