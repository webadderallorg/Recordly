import { Card, Skeleton } from "@heroui/react";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { LoadingFrameHeader } from "../layout/LoadingFrameHeader";
import { LibrarySkeleton } from "./LibrarySkeleton";

/** Match the Home sidebar, compact toolbar and project cards while startup loads. */
export function HomeLoadingSkeleton() {
	const { t: uiText } = useUiLocale();
	return (
		<div
			role="status"
			aria-label={uiText("ui.loadingHome")}
			aria-busy="true"
			className="dashboard-shell flex h-screen flex-col overflow-hidden bg-background text-foreground"
		>
			<span className="sr-only">{uiText("ui.loadingHome2")}</span>
			<LoadingFrameHeader home />
			<div className="flex min-h-0 flex-1">
				<div
					data-loading-home-sidebar
					aria-hidden="true"
					className="flex w-48 shrink-0 flex-col px-4 pb-5 pt-3 lg:w-56"
				>
					<Skeleton className="mb-5 h-10 w-full rounded-lg" />
					<nav className="flex flex-col gap-1">
						<Skeleton className="h-10 w-full rounded-lg" />
						<Skeleton className="h-10 w-full rounded-lg" />
					</nav>
					<div className="mt-9 mb-2 flex h-7 items-center justify-between pl-3">
						<Skeleton className="h-4 w-16 rounded" />
						<Skeleton className="size-7 rounded-lg" />
					</div>
					<div className="mt-auto flex flex-col gap-1">
						<Skeleton className="h-10 w-full rounded-lg" />
						<Skeleton className="h-10 w-full rounded-lg" />
					</div>
				</div>
				<Card
					data-loading-home-panel
					aria-hidden="true"
					className="app-frame-surface my-3 mr-3 min-w-0 flex-1 gap-0 overflow-hidden rounded-3xl bg-surface p-0 shadow-sm"
				>
					<header className="flex shrink-0 items-center justify-between gap-4 px-7 pt-6 pb-5 lg:px-10">
						<div className="flex min-w-0 items-baseline gap-3">
							<Skeleton className="h-7 w-32 rounded" />
							<Skeleton className="h-4 w-16 rounded" />
						</div>
						<div className="flex shrink-0 items-center gap-1">
							<Skeleton className="size-9 rounded-lg" />
							<Skeleton className="size-9 rounded-lg" />
							<Skeleton className="ml-2 h-9 w-24 rounded-lg" />
						</div>
					</header>
					<div className="overflow-hidden px-7 pb-10 lg:px-10">
						<LibrarySkeleton />
					</div>
				</Card>
			</div>
		</div>
	);
}
