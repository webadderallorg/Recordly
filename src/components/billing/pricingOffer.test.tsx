import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CloudBillingPrice, parseCloudBillingCatalog } from "@/types/cloudBilling";
import {
	getDiscountMonths,
	getDiscountPercent,
	getOfferedIntervals,
	getPlusPrice,
	getYearlySavingsPercent,
	hasVerifiedCheckoutPrice,
} from "./pricingOffer";

const state = vi.hoisted(() => ({
	prices: [] as CloudBillingPrice[],
	messages: {} as Record<string, string>,
}));
vi.mock("./BillingProvider", () => ({
	useBilling: () => ({ catalog: { prices: state.prices }, openPricing: vi.fn() }),
	useOptionalBilling: () => ({ catalog: { prices: state.prices } }),
}));
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string, fallback: string, vars?: Record<string, number>) =>
		(state.messages[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_, key) =>
			String(vars?.[key] ?? ""),
		),
}));

import { EarlyBirdTag } from "./EarlyBirdTag";
import { UpgradeButton } from "./UpgradeButton";

const price: CloudBillingPrice = {
	interval: "monthly",
	currency: "usd",
	unitAmount: 1200,
	regularUnitAmount: 2000,
	promotion: "early_bird",
};
const parse = (prices: unknown[], plusWeeklyUploadLimit?: unknown) =>
	parseCloudBillingCatalog({
		success: true,
		prices,
		limits: {
			freeRecordingLimit: 5,
			freeMaxRecordingBytes: 1e9,
			plusMaxRecordingBytes: 1e10,
			plusWeeklyUploadLimit,
			storageLimitBytes: null,
		},
	});

beforeEach(() => {
	state.prices = [];
	state.messages = {};
	vi.stubEnv("DEV", false);
});
afterEach(() => vi.unstubAllEnvs());

describe("catalog-driven pricing and promotions", () => {
	it("does not advertise an Upgrade button in development", () => {
		vi.stubEnv("DEV", true);
		state.prices = [price];
		expect(renderToStaticMarkup(<UpgradeButton />)).toBe("");
	});

	it("renders Upgrade without a filled button surface", () => {
		expect(renderToStaticMarkup(<UpgradeButton />)).toContain("button--ghost");
	});

	it("preserves a custom label in the visible and accessible names, including its discount", () => {
		const markup = renderToStaticMarkup(
			<UpgradeButton label="Get Recordly Cloud" truncateLabel />,
		);
		expect(markup).toContain('aria-label="Get Recordly Cloud"');
		expect(markup).toContain('title="Get Recordly Cloud"');
		expect(markup).toContain(">Get Recordly Cloud</span>");
		state.prices = [price];
		expect(renderToStaticMarkup(<UpgradeButton label="Get Recordly Cloud" />)).toContain(
			'aria-label="Get Recordly Cloud, 40% off"',
		);
	});

	it("uses a dedicated translated button label with the same truncated title and accessible name", () => {
		state.messages = {
			upgradeButtonLabel: "Passer à l’offre supérieure",
			upgradeShort: "Ancien texte",
			getCloud: "Obtenir Recordly Cloud",
		};
		const markup = renderToStaticMarkup(<UpgradeButton truncateLabel />);
		expect(markup).toContain('aria-label="Passer à l’offre supérieure"');
		expect(markup).toContain('title="Passer à l’offre supérieure"');
		expect(markup).toContain(">Passer à l’offre supérieure</span>");
		expect(markup).not.toContain("Ancien texte");
		expect(markup).not.toContain("Obtenir Recordly Cloud");
	});

	it("preserves verified promotional fields across IPC and renderer parsing", () => {
		const catalog = parse([price]);
		expect(getPlusPrice(catalog)).toEqual(price);
		expect(getPlusPrice(parse(catalog.prices))).toEqual(price);
	});
	it("uses changed catalog amounts and calculates conservative discounts", () => {
		expect(getPlusPrice({ prices: [price] })?.unitAmount).toBe(1200);
		expect(getDiscountPercent(price)).toBe(40);
		expect(getDiscountPercent({ ...price, unitAmount: 1400 })).toBe(30);
		expect(getDiscountPercent({ ...price, unitAmount: 1333 })).toBe(33);
		expect(getPlusPrice(null)).toBeNull();
	});
	it.each([
		0,
		1200,
		1100,
		1500.5,
		"2000",
		null,
	])("rejects invalid regular amount %s", (regularUnitAmount) => {
		expect(() => parse([{ ...price, regularUnitAmount }])).toThrow(/promotion/);
	});
	it("rejects an early bird claim without a valid reference price", () => {
		expect(() => parse([{ ...price, regularUnitAmount: undefined }])).toThrow(/promotion/);
	});
	it("treats a discount as first-month-only unless the catalog states a longer length", () => {
		expect(getDiscountMonths(price)).toBe(1);
		expect(getDiscountMonths(parse([{ ...price, discountMonths: 3 }]).prices[0])).toBe(3);
		expect(getDiscountMonths({ interval: "monthly", currency: "usd", unitAmount: 900 })).toBe(
			null,
		);
	});
	it.each([0, -1, 1.5, "3", null])("rejects invalid discount length %s", (discountMonths) => {
		expect(() => parse([{ ...price, discountMonths }])).toThrow(/promotion/);
	});
	it("rejects a discount length without a reference price", () => {
		expect(() =>
			parse([{ interval: "monthly", currency: "usd", unitAmount: 900, discountMonths: 1 }]),
		).toThrow(/promotion/);
	});
	it("does not invent prices or offers when catalog data is missing", () => {
		expect(renderToStaticMarkup(<EarlyBirdTag />)).toBe("");
		const markup = renderToStaticMarkup(<UpgradeButton />);
		expect(markup).toContain("Upgrade");
		expect(markup).not.toContain("Upgrade to Cloud");
		expect(markup).not.toContain("% off");
	});
	it("updates both badges with the calculated discount", () => {
		state.prices = [{ ...price, unitAmount: 1400 }];
		expect(renderToStaticMarkup(<EarlyBirdTag />)).toContain("EARLY BIRD 30% OFF");
		expect(renderToStaticMarkup(<UpgradeButton />)).toContain("30% off");
	});
	it("distinguishes a generic discount from an early bird offer", () => {
		state.prices = [{ ...price, promotion: undefined }];
		expect(renderToStaticMarkup(<EarlyBirdTag />)).toBe("");
		expect(renderToStaticMarkup(<UpgradeButton />)).toContain("40% off");
		state.prices = [{ interval: "monthly", currency: "usd", unitAmount: 2000 }];
		expect(renderToStaticMarkup(<EarlyBirdTag />)).toBe("");
		expect(renderToStaticMarkup(<UpgradeButton />)).not.toContain("% off");
	});
});

describe("checkout price verification", () => {
	it("requires matching public and account pricing", () => {
		expect(hasVerifiedCheckoutPrice({ prices: [price] }, { prices: [price] })).toBe(true);
		expect(
			hasVerifiedCheckoutPrice(
				{ prices: [price] },
				{ prices: [{ ...price, unitAmount: 1500 }] },
			),
		).toBe(false);
		expect(hasVerifiedCheckoutPrice(null, { prices: [price] })).toBe(false);
		expect(hasVerifiedCheckoutPrice({ prices: [price] }, undefined)).toBe(false);
		expect(hasVerifiedCheckoutPrice({ prices: [price] }, { prices: [] })).toBe(false);
	});

	const yearlyPromo: CloudBillingPrice = {
		interval: "yearly",
		currency: "usd",
		unitAmount: 6000,
		regularUnitAmount: 10000,
	};

	it.each([
		{ regularUnitAmount: 12000 },
		{ discountMonths: 2 },
	])("blocks annual checkout with different promotion terms %o", (terms) => {
		const catalog = { prices: [yearlyPromo] };
		const billing = {
			checkoutIntervals: ["yearly" as const],
			prices: [{ ...yearlyPromo, ...terms }],
		};
		expect(hasVerifiedCheckoutPrice(catalog, billing, "yearly")).toBe(false);
		expect(getOfferedIntervals(catalog, billing)).toEqual([]);
	});

	it("accepts an omitted introductory length and an explicit single billing period", () => {
		const catalog = { prices: [yearlyPromo] };
		const billing = { prices: [{ ...yearlyPromo, discountMonths: 1 }] };
		expect(hasVerifiedCheckoutPrice(catalog, billing, "yearly")).toBe(true);
	});
});

describe("weekly upload allowance", () => {
	it("preserves the server limit and supports older catalogs", () => {
		expect(parse([], 200).limits.plusWeeklyUploadLimit).toBe(200);
		expect(parse([]).limits).not.toHaveProperty("plusWeeklyUploadLimit");
	});
	it.each([
		0,
		-1,
		1.5,
		"200",
		null,
		Number.MAX_SAFE_INTEGER + 1,
	])("rejects invalid allowance %s", (value) => {
		expect(() => parse([], value)).toThrow(/plan limits/);
	});
});

describe("yearly billing", () => {
	const monthly: CloudBillingPrice = { interval: "monthly", currency: "usd", unitAmount: 1000 };
	const yearly: CloudBillingPrice = { interval: "yearly", currency: "usd", unitAmount: 9600 };
	it("lists catalog intervals before status and only server-verified ones after", () => {
		const catalog = { prices: [monthly, yearly] };
		expect(getOfferedIntervals(catalog, undefined)).toEqual(["monthly", "yearly"]);
		expect(getOfferedIntervals({ prices: [monthly] }, undefined)).toEqual(["monthly"]);
		expect(
			getOfferedIntervals(catalog, {
				checkoutIntervals: ["monthly"],
				prices: [monthly, yearly],
			}),
		).toEqual(["monthly"]);
		expect(
			getOfferedIntervals(catalog, {
				checkoutIntervals: ["monthly", "yearly"],
				prices: [monthly, { ...yearly, unitAmount: 9900 }],
			}),
		).toEqual(["monthly"]);
	});
	it("states the yearly saving at renewal prices, rounded down", () => {
		expect(getYearlySavingsPercent({ prices: [monthly, yearly] })).toBe(20);
		expect(
			getYearlySavingsPercent({
				prices: [{ ...monthly, unitAmount: 600, regularUnitAmount: 1000 }, yearly],
			}),
		).toBe(20);
		expect(
			getYearlySavingsPercent({ prices: [monthly, { ...yearly, unitAmount: 12000 }] }),
		).toBe(null);
		expect(getYearlySavingsPercent({ prices: [monthly] })).toBe(null);
	});
});
