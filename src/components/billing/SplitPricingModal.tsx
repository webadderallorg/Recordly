import { Button, Modal } from "@heroui/react";
import { Briefcase, CloudArrowUp, type Icon, Link } from "@phosphor-icons/react";
import { useEffect } from "react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type { CloudBillingInterval, DesktopVariant } from "@/types/cloudBilling";
import { type UpgradeReason, useBilling } from "./BillingProvider";
import { CloudPlanPicker, IntervalPicker, PlanPrice, renderBenefits } from "./CloudPlanPicker";
import {
	canBuyDesktop,
	getOfferedIntervals,
	getPlusPrice,
	getYearlySavingsPercent,
	hasVerifiedCheckoutPrice,
} from "./pricingOffer";
import { UpgradeDialog } from "./UpgradeDialog";
import { useUpgradeHeading } from "./upgradePrompts";

/** Stripe states where a started subscription is waiting on a working payment method. */
const PAYMENT_FAILED_STATUSES = new Set(["incomplete", "past_due", "unpaid"]);
// Display-only fallback for official catalogs predating the Desktop offer.
const DESKTOP_PREVIEW_USD_CENTS = 6900;
const upgradeIconUrl = `${import.meta.env.BASE_URL}app-icons/recordlymac-512.png`;

function PricingView({ variant }: { variant: DesktopVariant }) {
	const { recordPricingView } = useBilling();
	useEffect(() => {
		recordPricingView(variant);
	}, [variant, recordPricingView]);
	return null;
}

/** Plus upgrade using Recordly styling and the verified billing catalog. */
export function SplitPricingModal({ onSignIn }: { onSignIn: () => void }) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const {
		status,
		catalog,
		catalogLoading,
		pricingOpen,
		setPricingOpen,
		user,
		loading,
		error,
		needsSignIn,
		refresh,
		busy,
		desktopLicense,
		startBilling,
		pendingCheckoutInterval,
		billingInterval,
		setBillingInterval,
		pricingReason,
		officialRelease,
	} = useBilling();
	// Offer yearly only once Stripe lists it and the server will check it out at
	// the displayed price; otherwise the modal stays on monthly as before.
	const offeredIntervals = getOfferedIntervals(catalog, status?.billing);
	const interval: CloudBillingInterval = offeredIntervals.includes(billingInterval)
		? billingInterval
		: (offeredIntervals[0] ?? "monthly");
	const price = getPlusPrice(catalog, interval);
	const plus = status?.billing.plan === "pro";
	const checkoutReady = Boolean(
		!plus &&
			status?.billing.checkoutAvailable &&
			status.billing.checkoutIntervals.includes(interval) &&
			hasVerifiedCheckoutPrice(catalog, status.billing, interval),
	);
	const portalAvailable = Boolean(status?.billing.portalAvailable);
	const manageSubscription = portalAvailable && (plus || !checkoutReady);
	const canReturnToCheckout = checkoutReady && pendingCheckoutInterval === interval;
	const paymentPending =
		!plus &&
		!manageSubscription &&
		pendingCheckoutInterval != null &&
		(pendingCheckoutInterval === interval ||
			!offeredIntervals.includes(pendingCheckoutInterval));
	const pricingLoading =
		!manageSubscription && (!checkoutReady || paymentPending) && (loading || catalogLoading);
	const checkingPricing = Boolean(user && !needsSignIn && pricingLoading);
	const retryPricing = !(manageSubscription || checkoutReady) || paymentPending;
	const showSubscriptionPricing = !plus && !manageSubscription;
	const previewOnly = !officialRelease && import.meta.env.VITE_DESKTOP_PRICE_PREVIEW === "true";
	const variant = status?.billing.desktopVariant;
	const testing = catalog?.desktopPricingTest === "offer-v1" || Boolean(variant);
	const desktopCents = catalog?.licensePreviewUsdCents ?? DESKTOP_PREVIEW_USD_CENTS;
	const eligible = Boolean(
		variant &&
			user &&
			!needsSignIn &&
			checkoutReady &&
			catalog?.limits &&
			!paymentPending &&
			desktopCents === 6900 &&
			(previewOnly ||
				(officialRelease &&
					desktopLicense?.result?.state === "inactive" &&
					!desktopLicense.result.error &&
					desktopLicense.result.checkoutReady)) &&
			(variant === "plus-only" || status?.billing.desktopOffer === "usd69-v1"),
	);
	const licensePreview =
		(!testing || (eligible && variant === "desktop")) &&
		(officialRelease || previewOnly) &&
		catalog?.limits &&
		showSubscriptionPricing &&
		!paymentPending &&
		offeredIntervals.length > 0
			? desktopCents
			: undefined;
	const currentPeriodEnd = status?.billing.currentPeriodEnd;
	const showError = Boolean(user && !loading && !needsSignIn && error);
	const paymentFailed = PAYMENT_FAILED_STATUSES.has(status?.billing.subscriptionStatus ?? "");
	// One status line at most: stacked notices read as noise next to a single action.
	const notice = plus
		? [
				t("active", "Your Plus plan is active."),
				status.billing.cancelAtPeriodEnd && currentPeriodEnd
					? t("ends", "It ends on {{date}}.", {
							date: new Date(currentPeriodEnd * 1000).toLocaleDateString(locale),
						})
					: "",
				t(
					"noExpiry",
					"Cloud recordings have no expiry while Plus is active. They expire 7 days after Plus ends.",
				),
				portalAvailable
					? t(
							"portal",
							"Manage your payment details or cancel in the secure billing portal.",
						)
					: "",
			]
				.filter(Boolean)
				.join(" ")
		: manageSubscription
			? paymentFailed
				? t(
						"paymentFailed",
						"Your payment didn’t go through. Update your payment method to start Plus.",
					)
				: t(
						"attention",
						"Your subscription needs attention. Open Manage subscription to review your payment details, invoices or cancellation options.",
					)
			: paymentPending
				? t(
						"checkout",
						"Complete checkout in your browser, then return here. Your plan will update after payment is confirmed.",
					)
				: checkingPricing && !busy
					? t("loadingPricing", "Loading pricing…")
					: null;
	const actionLabel =
		!user || needsSignIn
			? t("signInToUpgrade", "Sign in to upgrade")
			: paymentPending
				? t("checkPayment", "Check payment status")
				: manageSubscription
					? t("manage", "Manage subscription")
					: plus
						? t("refreshPlan", "Refresh plan")
						: checkoutReady || checkingPricing
							? licensePreview
								? t("cloudCheckout", "Start subscription")
								: t("continueToCheckout", "Continue to checkout")
							: t("retryPricing", "Retry loading pricing");
	const pending = Boolean(busy) || checkingPricing;
	const hasIntervalPicker = offeredIntervals.length > 1;
	const yearlySavings = hasIntervalPicker ? getYearlySavingsPercent(catalog) : null;
	const showAction = showSubscriptionPricing || currentPeriodEnd != null || portalAvailable;
	const heading = useUpgradeHeading(
		showSubscriptionPricing && (officialRelease || pricingReason !== "commercial")
			? pricingReason
			: null,
		showSubscriptionPricing
			? t("upgradeHeading", "Upgrade to {{plus}}", { plus: "Plus" })
			: "Plus",
	);
	const action = (
		<Button
			variant="primary"
			className="split-upgrade-cta h-auto min-h-10 w-full rounded-full whitespace-normal py-2 text-center"
			aria-label={actionLabel}
			isPending={Boolean(busy)}
			isDisabled={pending}
			onPress={() => {
				if (!user || needsSignIn) {
					setPricingOpen(false);
					onSignIn();
				} else if (retryPricing) void refresh();
				else void startBilling(manageSubscription ? "portal" : "checkout", interval);
			}}
		>
			{actionLabel}
		</Button>
	);
	// Keep the benefit that prompted the upgrade first.
	const benefits: Array<{ icon: Icon; label: string; reason?: UpgradeReason }> = [
		{
			reason: "share",
			icon: Link,
			label: t("outcomeLinksTitle", "Unlimited links with 1080p playback"),
		},
		{ icon: CloudArrowUp, label: t("outcomeStorageTitle", "Store everything on the cloud") },
	];
	if (officialRelease) {
		benefits.unshift({
			reason: "commercial",
			icon: Briefcase,
			label: t("outcomeLicenseTitle", "Use Recordly for commercial projects"),
		});
	}
	const leadIndex = benefits.findIndex((benefit) => benefit.reason === pricingReason);
	if (leadIndex > 0) benefits.unshift(...benefits.splice(leadIndex, 1));

	return (
		<UpgradeDialog
			isOpen={pricingOpen}
			onOpenChange={setPricingOpen}
			comparison={Boolean(licensePreview)}
		>
			{pricingOpen && eligible && variant && <PricingView variant={variant} />}
			{!licensePreview && (
				<Modal.Header
					className={
						showSubscriptionPricing ? "items-center gap-1 px-7 text-center" : "pe-8"
					}
				>
					{showSubscriptionPricing && (
						<img
							className="split-upgrade-icon"
							src={upgradeIconUrl}
							width={72}
							height={72}
							alt=""
						/>
					)}
					<Modal.Heading>{heading}</Modal.Heading>
					{showSubscriptionPricing && (
						<p className="split-upgrade-copy text-sm text-muted">
							{t("upgradeAudience", "For professionals and small teams")}
						</p>
					)}
				</Modal.Header>
			)}
			<Modal.Body className="flex min-w-0 flex-col gap-3">
				{licensePreview && catalog ? (
					<CloudPlanPicker
						limits={catalog.limits}
						licenseCents={licensePreview}
						previewOnly={previewOnly}
						onPurchase={
							officialRelease &&
							canBuyDesktop(status?.billing, desktopLicense?.result, licensePreview)
								? (devices) => void startBilling("desktop", undefined, devices)
								: undefined
						}
						prices={catalog.prices.filter((entry) =>
							offeredIntervals.includes(entry.interval),
						)}
						value={interval}
						onChange={setBillingInterval}
						disabled={pending}
					>
						{action}
					</CloudPlanPicker>
				) : (
					renderBenefits(t("yourBenefits", "Your Plus benefits"), benefits)
				)}
				{showError && error && (
					<p className="pricing-error" role="alert">
						{t(
							"connectionError",
							"We couldn’t connect to secure billing. Try again or refresh your plan, or contact support if the problem continues.",
						)}
						<ErrorReportButton error={error} context="billing" />
					</p>
				)}
				{!showError && notice && (
					<p className="pricing-feedback" role="status">
						{notice}
					</p>
				)}
			</Modal.Body>
			{showAction && !licensePreview && (
				<Modal.Footer className="split-upgrade-purchase shrink-0 flex-col items-stretch gap-2.5">
					{showSubscriptionPricing && (price || hasIntervalPicker) && (
						<div className="split-upgrade-plan flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
							{price && <PlanPrice price={price} />}
							{hasIntervalPicker && (
								<IntervalPicker
									value={interval}
									savings={yearlySavings}
									onChange={setBillingInterval}
									isDisabled={pending}
								/>
							)}
						</div>
					)}
					{action}
					{paymentPending && canReturnToCheckout && (
						<Button
							variant="ghost"
							isDisabled={pending}
							onPress={() => void startBilling("checkout", interval)}
						>
							{t("returnToCheckout", "Return to checkout")}
						</Button>
					)}
				</Modal.Footer>
			)}
		</UpgradeDialog>
	);
}
