import { Skeleton } from "@heroui/react";
import type { HTMLAttributes } from "react";
import { useI18n } from "@/contexts/I18nContext";

/** Keep the timeline wireframe consistent during startup and media loading. */
export function TimelineLoadingSkeleton({
	className = "min-h-0 flex-1 pt-2",
	style,
}: Pick<HTMLAttributes<HTMLDivElement>, "className" | "style">) {
	const { t } = useI18n();
	return (
		<div
			data-loading-timeline
			role="status"
			aria-label={t("ui.loadingTimeline")}
			aria-busy="true"
			className={className}
			style={style}
		>
			<div aria-hidden="true" className="loading-track">
				<Skeleton className="loading-track-ruler rounded" />
				<Skeleton className="loading-track-clip rounded-lg" />
				<Skeleton className="loading-track-head rounded-full" />
				<Skeleton className="loading-track-line" />
			</div>
		</div>
	);
}
