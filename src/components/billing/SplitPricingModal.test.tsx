import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	billing: {} as Record<string, unknown>,
	refresh: vi.fn(),
	startBilling: vi.fn(),
	setPricingOpen: vi.fn(),
}));
vi.mock("./BillingProvider", () => ({ useBilling: () => state.billing }));
vi.mock("@/contexts/I18nContext", async () => {
	const { translateForLocale } = await import("@/i18n/messages");
	type Vars = Record<string, string | number>;
	return {
		useI18n: () => ({
			locale: "en",
			t: (key: string, fallback?: string, vars?: Vars) =>
				translateForLocale("en", key, fallback, vars),
		}),
		useScopedT: (scope: string) => (key: string, fallback?: string, vars?: Vars) =>
			translateForLocale("en", `${scope}.${key}`, fallback, vars),
	};
});

import { CloudPlanPicker } from "./CloudPlanPicker";
import { SplitPricingModal } from "./SplitPricingModal";
import { UpgradeDialog } from "./UpgradeDialog";

const price = { interval: "monthly", currency: "usd", unitAmount: 900 };
type PrimaryAction = { children: string; isDisabled: boolean; onPress: () => void };
function primary(node: ReactNode): PrimaryAction | undefined {
	if (Array.isArray(node)) return node.map(primary).find(Boolean);
	if (!isValidElement<{ children?: ReactNode; className?: string; onPress?: () => void }>(node))
		return undefined;
	if (node.props.className?.split(" ").includes("split-upgrade-cta"))
		return node.props as PrimaryAction;
	return primary(node.props.children);
}
beforeEach(() => {
	vi.clearAllMocks();
	state.billing = {
		officialRelease: true,
		status: {
			billing: {
				plan: "free",
				checkoutAvailable: false,
				checkoutIntervals: [],
				portalAvailable: false,
				prices: [],
			},
		},
		catalog: null,
		catalogLoading: false,
		pricingOpen: true,
		setPricingOpen: state.setPricingOpen,
		user: { id: "fixture-user" },
		loading: false,
		busy: undefined,
		needsSignIn: false,
		refresh: state.refresh,
		startBilling: state.startBilling,
		pendingCheckoutInterval: null,
		billingInterval: "monthly",
		setBillingInterval: vi.fn(),
		pricingReason: "general",
	};
});
function billing(fields: Record<string, unknown>) {
	state.billing.status = {
		billing: {
			plan: "free",
			checkoutAvailable: false,
			checkoutIntervals: [],
			portalAvailable: false,
			prices: [],
			...fields,
		},
	};
}
function button(onSignIn = vi.fn()) {
	const result = primary(SplitPricingModal({ onSignIn }));
	expect(result).toBeDefined();
	return result!;
}
it("labels unavailable pricing as a retry and refreshes instead of starting billing", () => {
	const action = button();
	expect(action.children).toBe("Retry loading pricing");
	action.onPress();
	expect(state.refresh).toHaveBeenCalledOnce();
	expect(state.startBilling).not.toHaveBeenCalled();
});
it("refreshes an active plan when subscription management is unavailable", () => {
	billing({ plan: "pro", currentPeriodEnd: 123 });
	const action = button();
	expect(action.children).toBe("Refresh plan");
	action.onPress();
	expect(state.refresh).toHaveBeenCalledOnce();
	expect(state.startBilling).not.toHaveBeenCalled();
});
it("keeps the pending-payment refresh label", () => {
	state.billing.pendingCheckoutInterval = "monthly";
	const action = button();
	expect(action.children).toBe("Check payment status");
	action.onPress();
	expect(state.refresh).toHaveBeenCalledOnce();
});
it("labels verified checkout as Continue to checkout", () => {
	billing({ checkoutAvailable: true, checkoutIntervals: ["monthly"], prices: [price] });
	state.billing.catalog = { prices: [price] };
	const action = button();
	expect(action.children).toBe("Continue to checkout");
	action.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "monthly");
	expect(state.refresh).not.toHaveBeenCalled();
});
it.each(["loading", "catalogLoading"])("keeps verified checkout usable during %s", (pending) => {
	billing({ checkoutAvailable: true, checkoutIntervals: ["monthly"], prices: [price] });
	state.billing.catalog = { prices: [price] };
	state.billing[pending] = true;
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	const action = primary(tree);
	expect(action).toMatchObject({ children: "Continue to checkout", isDisabled: false });
	expect(notices(tree)).toEqual([]);
	action?.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "monthly");
});
it("keeps available subscription management on the portal action", () => {
	billing({ plan: "pro", portalAvailable: true });
	const action = button();
	expect(action.children).toBe("Manage subscription");
	action.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("portal", "monthly");
});
it("keeps sign-in ahead of retry for signed-out users", () => {
	state.billing.user = null;
	const signIn = vi.fn(),
		action = button(signIn);
	expect(action.children).toBe("Sign in to upgrade");
	action.onPress();
	expect(signIn).toHaveBeenCalledOnce();
	expect(state.refresh).not.toHaveBeenCalled();
});
function notices(node: ReactNode): string[] {
	if (Array.isArray(node)) return node.flatMap(notices);
	if (!isValidElement<{ children?: ReactNode; className?: string }>(node)) return [];
	const { className, children } = node.props;
	if (className === "pricing-feedback" || className === "pricing-error")
		return [String(Array.isArray(children) ? children[0] : children)];
	return notices(children);
}
it("shows one payment notice, not a stale checkout prompt, after an unfinished checkout", () => {
	billing({ subscriptionStatus: "incomplete", portalAvailable: true });
	state.billing.pendingCheckoutInterval = "monthly";
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(notices(tree)).toEqual([
		"Your payment didn’t go through. Update your payment method to start Cloud.",
	]);
	expect(primary(tree)?.children).toBe("Manage subscription");
});
it("shows the billing error instead of a status notice", () => {
	billing({ subscriptionStatus: "incomplete", portalAvailable: true });
	state.billing.error = "Could not reach cloud billing.";
	expect(notices(SplitPricingModal({ onSignIn: vi.fn() }))).toHaveLength(1);
	expect(notices(SplitPricingModal({ onSignIn: vi.fn() }))[0]).toContain("couldn’t connect");
});
type Picker = { value: string; savings: number | null; onChange: (interval: string) => void };
function picker(node: ReactNode): Picker | undefined {
	if (Array.isArray(node)) return node.map(picker).find(Boolean);
	if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
	if (typeof node.type === "function" && node.type.name === "IntervalPicker")
		return node.props as unknown as Picker;
	return picker(node.props.children);
}
const yearly = { interval: "yearly", currency: "usd", unitAmount: 8640 };
it("offers yearly billing once the server verifies it and checks out the picked plan", () => {
	billing({
		checkoutAvailable: true,
		checkoutIntervals: ["monthly", "yearly"],
		prices: [price, yearly],
	});
	state.billing.catalog = { prices: [price, yearly] };
	state.billing.billingInterval = "yearly";
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	const choice = picker(tree);
	expect(choice?.value).toBe("yearly");
	expect(choice?.savings).toBe(20);
	choice?.onChange("monthly");
	expect(state.billing.setBillingInterval).toHaveBeenCalledWith("monthly");
	primary(tree)?.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "yearly");
});
it("stays on monthly without a picker when the server cannot check out yearly", () => {
	billing({ checkoutAvailable: true, checkoutIntervals: ["monthly"], prices: [price, yearly] });
	state.billing.catalog = { prices: [price, yearly] };
	state.billing.billingInterval = "yearly";
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(picker(tree)).toBeUndefined();
	primary(tree)?.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "monthly");
});

function texts(node: ReactNode): string[] {
	if (typeof node === "string") return [node];
	if (Array.isArray(node)) return node.flatMap(texts);
	if (!isValidElement<{ children?: ReactNode }>(node)) return [];
	const type = node.type;
	if (typeof type === "function" && type.name === "PlanPrice")
		return texts((type as (props: unknown) => ReactNode)(node.props));
	if (typeof type === "function" && type.name === "IntervalPicker") return [];
	return texts(node.props.children);
}
function checkoutReady(prices: unknown[]) {
	billing({ checkoutAvailable: true, checkoutIntervals: ["monthly", "yearly"], prices });
	state.billing.catalog = { prices };
}
it.each([
	["share", "Get Cloud to share", "Unlimited links with 1080p playback"],
	["commercial", "Get Cloud for commercial use", "Use Recordly for commercial projects"],
	["general", "Upgrade to Cloud", "Use Recordly for commercial projects"],
])("uses the heading and lead benefit for a %s upgrade", (reason, heading, firstBenefit) => {
	checkoutReady([price]);
	state.billing.pricingReason = reason;
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain(heading);
	expect(all).toContain("For professionals and small teams");
	const benefits = [
		"Use Recordly for commercial projects",
		"Unlimited links with 1080p playback",
		"Store everything on the cloud",
	];
	expect(all.filter((text) => benefits.includes(text))[0]).toBe(firstBenefit);
});
it.each([
	["commercial", "Get a commercial license"],
	["share", "Share videos with a link"],
	["general", "Upgrade Recordly"],
])("matches the comparison title to the %s entry point", (reason, title) => {
	checkoutReady([price]);
	state.billing.catalog = { prices: [price], limits: { plusMaxRecordingBytes: 1e10 } };
	state.billing.pricingReason = reason;
	const modal = SplitPricingModal({ onSignIn: vi.fn() });
	expect(texts(UpgradeDialog(modal.props))).toContain(title);
});

it("keeps the official billing portal action without adding a licence footer", () => {
	billing({ portalAvailable: true });
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(primary(tree)?.children).toBe("Manage subscription");
	expect(texts(tree)).not.toContain(
		"Commercial use of the official Recordly 2.0 binary requires Cloud. Self-built versions remain AGPLv3.",
	);
});
it("offers cloud benefits to self-built users without implying commercial use needs Cloud", () => {
	checkoutReady([price]);
	state.billing.officialRelease = false;
	state.billing.pricingReason = "commercial";
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain("Upgrade to Cloud");
	expect(all).toContain("Unlimited links with 1080p playback");
	expect(all).not.toContain("Get Cloud for commercial use");
	expect(all).not.toContain("Use Recordly for commercial projects");
});
it("shows the monthly equivalent above the full annual charge", () => {
	checkoutReady([
		{ ...price, unitAmount: 1800 },
		{ interval: "yearly", currency: "usd", unitAmount: 10800 },
	]);
	state.billing.billingInterval = "yearly";
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain("$9");
	expect(all).toContain("/month");
	expect(all).not.toContain("$18");
	expect(all).toContain("$108 billed yearly");
});
it("keeps the upfront and renewal charges visible for an introductory yearly price", () => {
	checkoutReady([
		price,
		{ ...yearly, unitAmount: 10800, regularUnitAmount: 14400, promotion: "early_bird" },
	]);
	state.billing.billingInterval = "yearly";
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain("$108");
	expect(all).not.toContain("/month");
	expect(all).toContain("first year");
	expect(all).toContain("Then $144/year");
});
it("shows the introductory period and renewal price without an expiry notice", () => {
	checkoutReady([{ ...price, regularUnitAmount: 1500, promotion: "early_bird" }]);
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain("Then $15/month");
	expect(all).not.toContain("Early bird price ends with Recordly 2.0");
	expect(all).toContain("first month");
});
it("shows the active plan heading even when pricing was opened from a feature", () => {
	billing({ plan: "pro", portalAvailable: true });
	state.billing.pricingReason = "share";
	const all = texts(SplitPricingModal({ onSignIn: vi.fn() }));
	expect(all).toContain("Cloud");
	expect(all).not.toContain("Get Cloud to share");
	expect(all).not.toContain("For professionals and small teams");
});

it.each([
	undefined,
	7200,
])("offers only the verified Cloud rate with Desktop preview %s", async (licensePreviewUsdCents) => {
	state.billing.catalog = {
		prices: [price, yearly],
		limits: { plusMaxRecordingBytes: 1e10 },
		licensePreviewUsdCents,
	};
	state.billing.billingInterval = "yearly";
	billing({
		checkoutAvailable: true,
		checkoutIntervals: ["monthly", "yearly"],
		prices: [price, { ...yearly, unitAmount: yearly.unitAmount + 1 }],
	});
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(findPlans(tree)).toMatchObject({
		prices: [price],
		value: "monthly",
		licenseCents: licensePreviewUsdCents ?? 6900,
	});
	primary(tree)?.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "monthly");
	state.billing.officialRelease = false;
	try {
		vi.stubEnv("DEV", false);
		expect(findPlans(SplitPricingModal({ onSignIn: vi.fn() }))).toBeUndefined();
		vi.stubEnv("VITE_DESKTOP_PRICE_PREVIEW", "true");
		expect(findPlans(SplitPricingModal({ onSignIn: vi.fn() }))).toMatchObject({
			previewOnly: true,
			licenseCents: licensePreviewUsdCents ?? 6900,
			onPurchase: undefined,
			prices: [price],
		});
	} finally {
		vi.unstubAllEnvs();
	}
});

it("keeps verified Cloud checkout available in dev while Desktop is preview-only", () => {
	state.billing.officialRelease = false;
	checkoutReady([price, yearly]);
	state.billing.catalog = {
		prices: [price, yearly],
		limits: { plusMaxRecordingBytes: 1e10 },
		licensePreviewUsdCents: 7200,
	};
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(findPlans(tree)).toMatchObject({
		previewOnly: true,
		onPurchase: undefined,
		onRetryDesktop: undefined,
	});
	primary(tree)?.onPress();
	expect(state.startBilling).toHaveBeenCalledWith("checkout", "monthly");
});

it("shows the public fallback prices in dev without authorizing Cloud or Desktop checkout", () => {
	state.billing.officialRelease = false;
	checkoutReady([price, yearly]);
	state.billing.catalog = null;
	state.billing.previewCatalog = {
		prices: [price, yearly],
		limits: { plusMaxRecordingBytes: 1e10 },
		licensePreviewUsdCents: 6900,
	};
	const tree = SplitPricingModal({ onSignIn: vi.fn() });
	expect(findPlans(tree)).toMatchObject({ prices: [price, yearly], onPurchase: undefined });
	const action = primary(tree);
	expect(action?.children).toBe("Retry loading pricing");
	action?.onPress();
	expect(state.refresh).toHaveBeenCalledOnce();
	expect(state.startBilling).not.toHaveBeenCalled();
});

it("keeps Plus pricing identical and only enables the one-time offer for verified treatment accounts", () => {
	state.billing.catalog = {
		prices: [price],
		limits: { plusMaxRecordingBytes: 1e10 },
		desktopPricingTest: "offer-v1",
	};
	state.billing.officialRelease = true;
	state.billing.desktopLicense = { result: { state: "inactive", checkoutReady: true } };
	const compare = (desktopVariant?: string, desktopOffer?: string) => {
		billing({
			desktopVariant,
			desktopOffer,
			checkoutAvailable: true,
			checkoutIntervals: ["monthly"],
			prices: [price],
		});
		const modal = SplitPricingModal({ onSignIn: vi.fn() });
		expect(primary(modal)?.isDisabled).toBe(false);
		return modal.props.comparison;
	};
	expect(compare()).toBe(false);
	expect(compare("plus-only", "usd69-v1")).toBe(false);
	expect(compare("desktop")).toBe(false);
	expect(compare("desktop", "usd69-v1")).toBe(true);
	state.billing.desktopLicense = { result: { state: "inactive", checkoutReady: false } };
	expect(compare("desktop", "usd69-v1")).toBe(false);
});

function findPlans(node: ReactNode): unknown {
	if (Array.isArray(node)) return node.map(findPlans).find(Boolean);
	if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
	return node.type === CloudPlanPicker ? node.props : findPlans(node.props.children);
}

it.each([
	["usd59-v2", 5900],
	["usd79-v2", 7900],
	["usd99-v2", 9900],
])("reopens %s at the same price and hides stale offers on account changes", (variant, cents) => {
	state.billing.catalog = {
		prices: [price],
		limits: { plusMaxRecordingBytes: 1e10 },
		desktopPricingTest: "price-v3",
		licensePreviewUsdCents: 6900,
	};
	state.billing.desktopLicense = { result: { state: "inactive", checkoutReady: true } };
	const plans = (desktopVariant?: string, desktopOffer?: string) => {
		billing({
			desktopVariant,
			desktopOffer,
			checkoutAvailable: true,
			checkoutIntervals: ["monthly"],
			prices: [price],
		});
		return findPlans(SplitPricingModal({ onSignIn: vi.fn() }));
	};
	expect(plans()).toBeUndefined();
	for (let i = 0; i < 2; i++) {
		expect(plans(variant, variant)).toMatchObject({
			licenseCents: cents,
			prices: [price],
			onPurchase: expect.any(Function),
		});
		expect(plans("plus-only", variant)).toBeUndefined();
		expect(plans(variant, "usd69-v1")).toBeUndefined();
	}
});

it("routes a signed-out Desktop purchase through sign-in", () => {
	checkoutReady([price]);
	state.billing.catalog = { prices: [price], limits: { plusMaxRecordingBytes: 1e10 } };
	state.billing.user = null;
	const onSignIn = vi.fn();
	const plans = findPlans(SplitPricingModal({ onSignIn })) as {
		onPurchase: (devices: number) => void;
	};
	plans.onPurchase(2);
	expect(state.setPricingOpen).toHaveBeenCalledWith(false);
	expect(onSignIn).toHaveBeenCalledOnce();
	expect(state.startBilling).not.toHaveBeenCalled();
});

it("refreshes an unverified Desktop offer without starting checkout", async () => {
	checkoutReady([price]);
	state.billing.catalog = { prices: [price], limits: { plusMaxRecordingBytes: 1e10 } };
	const run = vi.fn();
	state.billing.desktopLicense = { run };
	const plans = findPlans(SplitPricingModal({ onSignIn: vi.fn() })) as {
		onRetryDesktop: () => Promise<void>;
	};
	await plans.onRetryDesktop();
	expect(state.refresh).toHaveBeenCalledOnce();
	expect(run).toHaveBeenCalledWith("sync");
	expect(state.startBilling).not.toHaveBeenCalled();
});

it("keeps the 2.0 subscription dialog and uses copy only for eligible accounts", () => {
	state.billing.catalog = {
		prices: [price],
		limits: { plusMaxRecordingBytes: 1e10 },
		desktopPricingTest: "flex",
	};
	state.billing.desktopLicense = { result: { state: "inactive", checkoutReady: true } };
	const modal = (desktopVariant: string, plan = "free") => {
		billing({
			desktopExperiment: "flex:layout:0123456789abcdef:1",
			desktopCopy: { en: { cloudButton: "Try Cloud", subtitle: "Share your work" } },
			desktopVariant,
			plan,
			desktopOffer: desktopVariant,
			checkoutAvailable: true,
			checkoutIntervals: ["monthly"],
			prices: [price],
		});
		return SplitPricingModal({ onSignIn: vi.fn() });
	};
	const control = modal("plus-only");
	expect(control.type).toBe(UpgradeDialog);
	expect(control.props.comparison).toBe(false);
	expect(primary(control)?.children).toBe("Try Cloud");
	expect(findPlans(modal("usd4999-v4"))).toMatchObject({
		licenseCents: 4999,
		copy: { subtitle: "Share your work" },
	});
	state.billing.pendingCheckoutInterval = "monthly";
	expect(primary(modal("plus-only"))?.children).not.toBe("Try Cloud");
	state.billing.pendingCheckoutInterval = null;
	expect(primary(modal("plus-only", "pro"))?.children).not.toBe("Try Cloud");
	state.billing.user = null;
	expect(primary(modal("plus-only"))?.children).not.toBe("Try Cloud");
});

it("allows browsing saved prices immediately without offering checkout or an unassigned test", () => {
	state.billing.initialPrices = {
		prices: [price, yearly],
		limits: { plusMaxRecordingBytes: 1e10 },
		licensePreviewUsdCents: 6900,
	};
	state.billing.catalogLoading = true;
	state.billing.loading = true;
	state.billing.status = null;
	const modal = SplitPricingModal({ onSignIn: vi.fn() });
	expect(findPlans(modal)).toMatchObject({
		prices: [price, yearly],
		disabled: false,
		onPurchase: undefined,
		onRetryDesktop: undefined,
	});
	expect(primary(modal)?.isDisabled).toBe(true);
	state.billing.initialPrices = {
		prices: [price, yearly],
		limits: { plusMaxRecordingBytes: 1e10 },
		desktopPricingTest: "flex",
	};
	expect(findPlans(SplitPricingModal({ onSignIn: vi.fn() }))).toBeUndefined();
});
