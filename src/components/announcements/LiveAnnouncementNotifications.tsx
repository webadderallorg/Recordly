import { useEffect, useRef, useSyncExternalStore } from "react";
import { SUPPRESSED_TOAST, toast } from "@/components/ui/toast";
import { BUNDLED_ANNOUNCEMENT_FEED } from "@/content/announcements";
import { useI18n } from "@/contexts/I18nContext";
import { runAnnouncementAction } from "@/lib/announcementActions";
import {
	dismissAnnouncements,
	readAnnouncementImpressionCounts,
	readDismissedAnnouncementIds,
	recordAnnouncementImpression,
} from "@/lib/announcementState";
import type { AnnouncementAudience } from "@/lib/announcements";
import { parseAnnouncementFeed, selectAnnouncements } from "@/lib/announcements";
import { shouldDeferAnnouncements } from "@/lib/focusMode";
import { subscribeToFocusMode } from "@/lib/focusModeSync";

const DEFAULT_NOTIFICATION_DURATION_SECONDS = 10;
const MAX_NOTIFICATIONS_PER_LOAD = 5;

export function LiveAnnouncementNotifications({ audience }: { audience: AnnouncementAudience }) {
	const { t } = useI18n();
	const deferred = useSyncExternalStore(
		subscribeToFocusMode,
		shouldDeferAnnouncements,
		shouldDeferAnnouncements,
	);
	const session = useRef(new Map<string, "shown" | "interrupted">());

	useEffect(() => {
		if (deferred) return;
		let cancelled = false;

		const showNotifications = async () => {
			const [appVersion, remoteFeed] = await Promise.all([
				window.electronAPI.getAppVersion().catch(() => "0.0.0"),
				window.electronAPI.getAnnouncements().catch(() => null),
			]);

			if (cancelled || shouldDeferAnnouncements()) {
				return;
			}

			const dismissedIds = new Set(readDismissedAnnouncementIds());
			const impressionCounts = readAnnouncementImpressionCounts();
			// Resume the interrupted impression without spending another one. Only adjust
			// the selection snapshot, so expiry, audience and dismissals still apply.
			for (const [id, status] of session.current) {
				if (status === "interrupted" && impressionCounts[id] > 0) impressionCounts[id]--;
			}
			const notifications = selectAnnouncements({
				bundled: BUNDLED_ANNOUNCEMENT_FEED.announcements,
				remote: parseAnnouncementFeed(remoteFeed).announcements,
				dismissedIds,
				impressionCounts,
				appVersion,
				audience,
			})
				.filter((announcement) => announcement.presentation === "notification")
				.slice(0, MAX_NOTIFICATIONS_PER_LOAD);

			for (const announcement of notifications) {
				const previous = session.current.get(announcement.id);
				if (previous === "shown") continue;

				const dismiss = () => dismissAnnouncements([announcement.id]);
				const controls = {
					action: announcement.controls?.action !== false,
				};
				const action = announcement.action;

				const key = toast(
					<span className="cursor-text select-text font-semibold">
						{announcement.title}
					</span>,
					{
						id: `live-announcement:${announcement.id}`,
						description: (
							<div className="cursor-text select-text">
								<p className="whitespace-pre-line leading-relaxed">
									{announcement.body}
								</p>
							</div>
						),
						duration:
							(announcement.displayDurationSeconds ??
								DEFAULT_NOTIFICATION_DURATION_SECONDS) * 1_000,
						onDismiss: dismiss,
						onSilenced: () => session.current.set(announcement.id, "interrupted"),
						action:
							action && controls.action
								? {
										label: action.label,
										onClick: () => {
											void runAnnouncementAction(action)
												.then((result) => {
													if (result.success) {
														dismiss();
														return;
													}
													toast.error(
														result.error ||
															t(
																"announcements.openFailed",
																"Failed to open link.",
															),
													);
												})
												.catch((error) => {
													toast.error(
														`${t("announcements.openFailed", "Failed to open link.")} ${String(error)}`,
													);
												});
										},
									}
								: undefined,
					},
				);
				if (key === SUPPRESSED_TOAST) return;
				session.current.set(announcement.id, "shown");
				if (!previous) recordAnnouncementImpression(announcement.id);
			}
		};

		void showNotifications();
		return () => {
			cancelled = true;
		};
	}, [audience, deferred, t]);

	return null;
}
