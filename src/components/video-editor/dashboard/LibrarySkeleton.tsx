import { Skeleton } from "@heroui/react";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { libraryGridClassName } from "./libraryView";

const sharedGrid =
	"grid grid-cols-[repeat(auto-fill,minmax(min(100%,248px),1fr))] lg:grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] min-[1440px]:grid-cols-4 gap-x-7 gap-y-10 lg:gap-x-9";

export function LibrarySkeleton({ home }: { home?: boolean } = {}) {
	const { t: uiText } = useUiLocale();
	return (
		<div
			aria-label={uiText("ui.loadingProjects")}
			aria-busy="true"
			className={`pt-2 ${home ? libraryGridClassName : sharedGrid}`}
		>
			{[0, 1, 2, 3].map((key) => (
				<div key={key}>
					<Skeleton animationType="none" className="aspect-[4/3] w-full rounded-xl" />
					<div className="pt-3">
						<Skeleton
							animationType="none"
							className={`h-5 w-3/4 rounded ${home ? "mx-auto" : ""}`}
						/>
						{!home && (
							<Skeleton
								animationType="none"
								className="mt-1.5 h-6 w-1/2 rounded-full"
							/>
						)}
						{home && <div aria-hidden="true" className="mt-1.5 h-6" />}
					</div>
				</div>
			))}
		</div>
	);
}
