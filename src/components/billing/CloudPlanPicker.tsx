import { Button } from "@heroui/react";
import NumberFlow, { type Format } from "@number-flow/react";
import {
	ArrowsClockwise,
	CaretDown,
	Cloud,
	Desktop,
	EyeSlash,
	type Icon,
	Infinity as InfinityIcon,
	Link,
	PlayCircle,
} from "@phosphor-icons/react";
import { type ReactNode, useId, useState } from "react";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type {
	CloudBillingInterval,
	CloudBillingLimits,
	CloudBillingPrice,
	PricingCopy,
} from "@/types/cloudBilling";
import { BillingIntervalSwitch } from "./BillingIntervalSwitch";
import { formatCloudBytes, formatPrice, priceFormat } from "./formatBillingValues";
import {
	type DesktopQuote,
	desktopQuote,
	getDiscountMonths,
	getYearlySavingsPercent,
	MAX_PREVIEW_LICENSES,
} from "./pricingOffer";

const rollTiming = { duration: 320, easing: "cubic-bezier(.22, 1, .36, 1)" };

function RollingNumber({ value, format }: { value: number; format?: Format }) {
	const { locale } = useI18n();
	return (
		<>
			<span className="sr-only">{new Intl.NumberFormat(locale, format).format(value)}</span>
			<NumberFlow
				aria-hidden="true"
				className="tabular-nums"
				value={value}
				locales={locale}
				format={format}
				transformTiming={rollTiming}
				spinTiming={rollTiming}
				opacityTiming={{ duration: 120 }}
				respectMotionPreference
			/>
		</>
	);
}

function RollingPrice({
	cents,
	currency = "usd",
}: {
	cents: number;
	currency?: CloudBillingPrice["currency"];
}) {
	return (
		<RollingNumber value={cents / 100} format={priceFormat({ unitAmount: cents, currency })} />
	);
}

export function PlanPrice({
	price,
	comparison = false,
}: {
	price: CloudBillingPrice;
	comparison?: boolean;
}) {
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
	const yearlyMonthlyRate = yearly && introPeriod === null;
	const headlineCents = yearlyMonthlyRate ? Math.round(price.unitAmount / 12) : price.unitAmount;
	return (
		<div className="pricing-price-offer">
			<p
				className={
					comparison ? "text-sm text-muted" : "text-sm font-medium text-foreground"
				}
			>
				<span
					className={
						comparison
							? "text-3xl font-semibold tracking-tight text-foreground tabular-nums"
							: "pricing-price"
					}
				>
					{comparison ? (
						<RollingPrice cents={headlineCents} currency={price.currency} />
					) : (
						formatPrice({ ...price, unitAmount: headlineCents }, locale)
					)}
				</span>
				{(!yearly || yearlyMonthlyRate) && (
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
				<p
					className={
						comparison
							? "split-upgrade-copy text-xs text-muted"
							: "split-upgrade-copy text-[0.5625rem] leading-tight text-muted"
					}
				>
					{introPeriod ?? t("billedYearly", "{{price}} billed yearly", { price: amount })}
				</p>
			)}
			{renewal && (
				<p className="split-upgrade-price-note split-upgrade-copy text-xs text-muted">
					{renewal}
				</p>
			)}
		</div>
	);
}

export function IntervalPicker({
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

export function renderBenefits(heading: string, benefits: { icon: Icon; label: string }[]) {
	return (
		<ul
			className="split-upgrade-benefits split-upgrade-copy grid gap-2.5 py-2 text-sm text-foreground"
			aria-label={heading}
		>
			{benefits.map(({ icon, label }) => (
				<Feature key={label} icon={icon}>
					{label}
				</Feature>
			))}
		</ul>
	);
}

function Feature({ icon: Icon, children }: { icon: Icon; children: ReactNode }) {
	return (
		<li className="flex items-start gap-2.5">
			<Icon className="mt-0.5 shrink-0 text-muted" size={16} aria-hidden="true" />
			{children}
		</li>
	);
}

function PlanFeatures({ children }: { children: ReactNode }) {
	const t = useScopedT("billing");
	const [expanded, setExpanded] = useState(false);
	const id = useId();
	return (
		<div className="plan-details">
			<button
				type="button"
				className="plan-disclosure motion-surface"
				aria-expanded={expanded}
				aria-controls={id}
				onClick={() => setExpanded(!expanded)}
			>
				{t("planIncludes", "What’s included")}{" "}
				<CaretDown className="motion-caret" size={16} aria-hidden="true" />
			</button>
			<div id={id} className="motion-reveal">
				<div>
					<ul className="plan-features">{children}</ul>
				</div>
			</div>
		</div>
	);
}

function DeviceSelector({
	additionalCents,
	quote,
	disabled,
	onChange,
}: {
	quote: DesktopQuote;
	additionalCents: number;
	disabled: boolean;
	onChange: (count: number) => void;
}) {
	const t = useScopedT("billing");
	// While dragging, keep the thumb under the pointer. Only whole devices affect pricing.
	const [position, setPosition] = useState<number | null>(null);
	const devices = t("devices", "Devices");
	return (
		<div className="device-selector">
			<div className="device-summary">
				<span>
					<RollingNumber value={quote.quantity} />{" "}
					{t("deviceUnit", quote.quantity === 1 ? "device" : "devices", {
						count: quote.quantity,
					})}
				</span>
				{additionalCents > 0 && (
					<span className="device-calculation">
						+ <RollingPrice cents={additionalCents} />
						{quote.discountPercent > 0 && (
							<span className="plan-saving">
								<RollingNumber
									value={-quote.discountPercent / 100}
									format={{ style: "percent" }}
								/>
							</span>
						)}
					</span>
				)}
			</div>
			<div
				onPointerDownCapture={(event) => {
					if (!disabled && event.button === 0) setPosition(quote.quantity);
				}}
				onPointerCancel={() => setPosition(null)}
				onKeyDownCapture={() => setPosition(null)}
			>
				<Slider
					aria-label={devices}
					min={1}
					max={MAX_PREVIEW_LICENSES}
					step={position === null ? 1 : 0.01}
					formatOptions={{ maximumFractionDigits: 0 }}
					value={[position ?? quote.quantity]}
					disabled={disabled}
					onValueChange={([next]) => {
						if (position !== null) setPosition(next);
						onChange(Math.round(next));
					}}
					onValueCommit={() => setPosition(null)}
				/>
			</div>
		</div>
	);
}

export function CloudPlanPicker({
	copy,
	limits,
	licenseCents,
	previewOnly = false,
	showAutomaticRedaction = false,
	onPurchase,
	onRetryDesktop,
	prices,
	value,
	onChange,
	disabled,
	children,
	onPreviewDesktop,
}: {
	copy?: PricingCopy;
	limits: CloudBillingLimits;
	licenseCents: number;
	previewOnly?: boolean;
	showAutomaticRedaction?: boolean;
	onPurchase?: (devices: number) => void;
	onRetryDesktop?: () => Promise<void>;
	prices: CloudBillingPrice[];
	value: CloudBillingInterval;
	onChange: (interval: CloudBillingInterval) => void;
	disabled: boolean;
	children: ReactNode;
	onPreviewDesktop?: (quote: DesktopQuote) => void;
}) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const [verification, setVerification] = useState<"checking" | "retried">();
	const [quantity, setQuantity] = useState(1);
	const quote = desktopQuote(licenseCents, quantity);

	const price = prices.find((entry) => entry.interval === value);
	if (!price) return null;
	const desktop = copy?.desktopHeading ?? t("desktopLicense", "Desktop license");
	const cloud = copy?.cloudHeading ?? t("cloudName", "Cloud");
	const automaticRedaction = t("automaticRedaction", "Mask sensitive data in recordings");
	const savings = getYearlySavingsPercent({ prices });
	return (
		<div className="plan-options plan-volume">
			<section className="plan-option" aria-label={desktop}>
				<div className="plan-band">
					{previewOnly
						? t("desktopPreview", "Desktop pricing preview")
						: (copy?.desktopBadge ?? t("oneTimePayment", "One-time purchase"))}
				</div>
				<div className="plan-content">
					<div className="plan-title">
						<h3>{desktop}</h3>
					</div>
					<div className="plan-quote" aria-live="polite" aria-atomic="true">
						<p className="text-3xl font-semibold tracking-tight tabular-nums">
							<RollingPrice cents={quote.totalCents} />
						</p>
						<p className="split-upgrade-copy text-xs text-muted">
							{t("paymentCaption", "One-time payment")}
						</p>
					</div>
					<DeviceSelector
						additionalCents={quote.totalCents - licenseCents}
						quote={quote}
						disabled={disabled}
						onChange={setQuantity}
					/>
					<PlanFeatures>
						<Feature icon={Desktop}>
							{t("desktopCommercial", "Commercial desktop use")}
						</Feature>
						{showAutomaticRedaction && (
							<Feature icon={EyeSlash}>{automaticRedaction}</Feature>
						)}
						<Feature icon={ArrowsClockwise}>
							{t("desktopUpdates", "12 months of feature updates")}
						</Feature>
						<Feature icon={InfinityIcon}>
							{t("keepReleases", "Keep covered versions forever")}
						</Feature>
					</PlanFeatures>
					<Button
						variant="primary"
						className="split-upgrade-cta mt-auto h-auto min-h-10 w-full rounded-full whitespace-normal py-2 text-center"
						isDisabled={
							disabled ||
							(!onPurchase && !onPreviewDesktop && !onRetryDesktop) ||
							verification === "checking"
						}
						onPress={async () => {
							if (onPreviewDesktop) return onPreviewDesktop(quote);
							if (onPurchase) return onPurchase(quantity);
							if (!onRetryDesktop) return;
							setVerification("checking");
							try {
								await onRetryDesktop();
							} finally {
								setVerification("retried");
							}
						}}
					>
						{previewOnly && !onPreviewDesktop
							? t("licenseUnavailable", "Not yet available")
							: onRetryDesktop && !onPreviewDesktop && !onPurchase
								? t("retryPricing", "Retry loading pricing")
								: (copy?.desktopButton ?? t("chooseDesktop", "Buy now"))}
					</Button>
					{onRetryDesktop && verification && (
						<p className="text-center text-xs text-muted" role="status">
							{verification === "checking"
								? t("loadingPricing", "Loading pricing…")
								: t(
										"desktopRetry",
										"Couldn’t verify the Desktop price. Try again.",
									)}
						</p>
					)}
				</div>
			</section>
			<section className="plan-option plan-cloud" aria-label={cloud}>
				<div className="plan-band">
					{copy?.subtitle ?? t("upgradeAudience", "For professionals and small teams")}
				</div>
				<div className="plan-content">
					<div className="plan-title">
						<h3>{cloud}</h3>
						{prices.length > 1 && (
							<ToggleGroup
								type="single"
								disallowEmptySelection
								size="sm"
								aria-label={t("billingPeriod", "Billing period")}
								value={value}
								disabled={disabled}
								onValueChange={(next) => {
									if (next === "yearly" || next === "monthly") onChange(next);
								}}
							>
								<ToggleGroupItem value="yearly">
									{t("billingYearly", "Yearly")}
									{savings !== null && (
										<span className="text-danger">
											{new Intl.NumberFormat(locale, {
												style: "percent",
											}).format(-savings / 100)}
										</span>
									)}
								</ToggleGroupItem>
								<ToggleGroupItem value="monthly">
									{t("billingMonthly", "Monthly")}
								</ToggleGroupItem>
							</ToggleGroup>
						)}
					</div>
					<div className="plan-quote" aria-live="polite" aria-atomic="true">
						<PlanPrice price={price} comparison />
						{value === "monthly" && !price.regularUnitAmount && (
							<p className="split-upgrade-copy text-xs text-muted">
								{t("monthlyBillingNote", "Billed monthly")}
							</p>
						)}
					</div>
					<PlanFeatures>
						<Feature icon={Desktop}>{t("cloudAccess", "Commercial use")}</Feature>
						{showAutomaticRedaction && (
							<Feature icon={EyeSlash}>{automaticRedaction}</Feature>
						)}
						<Feature icon={ArrowsClockwise}>
							{t("cloudUpdates", "Feature updates while subscribed")}
						</Feature>
						<Feature icon={Cloud}>
							{limits.storageLimitBytes === null
								? t("cloudStorage", "Unlimited cloud storage")
								: t("cloudStorageLimit", "{{size}} of cloud storage", {
										size: formatCloudBytes(limits.storageLimitBytes, locale),
									})}
						</Feature>
						<Feature icon={Link}>{t("cloudLinks", "Unlimited share links")}</Feature>
						<Feature icon={PlayCircle}>
							{t("cloudPlayback", "Infinite high-quality cloud playback")}
						</Feature>
					</PlanFeatures>
					<div className="mt-auto">{children}</div>
				</div>
			</section>
		</div>
	);
}
