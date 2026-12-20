import { type ReactNode, useEffect, useState } from "react";
import "./loading-transition.css";

/** Keep the placeholder underneath the reveal so loading never flashes an empty page. */
export function LoadingTransition({
	loading,
	fallback,
	children,
	deferContent = false,
	prepareContent = false,
	instant = false,
	className = "",
}: {
	loading: boolean;
	fallback: ReactNode;
	children: ReactNode;
	deferContent?: boolean;
	prepareContent?: boolean;
	instant?: boolean;
	className?: string;
}) {
	const [retainingPlaceholder, setRetainingPlaceholder] = useState(loading);
	useEffect(() => {
		if (instant) return;
		if (loading) {
			setRetainingPlaceholder(true);
			return;
		}
		const timer = window.setTimeout(() => setRetainingPlaceholder(false), 200);
		return () => window.clearTimeout(timer);
	}, [loading, instant]);
	const preparing = loading && prepareContent && !deferContent;
	return (
		<div className={`loading-transition ${className}`} data-loading={loading}>
			{(!loading || preparing) && !deferContent && (
				<div
					inert={preparing}
					aria-hidden={preparing || undefined}
					className={
						!instant && retainingPlaceholder && !preparing
							? "loading-content-enter"
							: undefined
					}
					// The preview needs its final layout size while it prepares the first frame.
					style={preparing ? { opacity: 0 } : undefined}
				>
					{children}
				</div>
			)}
			{(loading || (!instant && retainingPlaceholder)) && (
				<div
					className="loading-placeholder"
					data-retiring={!loading}
					data-covering={preparing || undefined}
					aria-hidden={!loading || undefined}
					inert={!loading}
				>
					{fallback}
				</div>
			)}
		</div>
	);
}
