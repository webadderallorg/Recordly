import { Skeleton } from "@heroui/react";
import { AppFrameHeader } from "./AppFrameHeader";

/** Reserve the same breadcrumb, actions and account space as the app header. */
export function LoadingFrameHeader({ home = false }: { home?: boolean }) {
	return (
		<AppFrameHeader>
			<div
				aria-hidden="true"
				className="loading-frame-start flex min-w-0 items-center gap-3 overflow-hidden"
			>
				{!home && <Skeleton className="loading-home-button shrink-0 rounded-lg" />}
				<Skeleton className="loading-title rounded" />
				{window.electronAPI?.agentSettings && (
					<Skeleton className="loading-mcp shrink-0 rounded-lg" />
				)}
			</div>
			<div aria-hidden="true" className="loading-header-end flex items-center gap-3">
				{home && <span className="home-header-update-slot" />}
				<Skeleton
					className={`loading-upgrade rounded-lg${home ? " home-header-upgrade" : ""}`}
				/>
				{home ? (
					<Skeleton className="loading-account rounded-full" />
				) : (
					<>
						<Skeleton className="loading-history rounded-lg" />
						<Skeleton className="loading-feedback rounded-lg" />
						<Skeleton className="loading-publish rounded-lg" />
					</>
				)}
			</div>
		</AppFrameHeader>
	);
}
