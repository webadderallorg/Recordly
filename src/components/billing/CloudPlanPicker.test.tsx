import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { parseCloudBillingCatalog } from "@/types/cloudBilling";
import { CloudPlanPicker } from "./CloudPlanPicker";
import { desktopQuote } from "./pricingOffer";

vi.mock("@/contexts/I18nContext", async () => {
	const { translateForLocale } = await import("@/i18n/messages");
	return {
		useI18n: () => ({ locale: "en" }),
		useScopedT: () => (key: string, fallback: string, vars?: Record<string, string | number>) =>
			translateForLocale("en", `billing.${key}`, fallback, vars),
	};
});

it("applies the volume discount to each license without lowering the order total", () => {
	expect(desktopQuote(6900, 1).totalCents).toBe(6900);
	expect(desktopQuote(6900, 2).discountPercent).toBe(30);
	expect(desktopQuote(6900, 5)).toEqual({
		quantity: 5,
		unitCents: 3657,
		discountPercent: 47,
		totalCents: 18285,
	});
	expect(desktopQuote(6900, 10).totalCents).toBe(29670);
	let previousGain = Infinity;
	for (let count = 2; count <= 10; count++) {
		const previous = desktopQuote(6900, count - 1);
		const next = desktopQuote(6900, count);
		const gain = next.discountPercent - previous.discountPercent;
		expect(gain).toBeLessThanOrEqual(previousGain);
		previousGain = gain;
		expect(next.unitCents).toBeLessThan(previous.unitCents);
		expect(next.totalCents).toBeGreaterThan(previous.totalCents);
	}
	for (const invalid of [0, 1.5, 11])
		expect(() => desktopQuote(6900, invalid)).toThrow(RangeError);
});

const response = {
	success: true,
	licensePreviewUsdCents: 6900,
	prices: [
		{ interval: "monthly", unitAmount: 1500, currency: "usd" },
		{ interval: "yearly", unitAmount: 10800, currency: "usd" },
	],
	limits: {
		freeRecordingLimit: 5,
		freeMaxRecordingBytes: 100,
		plusMaxRecordingBytes: 25_000_000_000,
		storageLimitBytes: null,
	},
};
it.each([
	"monthly",
	"yearly",
] as const)("keeps the desktop price fixed for %s Cloud billing", (interval) => {
	const catalog = parseCloudBillingCatalog({
		...parseCloudBillingEnvelope(),
		desktopPricingTest: "price-v3",
	});
	expect(catalog.desktopPricingTest).toBe("price-v3");
	const html = renderToStaticMarkup(
		<CloudPlanPicker
			limits={catalog.limits}
			licenseCents={catalog.licensePreviewUsdCents!}
			prices={catalog.prices}
			value={interval}
			onChange={vi.fn()}
			disabled={false}
		>
			<button type="button">Start subscription</button>
		</CloudPlanPicker>,
	);
	expect(html).toContain("For professionals and small teams");
	expect(html).toContain("12 months of feature updates");
	expect(html).toContain("Commercial use");
	expect(html).not.toContain("AI agent integration (MCP)");
	expect(html).toContain("Feature updates while subscribed");
	expect(html).toContain("Keep covered versions forever");
	expect(html).toContain("Unlimited share links");
	expect(html).toContain("Infinite high-quality cloud playback");
	expect(html).toContain("Unlimited cloud storage");
	expect(html).not.toMatch(
		/Local editing|Unlimited 4K|On-device transcription|Comments on the timeline/,
	);
	expect(html).toContain("Yearly");
	expect(html).toContain("Monthly");
	expect(html.indexOf("Desktop license")).toBeLessThan(html.indexOf("Cloud"));
	expect(html).toContain(interval === "yearly" ? "$108" : "$15");
	expect(html).not.toContain(interval === "yearly" ? "$15" : "$108");
	for (const label of [
		"Desktop license",
		"$69",
		"Buy now",
		interval === "yearly" ? "$9" : "$15",
		"40%",
	])
		expect(html).toContain(label);
});
it("labels a pricing retry separately from a purchase", () => {
	const catalog = parseCloudBillingCatalog(response);
	const html = renderToStaticMarkup(
		<CloudPlanPicker
			limits={catalog.limits}
			licenseCents={6900}
			prices={catalog.prices}
			value="monthly"
			onChange={vi.fn()}
			disabled={false}
			onRetryDesktop={vi.fn()}
		>
			<button type="button">Start subscription</button>
		</CloudPlanPicker>,
	);
	expect(html).toContain("Retry loading pricing");
	expect(html).not.toContain("Buy now");
});
it("shows a finite storage allowance when the catalog specifies one", () => {
	const catalog = parseCloudBillingCatalog(response);
	const html = renderToStaticMarkup(
		<CloudPlanPicker
			limits={{ ...catalog.limits, storageLimitBytes: 100_000_000_000 }}
			licenseCents={6900}
			prices={catalog.prices}
			value="monthly"
			onChange={vi.fn()}
			disabled={false}
		>
			<button type="button">Start subscription</button>
		</CloudPlanPicker>,
	);
	expect(html).toContain("100 GB of cloud storage");
	expect(html).not.toContain("Unlimited cloud storage");
});
function parseCloudBillingEnvelope() {
	return { success: true, ...parseCloudBillingCatalog(response) };
}
it.each([
	undefined,
	-1,
	0,
	1.25,
	"6900",
	Number.MAX_SAFE_INTEGER,
])("ignores invalid preview %s without breaking existing prices", (licensePreviewUsdCents) => {
	const catalog = parseCloudBillingCatalog({ ...response, licensePreviewUsdCents });
	expect(catalog.licensePreviewUsdCents).toBeUndefined();
	expect(catalog.prices).toEqual(response.prices);
});

it.each([5900, 7900, 9900])("respects the $59 volume floor at %i cents", (cents) => {
	expect(desktopQuote(cents, 1).totalCents).toBe(cents);
	for (let count = 2; count <= 10; count++) {
		const quote = desktopQuote(cents, count);
		expect(quote.unitCents).toBeGreaterThanOrEqual(5900);
		expect(quote.totalCents).toBeGreaterThan(desktopQuote(cents, count - 1).totalCents);
		expect(quote.discountPercent).toBeLessThanOrEqual(
			((cents - quote.unitCents) * 100) / cents,
		);
	}
});

it("never increases the per-device price to reach a discount floor", () => {
	expect(desktopQuote(4999, 3).totalCents).toBe(14997);
	expect(desktopQuote(8800, 2).totalCents).toBe(12320);
});
