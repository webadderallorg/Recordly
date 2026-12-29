import {
	type CloudBillingInterval,
	type CloudBillingPrice,
	type CloudBillingStatus,
	desktopPrices,
	verifiedDesktopPrice,
} from "../../types/cloudBilling.ts";

// Desktop volume pricing is checked again by the billing service.
export const MAX_PREVIEW_LICENSES = 10;

export function desktopQuote(licenseCents: number, quantity: number) {
	if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PREVIEW_LICENSES)
		throw new RangeError("Invalid Desktop license quantity");
	// Two licenses get 30% off. Each additional license closes a quarter of the gap to 60%.
	const scheduled = quantity === 1 ? 0 : Math.round(60 - 30 * 0.75 ** (quantity - 2));
	const discounted = Math.round((licenseCents * (100 - scheduled)) / 100);
	// Preserve the original $69 schedule. A floor must never raise a low offer.
	const floor =
		licenseCents === desktopPrices["usd69-v1"]
			? 0
			: Math.min(licenseCents, desktopPrices["usd59-v2"]);
	const unitCents = Math.max(floor, discounted);
	const discountPercent =
		unitCents === discounted
			? scheduled
			: Math.floor(((licenseCents - unitCents) * 100) / licenseCents);
	return { quantity, discountPercent, unitCents, totalCents: unitCents * quantity };
}
export type DesktopQuote = ReturnType<typeof desktopQuote>;

const INTERVALS: CloudBillingInterval[] = ["monthly", "yearly"];

/** Display and checkout use the same server-verified catalog entry. */
export function getPlusPrice(
	catalog: { prices?: CloudBillingPrice[] } | null,
	interval: CloudBillingInterval = "monthly",
): CloudBillingPrice | null {
	return (
		catalog?.prices?.find(
			(price) =>
				price.interval === interval &&
				price.currency === "usd" &&
				Number.isSafeInteger(price.unitAmount) &&
				price.unitAmount > 0,
		) ?? null
	);
}

export function getDiscountPercent(price: CloudBillingPrice | null): number | null {
	if (
		!price?.regularUnitAmount ||
		!Number.isSafeInteger(price.regularUnitAmount) ||
		price.regularUnitAmount <= price.unitAmount
	)
		return null;
	// Round down so the advertised saving never exceeds the actual saving.
	const percent = Math.floor((1 - price.unitAmount / price.regularUnitAmount) * 100 + 1e-9);
	return percent > 0 ? percent : null;
}

/**
 * How many months the discounted amount lasts. Stripe applies the early bird
 * coupon to the first invoice only, so a catalog that omits the length is read
 * as one month: the UI never promises a discount longer than the server states.
 */
export function getDiscountMonths(price: CloudBillingPrice | null): number | null {
	if (getDiscountPercent(price) === null) return null;
	return price?.discountMonths ?? 1;
}

/** Do not offer checkout when public pricing and the account's verified price disagree. */
export function hasVerifiedCheckoutPrice(
	catalog: { prices?: CloudBillingPrice[] } | null,
	billing: { prices?: CloudBillingPrice[] } | undefined,
	interval: CloudBillingInterval = "monthly",
): boolean {
	const displayed = getPlusPrice(catalog, interval);
	const verified = getPlusPrice(billing ?? null, interval);
	// An omitted promotion length means one billing period.
	return Boolean(
		displayed &&
			verified &&
			displayed.unitAmount === verified.unitAmount &&
			displayed.regularUnitAmount === verified.regularUnitAmount &&
			(displayed.discountMonths ?? 1) === (verified.discountMonths ?? 1),
	);
}

/**
 * Plan lengths the upgrade modal may offer. Before the account's status is
 * known this is whatever the public catalog lists; once it is, only lengths the
 * server will check out at the displayed price remain.
 */
export function getOfferedIntervals(
	catalog: { prices?: CloudBillingPrice[] } | null,
	billing: Pick<CloudBillingStatus, "checkoutIntervals" | "prices"> | undefined,
): CloudBillingInterval[] {
	return INTERVALS.filter(
		(interval) =>
			getPlusPrice(catalog, interval) &&
			(!billing ||
				(billing.checkoutIntervals.includes(interval) &&
					hasVerifiedCheckoutPrice(catalog, billing, interval))),
	);
}

/**
 * Yearly saving against twelve months of monthly billing, compared at the
 * renewal prices so an introductory discount never inflates the claim.
 */
export function getYearlySavingsPercent(
	catalog: { prices?: CloudBillingPrice[] } | null,
): number | null {
	const monthly = getPlusPrice(catalog, "monthly");
	const yearly = getPlusPrice(catalog, "yearly");
	if (!monthly || !yearly) return null;
	const monthlyYear = (monthly.regularUnitAmount ?? monthly.unitAmount) * 12;
	const yearlyRenewal = yearly.regularUnitAmount ?? yearly.unitAmount;
	const percent = Math.floor((1 - yearlyRenewal / monthlyYear) * 100 + 1e-9);
	return percent > 0 ? percent : null;
}
export function canBuyDesktop(
	billing: CloudBillingStatus | undefined,
	license: import("@/types/desktopLicense").LicenseResult | undefined,
	preview?: number,
) {
	return (
		verifiedDesktopPrice(billing) === (preview ?? 6900) &&
		Boolean(
			license &&
				!license.error &&
				(license.checkoutReady ||
					license.state === "active" ||
					license.state === "uncovered"),
		)
	);
}
