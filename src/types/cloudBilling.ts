import type { DesktopDevices, DesktopPurchase, DeviceRequest } from "./desktopDevices";
export type CloudBillingInterval = "monthly" | "yearly";

export interface CloudBillingPrice {
	interval: CloudBillingInterval;
	unitAmount: number;
	currency: string;
	regularUnitAmount?: number;
	promotion?: "early_bird";
	/** Billing periods the discounted amount applies to before regularUnitAmount. */
	discountMonths?: number;
}

export interface CloudBillingLimits {
	freeRecordingLimit: number;
	freeMaxRecordingBytes: number;
	plusMaxRecordingBytes: number;
	plusWeeklyUploadLimit?: number;
	storageLimitBytes: number | null;
}

export const desktopPrices = {
	"usd69-v1": 6900,
	"usd59-v2": 5900,
	"usd79-v2": 7900,
	"usd99-v2": 9900,
} as const;
type FlexibleOffer = `usd${number}-v4`;
type DesktopOffer = keyof typeof desktopPrices | FlexibleOffer;

export function isDesktopExperiment(value: unknown): value is string {
	return (
		typeof value === "string" &&
		/^flex(?:-current)?:[a-z][a-z0-9-]{0,39}:[a-f0-9]{16}(?::(?:[1-9]\d?|100))?$/.test(value)
	);
}

function isFlexibleOffer(value: unknown): value is FlexibleOffer {
	return typeof value === "string" && /^usd[1-9]\d{2,4}-v4$/.test(value);
}

export type DesktopVariant = "plus-only" | "desktop" | Exclude<DesktopOffer, "usd69-v1">;

export function isDesktopVariant(value: unknown): value is DesktopVariant {
	return (
		isFlexibleOffer(value) ||
		value === "plus-only" ||
		value === "desktop" ||
		(typeof value === "string" &&
			value !== "usd69-v1" &&
			Object.keys(desktopPrices).includes(value))
	);
}

export function verifiedDesktopPrice(
	billing?: Pick<CloudBillingStatus, "desktopVariant" | "desktopOffer" | "desktopExperiment">,
) {
	const variant = billing?.desktopVariant;
	const offer = billing?.desktopOffer;
	if (!offer || variant === "plus-only") return undefined;
	if (isFlexibleOffer(offer))
		return variant === offer && isDesktopExperiment(billing?.desktopExperiment)
			? Number(offer.slice(3, -3))
			: undefined;
	if (billing?.desktopExperiment !== undefined) return undefined;
	if (variant === undefined || variant === "desktop")
		return offer === "usd69-v1" ? desktopPrices[offer] : undefined;
	return isDesktopVariant(variant) && variant === offer ? desktopPrices[offer] : undefined;
}

export interface CloudBillingInput {
	endpoint: string;
	token?: string;
	action:
		| "catalog"
		| "status"
		| "checkout"
		| "portal"
		| "desktop"
		| "pricing-view"
		| DeviceRequest["action"];
	order?: string;
	keep?: number;
	remaining?: number;
	variant?: DesktopVariant;
	experiment?: string;
	surface?: "preview" | "checkout";
	account?: string;
	devices?: number;
	total?: number;
	interval?: CloudBillingInterval;
}

const copyLimits = {
	heading: 80,
	subtitle: 120,
	cloudButton: 40,
	desktopButton: 40,
	desktopHeading: 32,
	cloudHeading: 28,
	desktopBadge: 40,
};
export type PricingCopy = Partial<Record<keyof typeof copyLimits, string>>;

function parsePricingCopy(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const entries = Object.entries(value);
	if (entries.length > 32) return undefined;
	const result: Record<string, PricingCopy> = {};
	for (const [locale, fields] of entries) {
		if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(locale) || !fields || typeof fields !== "object")
			continue;
		const copy: PricingCopy = {};
		for (const key of Object.keys(copyLimits) as (keyof PricingCopy)[]) {
			const text = fields[key];
			if (
				typeof text === "string" &&
				text.length <= copyLimits[key] &&
				text.trim() &&
				!/[<>\u202a-\u202e]/.test(text) &&
				!Array.from(text).some((c) => c.charCodeAt(0) < 32)
			)
				copy[key] = text.trim();
		}
		if (Object.keys(copy).length) result[locale] = copy;
	}
	return Object.keys(result).length ? result : undefined;
}

export interface CloudBillingStatus {
	desktopVariant?: DesktopVariant;
	desktopExperiment?: string;
	desktopCopy?: Record<string, PricingCopy>;
	desktopOffer?: DesktopOffer;
	plan: "free" | "pro";
	subscriptionStatus: string | null;
	currentPeriodEnd: number | null;
	cancelAtPeriodEnd: boolean;
	checkoutAvailable: boolean;
	checkoutIntervals: CloudBillingInterval[];
	portalAvailable: boolean;
	prices: CloudBillingPrice[];
}

export interface CloudBillingUsage {
	recordings: number;
	recordingLimit: number | null;
	maxRecordingBytes: number;
	storageBytes: number;
	storageLimitBytes: number | null;
}

interface LicensePreview {
	desktopPricingTest?: "offer-v1" | "price-v2" | "price-v3" | "flex";
	/** Informational only. Never a valid checkout interval or entitlement. */
	licensePreviewUsdCents?: number;
}

export interface CloudBillingResult extends LicensePreview {
	order?: string;
	purchase?: DesktopPurchase | null;
	inventory?: DesktopDevices;
	success: boolean;
	httpStatus?: number;
	billing?: CloudBillingStatus;
	usage?: CloudBillingUsage;
	url?: string;
	error?: string;
	prices?: CloudBillingPrice[];
	limits?: CloudBillingLimits;
}

function parsePrices(value: unknown): CloudBillingPrice[] {
	if (!Array.isArray(value) || value.length > 2)
		throw new Error("Could not verify plan pricing.");
	const seen = new Set<CloudBillingInterval>();
	return value.map((price: unknown) => {
		if (!price || typeof price !== "object" || Array.isArray(price))
			throw new Error("Could not verify plan pricing.");
		const item = price as CloudBillingPrice;
		if (
			(item.interval !== "monthly" && item.interval !== "yearly") ||
			seen.has(item.interval) ||
			!Number.isSafeInteger(item.unitAmount) ||
			item.unitAmount <= 0 ||
			typeof item.currency !== "string" ||
			!/^[a-z]{3}$/.test(item.currency)
		)
			throw new Error("Could not verify plan pricing.");
		seen.add(item.interval);
		const regularUnitAmount = item.regularUnitAmount;
		if (
			regularUnitAmount !== undefined &&
			(!Number.isSafeInteger(regularUnitAmount) || regularUnitAmount <= item.unitAmount)
		)
			throw new Error("Could not verify plan promotion.");
		if (
			item.promotion !== undefined &&
			(item.promotion !== "early_bird" || regularUnitAmount === undefined)
		)
			throw new Error("Could not verify plan promotion.");
		const discountMonths = item.discountMonths;
		if (
			discountMonths !== undefined &&
			(regularUnitAmount === undefined ||
				!Number.isSafeInteger(discountMonths) ||
				discountMonths <= 0)
		)
			throw new Error("Could not verify plan promotion.");
		return {
			interval: item.interval,
			unitAmount: item.unitAmount,
			currency: item.currency,
			...(regularUnitAmount !== undefined ? { regularUnitAmount } : {}),
			...(item.promotion ? { promotion: item.promotion } : {}),
			...(discountMonths !== undefined ? { discountMonths } : {}),
		};
	});
}

export function parseCloudBillingCatalog(result: unknown): LicensePreview & {
	prices: CloudBillingPrice[];
	limits: CloudBillingLimits;
} {
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("Could not verify plan pricing.");
	const value = result as CloudBillingResult;
	if (value.success !== true) throw new Error(value.error || "Could not verify plan pricing.");
	const limits = value.limits;
	if (
		!limits ||
		Array.isArray(limits) ||
		![
			limits.freeRecordingLimit,
			limits.freeMaxRecordingBytes,
			limits.plusMaxRecordingBytes,
		].every((limit) => Number.isSafeInteger(limit) && limit > 0) ||
		(limits.storageLimitBytes !== null &&
			(!Number.isSafeInteger(limits.storageLimitBytes) || limits.storageLimitBytes <= 0)) ||
		(limits.plusWeeklyUploadLimit !== undefined &&
			(!Number.isSafeInteger(limits.plusWeeklyUploadLimit) ||
				limits.plusWeeklyUploadLimit <= 0)) ||
		limits.plusMaxRecordingBytes < limits.freeMaxRecordingBytes
	)
		throw new Error("Could not verify plan limits.");
	const cents = value.licensePreviewUsdCents;
	return {
		...(value.desktopPricingTest === "flex" ||
		value.desktopPricingTest === "offer-v1" ||
		value.desktopPricingTest === "price-v2" ||
		value.desktopPricingTest === "price-v3"
			? { desktopPricingTest: value.desktopPricingTest }
			: {}),
		...(typeof cents === "number" &&
		Number.isSafeInteger(cents) &&
		cents > 0 &&
		cents < 100_000_000
			? { licensePreviewUsdCents: cents }
			: {}),
		prices: parsePrices(value.prices),
		limits: {
			freeRecordingLimit: limits.freeRecordingLimit,
			freeMaxRecordingBytes: limits.freeMaxRecordingBytes,
			plusMaxRecordingBytes: limits.plusMaxRecordingBytes,
			...(limits.plusWeeklyUploadLimit === undefined
				? {}
				: { plusWeeklyUploadLimit: limits.plusWeeklyUploadLimit }),
			storageLimitBytes: limits.storageLimitBytes,
		},
	};
}

/** Defensive renderer validation; entitlement and upload enforcement remain server-owned. */
export function parseCloudBillingStatus(result: unknown): {
	billing: CloudBillingStatus;
	usage: CloudBillingUsage;
} {
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("Could not verify your billing plan.");
	const value = result as CloudBillingResult;
	if (value.success !== true)
		throw new Error(value.error || "Could not verify your billing plan. Try again.");
	const { billing, usage } = value;
	if (
		!billing ||
		Array.isArray(billing) ||
		!usage ||
		Array.isArray(usage) ||
		(billing.plan !== "free" && billing.plan !== "pro") ||
		!(billing.subscriptionStatus === null || typeof billing.subscriptionStatus === "string") ||
		!(
			billing.currentPeriodEnd === null ||
			(Number.isSafeInteger(billing.currentPeriodEnd) && billing.currentPeriodEnd > 0)
		) ||
		typeof billing.cancelAtPeriodEnd !== "boolean" ||
		typeof billing.checkoutAvailable !== "boolean" ||
		typeof billing.portalAvailable !== "boolean" ||
		!Number.isSafeInteger(usage.recordings) ||
		usage.recordings < 0 ||
		!Number.isSafeInteger(usage.maxRecordingBytes) ||
		usage.maxRecordingBytes <= 0 ||
		!Number.isSafeInteger(usage.storageBytes) ||
		usage.storageBytes < 0 ||
		!(usage.storageLimitBytes === null
			? // A non-active Plus subscription is normalized to free below and
				// keeps its subscription status, so this parse stays idempotent.
				typeof billing.subscriptionStatus === "string"
			: Number.isSafeInteger(usage.storageLimitBytes) && usage.storageLimitBytes > 0) ||
		!(
			usage.recordingLimit === null ||
			(Number.isSafeInteger(usage.recordingLimit) && usage.recordingLimit >= 0)
		) ||
		!Array.isArray(billing.checkoutIntervals) ||
		billing.checkoutIntervals.some(
			(interval) => interval !== "monthly" && interval !== "yearly",
		) ||
		new Set(billing.checkoutIntervals).size !== billing.checkoutIntervals.length ||
		billing.checkoutAvailable !== billing.checkoutIntervals.length > 0
	)
		throw new Error("Could not verify your billing plan. Try again.");
	const entitled = billing.plan === "pro" && billing.subscriptionStatus === "active";
	// A Plus subscription that is not active (incomplete after an unfinished
	// checkout, past_due, unpaid…) is a real account state, not a bad response.
	// It never grants Cloud here; it is shown as free so the account can still
	// reach the billing portal to finish or cancel the payment.
	if (
		entitled
			? usage.recordingLimit !== null
			: billing.plan === "free" && usage.recordingLimit === null
	)
		throw new Error("Could not verify your billing plan. Try again.");
	return {
		billing: {
			plan: entitled ? "pro" : "free",
			subscriptionStatus: billing.subscriptionStatus,
			currentPeriodEnd: billing.currentPeriodEnd,
			cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
			...(isDesktopExperiment(billing.desktopExperiment)
				? {
						desktopExperiment: billing.desktopExperiment,
						desktopCopy: parsePricingCopy(billing.desktopCopy),
					}
				: {}),
			...(isDesktopVariant(billing.desktopVariant)
				? { desktopVariant: billing.desktopVariant }
				: {}),
			...(verifiedDesktopPrice(billing) ? { desktopOffer: billing.desktopOffer } : {}),
			checkoutAvailable: billing.checkoutAvailable,
			checkoutIntervals: [...billing.checkoutIntervals],
			portalAvailable: billing.portalAvailable,
			prices: parsePrices(billing.prices),
		},
		usage: {
			recordings: usage.recordings,
			// An unlimited claim without an active plan unlocks nothing locally;
			// the service still enforces the account's real quota.
			recordingLimit: entitled ? null : (usage.recordingLimit ?? 0),
			maxRecordingBytes: usage.maxRecordingBytes,
			storageBytes: usage.storageBytes,
			storageLimitBytes: usage.storageLimitBytes,
		},
	};
}
