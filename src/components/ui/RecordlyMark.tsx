import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/** Shares the boot screen's mark styles in index.html, tinted by the surrounding control. */
export function RecordlyMark({ className, style }: { className?: string; style?: CSSProperties }) {
	return (
		<span
			aria-hidden="true"
			className={cn("recordly-mark relative inline-block size-4 shrink-0", className)}
			style={style}
		/>
	);
}
