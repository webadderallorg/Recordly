import { Button, Modal } from "@heroui/react";
import { Briefcase, CloudArrowUp, type Icon, Link } from "@phosphor-icons/react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type { CloudBillingInterval, CloudBillingPrice } from "@/types/cloudBilling";
import { BillingIntervalSwitch } from "./BillingIntervalSwitch";
import { type UpgradeReason, useBilling } from "./BillingProvider";
import { formatPrice } from "./formatBillingValues";
import {
	getDiscountMonths,
	getOfferedIntervals,
	getPlusPrice,
	getYearlySavingsPercent,
	hasVerifiedCheckoutPrice,
} from "./pricingOffer";
import { useUpgradeHeading } from "./upgradePrompts";
import "./Billing.css";
import "./SplitPricingModal.css";

/** Stripe states where a started subscription is waiting on a working payment method. */
const PAYMENT_FAILED_STATUSES = new Set(["incomplete", "past_due", "unpaid"]);
const upgradeIconUrl = `${import.meta.env.BASE_URL}app-icons/recordlymac-512.png`;

function PlanPrice({ price }: { price: CloudBillingPrice }) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const yearly = price.interval === "yearly";
	const periods = getDiscountMonths(price);
	const { regularUnitAmount } = price;
	const amount = formatPrice(price, locale);
	const regularPrice =
		periods === null || regularUnitAmount === undefined
			? ""
			: formatPrice({ ...price, unitAmount: regularUnitAmount }, locale);
	const introPeriod =
		periods === null
			? null
			: yearly
				? periods === 1
					? t("firstYear", "first year")
					: t("firstYears", "first {{count}} years", { count: periods })
				: periods === 1
					? t("firstMonth", "first month")
					: t("firstMonths", "first {{count}} months", { count: periods });
	const renewal = regularPrice
		? yearly
			? t("thenYearly", "Then {{price}}/year", { price: regularPrice })
			: t("thenMonthly", "Then {{price}}/month", { price: regularPrice })
		: null;
	return (
		<div className="pricing-price-offer">
			<p className="text-sm font-medium text-foreground">
				<span className="pricing-price">{amount}</span>
				{!yearly && (
					<>
						{introPeriod && " "}
						<span
							className={
								introPeriod
									? "split-upgrade-price-period split-upgrade-copy text-xs font-normal text-muted"
									: "split-upgrade-price-period"
							}
						>
							{introPeriod ?? t("monthSuffix", "/month")}
						</span>
					</>
				)}
			</p>
			{yearly && (
				<p className="split-upgrade-copy text-[0.5625rem] leading-tight text-muted">
					{introPeriod ?? t("perYear", "Billed yearly")}
				</p>
			)}
			{renewal && (
				<p className="split-upgrade-price-note split-upgrade-copy text-xs text-foreground">
					{renewal}
				</p>
			)}
			{price.promotion === "early_bird" && regularPrice && (
				<p className="split-upgrade-early-bird split-upgrade-copy text-xs text-pretty text-muted">
					{t("earlyBirdEnds", "Early bird price ends with Recordly 2.0")}
				</p>
			)}
		</div>
	);
}

function IntervalPicker({
	value,
	savings,
	onChange,
	isDisabled,
}: {
	value: CloudBillingInterval;
	savings: number | null;
	onChange: (interval: CloudBillingInterval) => void;
	isDisabled: boolean;
}) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const yearly = value === "yearly";
	return (
		<div
			className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1 gap-y-1 text-xs font-medium text-muted"
			role="group"
			aria-label={t("billingPeriod", "Billing period")}
		>
			<span aria-hidden="true" className={!yearly ? "text-foreground" : undefined}>
				{t("billingMonthly", "Monthly")}
			</span>
			<BillingIntervalSwitch
				label={t("billingYearly", "Yearly")}
				isSelected={yearly}
				isDisabled={isDisabled}
				onChange={(selected) => onChange(selected ? "yearly" : "monthly")}
			/>
			<span className="inline-flex min-w-0 items-center gap-1">
				<span aria-hidden="true" className={yearly ? "text-foreground" : undefined}>
					{t("billingYearly", "Yearly")}
				</span>
				{savings !== null && (
					<span className="pricing-saving split-upgrade-saving">
						<span aria-hidden="true">
							{new Intl.NumberFormat(locale, { style: "percent" }).format(
								-savings / 100,
							)}
						</span>
						<span className="sr-only">
							{t("yearlySave", "Save {{percent}}%", { percent: savings })}
						</span>
					</span>
				)}
			</span>
		</div>
	);
}

/** Plus upgrade using Recordly styling and the verified billing catalog. */
export function SplitPricingModal({ onSignIn }: { onSignIn: () => void }) {
	const t = useScopedT("billing");
	const { locale, t: appT } = useI18n();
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
							? t("continueToCheckout", "Continue to checkout")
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
		<Modal isOpen={pricingOpen} onOpenChange={setPricingOpen}>
			<Modal.Backdrop variant="blur">
				<Modal.Container size="sm" scroll="inside" placement="center">
					<Modal.Dialog
						aria-label="Recordly Plus"
						className="split-upgrade-modal max-sm:p-5"
					>
						<Modal.CloseTrigger aria-label={appT("common.actions.close", "Close")} />
						<Modal.Header
							className={
								showSubscriptionPricing
									? "items-center gap-1 px-7 text-center"
									: "pe-8"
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
						<Modal.Body className="flex min-w-0 flex-col gap-3">
							<ul
								className="split-upgrade-benefits split-upgrade-copy grid gap-2.5 py-2 text-sm text-foreground"
								aria-label={t("yourBenefits", "Your Plus benefits")}
							>
								{benefits.map(({ icon: BenefitIcon, label }) => (
									<li key={label} className="flex items-start gap-2.5">
										<BenefitIcon
											className="mt-0.5 shrink-0 text-muted"
											size={16}
											aria-hidden="true"
										/>
										{label}
									</li>
								))}
							</ul>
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
						{showAction && (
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
										else
											void startBilling(
												manageSubscription ? "portal" : "checkout",
												interval,
											);
									}}
								>
									{actionLabel}
								</Button>
								{officialRelease && (
									<p className="text-xs text-muted">
										{t(
											"officialCommercialUseNotice",
											"Commercial use of the official Recordly 2.0 binary requires Plus. Self-built versions remain AGPLv3.",
										)}
									</p>
								)}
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
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
