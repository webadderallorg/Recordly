import { Button, Card, ProgressBar } from "@heroui/react";
import { Cloud } from "@phosphor-icons/react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { useI18n } from "@/contexts/I18nContext";
import { useBilling } from "./BillingProvider";
import { formatCloudBytes } from "./formatBillingValues";
import { showUpgradePromotion, UpgradeButton } from "./UpgradeButton";
import "./Billing.css";

export function CloudUsageCard({
	onSignIn,
	className = "",
	lowStorageOnly = false,
	showUpgrade = true,
}: {
	onSignIn?: () => void;
	className?: string;
	lowStorageOnly?: boolean;
	showUpgrade?: boolean;
}) {
	const { t, locale } = useI18n();
	const { user, status, fallbackUsage, usagePreview, loading, error, refresh } = useBilling();
	const showUpgradeAction = showUpgrade && showUpgradePromotion();
	const usage = status?.usage ?? (fallbackUsage ? null : usagePreview?.usage);
	const plus = (status?.billing.plan ?? usagePreview?.plan) === "pro";
	const unlimited = plus && usage?.storageLimitBytes === null;
	const recordings = usage?.recordings ?? fallbackUsage?.recordings;
	const knownUsage = recordings !== undefined;
	const storageLimit = usage?.storageLimitBytes ?? 0;
	const usedBytes = usage?.storageBytes ?? 0;
	const remaining =
		usage?.recordingLimit == null
			? undefined
			: Math.max(0, usage.recordingLimit - usage.recordings);
	const recordingCount = t("billing.recordingCount", "{{number}} cloud recordings", {
		count: recordings ?? 0,
		number: new Intl.NumberFormat(locale).format(recordings ?? 0),
	});
	if (lowStorageOnly && (unlimited || (plus && storageLimit - usedBytes > 5_000_000_000)))
		return null;
	return (
		<Card
			className={`cloud-usage-card ${className}`}
			aria-label={t("settings.cloudUsage.label", "Cloud usage")}
		>
			{plus && (
				<Card.Header>
					<div className="cloud-usage-heading">
						<Cloud size={16} aria-hidden="true" />
						<Card.Title>{t("settings.cloudUsage.plus", "Cloud storage")}</Card.Title>
					</div>
				</Card.Header>
			)}
			<Card.Content>
				{!user ? (
					<p>
						{t(
							"settings.cloudUsage.signIn",
							"Sign in to share recordings and see your cloud usage.",
						)}
					</p>
				) : !knownUsage ? (
					<p role={error && !loading ? "alert" : "status"}>
						{loading
							? t("settings.cloudUsage.loading", "Loading usage…")
							: t("settings.cloudUsage.unavailable", "Cloud usage is unavailable.")}
						{error && !loading && (
							<ErrorReportButton error={error} context="cloud-usage" />
						)}
					</p>
				) : (
					<>
						<p className="cloud-usage-count">
							{plus && usage
								? unlimited
									? t(
											"settings.cloudUsage.unlimited",
											"{{used}} used · Unlimited storage",
											{
												used: formatCloudBytes(usedBytes, locale),
											},
										)
									: t("settings.cloudUsage.storage", "{{used}} of {{limit}}", {
											used: formatCloudBytes(usedBytes, locale),
											limit: formatCloudBytes(storageLimit, locale),
										})
								: recordingCount}
						</p>
						{plus && usage && !unlimited && (
							<ProgressBar
								aria-label={t(
									"settings.cloudUsage.usedLabel",
									"Cloud storage used",
								)}
								value={Math.min(usedBytes, storageLimit)}
								maxValue={Math.max(storageLimit, 1)}
								size="sm"
							>
								<ProgressBar.Track>
									<ProgressBar.Fill />
								</ProgressBar.Track>
							</ProgressBar>
						)}
						{plus && usage && <p>{recordingCount}</p>}
						{remaining !== undefined && (
							<p>
								{t("billing.remainingCount", "{{number}} recordings remaining", {
									count: remaining,
									number: new Intl.NumberFormat(locale).format(remaining),
								})}
							</p>
						)}
					</>
				)}
				{user && error && !loading && !knownUsage && (
					<>
						<Button
							variant="ghost"
							size="sm"
							className="cloud-usage-retry"
							onPress={() => void refresh()}
						>
							{t("settings.cloudUsage.retry", "Retry usage")}
						</Button>
					</>
				)}
			</Card.Content>
			{(showUpgradeAction || (!user && onSignIn)) && (
				<Card.Footer>
					{showUpgradeAction && (
						<UpgradeButton
							label={t("billing.upgradeShort", "Upgrade")}
							className="w-full"
						/>
					)}
					{!user && onSignIn && (
						<Button variant="ghost" size="sm" className="w-full" onPress={onSignIn}>
							{t("settings.cloudUsage.signInFree", "Sign in for free")}
						</Button>
					)}
				</Card.Footer>
			)}
		</Card>
	);
}
