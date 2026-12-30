import { Button, Modal } from "@heroui/react";
import { Briefcase, CloudArrowUp, EyeSlash, type Icon, Link } from "@phosphor-icons/react";
import { useEffect } from "react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import {
	type CloudBillingInterval,
	type DesktopVariant,
	verifiedDesktopPrice,
} from "@/types/cloudBilling";
import { BillingLogo } from "./BillingLogo";
import { type UpgradeReason, useBilling } from "./BillingProvider";
import { CloudPlanPicker, IntervalPicker, PlanPrice, renderBenefits } from "./CloudPlanPicker";
import {
	canBuyDesktop,
	type DesktopQuote,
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
function PricingView({ variant }: { variant: DesktopVariant }) {
	const { recordPricingView } = useBilling();
	useEffect(() => {
		recordPricingView(variant);
	}, [variant, recordPricingView]);
	return null;
}

/** Cloud upgrade using Recordly styling and the verified billing catalog. */
export function SplitPricingModal({
	onSignIn,
	onPreviewPlan,
}: {
	onSignIn: () => void;
	onPreviewPlan?: (plan: DesktopQuote | CloudBillingInterval) => void;
}) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const {
		status,
		catalog,
		initialPrices,
		previewCatalog,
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
		isMac,
	} = useBilling();
	const devCatalog = import.meta.env.DEV ? (catalog ?? previewCatalog) : null;
	const previewOnly =
		!officialRelease &&
		(import.meta.env.VITE_DESKTOP_PRICE_PREVIEW === "true" ||
			devCatalog?.licensePreviewUsdCents != null);
	// A saved catalog can fill the first frame, never verify checkout or an experiment.
	const displayCatalog =
		catalog ?? (officialRelease ? (initialPrices ?? null) : previewOnly ? devCatalog : null);
	// Offer yearly only once Stripe lists it and the server will check it out at
	// the displayed price. A public fallback catalog is for display only.
	const offeredIntervals = getOfferedIntervals(
		displayCatalog,
		catalog ? status?.billing : undefined,
	);
	const interval: CloudBillingInterval = offeredIntervals.includes(billingInterval)
		? billingInterval
		: (offeredIntervals[0] ?? "monthly");
	const price = getPlusPrice(displayCatalog, interval);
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
	const variant = status?.billing.desktopVariant;
	const testing = Boolean(displayCatalog?.desktopPricingTest || variant);
	const assigned = verifiedDesktopPrice(status?.billing);
	const desktopCents = testing
		? assigned
		: (displayCatalog?.licensePreviewUsdCents ?? DESKTOP_PREVIEW_USD_CENTS);
	const flexible = Boolean(status?.billing.desktopExperiment);
	const eligible = Boolean(
		!paymentPending &&
			(!flexible || pendingCheckoutInterval == null) &&
			variant &&
			user &&
			!needsSignIn &&
			checkoutReady &&
			catalog?.limits &&
			(variant === "plus-only" || assigned !== undefined) &&
			(previewOnly ||
				(officialRelease &&
					desktopLicense?.result?.state === "inactive" &&
					!desktopLicense.result.error &&
					desktopLicense.result.checkoutReady)),
	);
	const translations = eligible && flexible ? status?.billing.desktopCopy : undefined;
	const copy = translations?.[locale] ?? translations?.[locale.split("-")[0]];
	const licensePreview =
		(!testing || eligible) &&
		(officialRelease || previewOnly) &&
		displayCatalog?.limits &&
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
				t("active", "Your Cloud plan is active."),
				status.billing.cancelAtPeriodEnd && currentPeriodEnd
					? t("ends", "It ends on {{date}}.", {
							date: new Date(currentPeriodEnd * 1000).toLocaleDateString(locale),
						})
					: "",
				t(
					"noExpiry",
					"Cloud recordings have no expiry while Cloud is active. They expire 7 days after Cloud ends.",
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
						"Your payment didn’t go through. Update your payment method to start Cloud.",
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
				: checkingPricing && !busy && !price
					? t("loadingPricing", "Loading pricing…")
					: null;
	const defaultActionLabel =
		licensePreview && onPreviewPlan
			? t("cloudCheckout", "Start subscription")
			: !user || needsSignIn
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
	const actionLabel = copy?.cloudButton ?? defaultActionLabel;
	const pending = Boolean(busy) || checkingPricing;
	const hasIntervalPicker = offeredIntervals.length > 1;
	const yearlySavings = hasIntervalPicker ? getYearlySavingsPercent(displayCatalog) : null;
	const showAction = showSubscriptionPricing || currentPeriodEnd != null || portalAvailable;
	const heading = useUpgradeHeading(
		showSubscriptionPricing && (officialRelease || pricingReason !== "commercial")
			? pricingReason
			: null,
		showSubscriptionPricing
			? t("upgradeHeading", "Upgrade to {{plus}}", { plus: "Cloud" })
			: "Cloud",
	);
	const signIn = () => {
		setPricingOpen(false);
		onSignIn();
	};
	const signedOut = !user || needsSignIn;
	const desktopReady =
		Boolean(catalog) && canBuyDesktop(status?.billing, desktopLicense?.result, licensePreview);
	const action = (
		<Button
			variant="primary"
			className="split-upgrade-cta h-auto min-h-10 w-full rounded-full whitespace-normal py-2 text-center"
			aria-label={actionLabel}
			isPending={Boolean(busy)}
			isDisabled={pending}
			onPress={() => {
				if (licensePreview && onPreviewPlan) return onPreviewPlan(interval);
				if (signedOut) return signIn();
				if (retryPricing) void refresh();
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
	if (isMac) {
		benefits.push({
			reason: "redact",
			icon: EyeSlash,
			label: t("automaticRedaction", "Mask sensitive data in recordings"),
		});
	}
	const leadIndex = benefits.findIndex((benefit) => benefit.reason === pricingReason);
	if (leadIndex > 0) benefits.unshift(...benefits.splice(leadIndex, 1));

	return (
		<UpgradeDialog
			isOpen={pricingOpen}
			onOpenChange={setPricingOpen}
			comparison={Boolean(licensePreview)}
			reason={pricingReason}
		>
			{pricingOpen && eligible && variant && <PricingView variant={variant} />}
			{!licensePreview && (
				<Modal.Header
					className={
						showSubscriptionPricing ? "items-center gap-1 px-7 text-center" : "pe-8"
					}
				>
					{showSubscriptionPricing && <BillingLogo />}
					<Modal.Heading>{copy?.heading ?? heading}</Modal.Heading>
					{showSubscriptionPricing && (
						<p className="split-upgrade-copy text-sm text-muted">
							{copy?.subtitle ??
								(pricingReason === "redact"
									? t(
											"upgradeDescriptionRedact",
											"Find and mask sensitive details in recordings.",
										)
									: t("upgradeAudience", "For professionals and small teams"))}
						</p>
					)}
				</Modal.Header>
			)}
			<Modal.Body className="flex min-w-0 flex-col gap-3">
				{licensePreview && displayCatalog ? (
					<CloudPlanPicker
						copy={copy}
						limits={displayCatalog.limits}
						licenseCents={licensePreview}
						previewOnly={previewOnly}
						showAutomaticRedaction={isMac}
						onPurchase={
							!officialRelease
								? undefined
								: signedOut
									? signIn
									: desktopReady
										? (devices) =>
												void startBilling("desktop", undefined, devices)
										: undefined
						}
						onRetryDesktop={
							officialRelease &&
							!signedOut &&
							!desktopReady &&
							!checkingPricing &&
							!desktopLicense?.loading
								? async () => {
										await Promise.all([refresh(), desktopLicense?.run("sync")]);
									}
								: undefined
						}
						prices={displayCatalog.prices.filter((entry) =>
							offeredIntervals.includes(entry.interval),
						)}
						value={interval}
						onChange={setBillingInterval}
						disabled={Boolean(busy)}
						onPreviewDesktop={onPreviewPlan}
					>
						{action}
					</CloudPlanPicker>
				) : (
					renderBenefits(t("yourBenefits", "Your Cloud benefits"), benefits)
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
									isDisabled={Boolean(busy)}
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
