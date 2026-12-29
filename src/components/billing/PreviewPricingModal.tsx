import { useState } from "react";
import { type CloudBillingInterval, parseCloudBillingCatalog } from "@/types/cloudBilling";
import { BillingContext, type UpgradeReason } from "./BillingProvider";
import type { DesktopQuote } from "./pricingOffer";
import { SplitPricingModal } from "./SplitPricingModal";

const catalog = parseCloudBillingCatalog({
	success: true,
	licensePreviewUsdCents: 6900,
	prices: [
		{ interval: "monthly", unitAmount: 1500, currency: "usd" },
		{ interval: "yearly", unitAmount: 10800, currency: "usd" },
	],
	limits: {
		freeRecordingLimit: 5,
		freeMaxRecordingBytes: 1e9,
		plusMaxRecordingBytes: 1e10,
		storageLimitBytes: null,
	},
});

/** Local UI fixture. Never use account data or checkout handlers for sample offers. */
export function PreviewPricingModal({
	pricingOpen,
	setPricingOpen,
	reason = "general",
	isMac,
	onChoice,
}: {
	pricingOpen: boolean;
	setPricingOpen: (open: boolean) => void;
	reason?: UpgradeReason;
	isMac: boolean;
	onChoice?: (plan: DesktopQuote | CloudBillingInterval) => void;
}) {
	const [billingInterval, setBillingInterval] = useState<CloudBillingInterval>("yearly");
	const openPricing = () => setPricingOpen(true);
	const close = () => setPricingOpen(false);
	return (
		<BillingContext.Provider
			value={{
				officialRelease: true,
				isMac,
				pricingOpen,
				setPricingOpen,
				openPricing,
				pricingReason: reason,
				recordPricingView: () => undefined,
				billingInterval,
				setBillingInterval,
				catalog,
				previewCatalog: null,
				catalogLoading: false,
				user: null,
				status: null,
				fallbackUsage: null,
				usagePreview: null,
				loading: false,
				error: null,
				needsSignIn: true,
				busy: null,
				awaitingCheckout: false,
				pendingCheckoutInterval: null,
				refresh: async () => undefined,
				refreshAfterSignIn: openPricing,
				startBilling: async () => undefined,
			}}
		>
			<SplitPricingModal
				onSignIn={close}
				onPreviewPlan={(plan) => {
					onChoice?.(plan);
					close();
				}}
			/>
		</BillingContext.Provider>
	);
}
