import { Button } from "@heroui/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BillingContext } from "@/components/billing/BillingProvider";
import { formatPrice } from "@/components/billing/formatBillingValues";
import type { DesktopQuote } from "@/components/billing/pricingOffer";
import { SplitPricingModal } from "@/components/billing/SplitPricingModal";
import { I18nProvider } from "@/contexts/I18nContext";
import { type CloudBillingInterval, parseCloudBillingCatalog } from "@/types/cloudBilling";
import "@/lib/uiMotion";
import "@/index.css";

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

function Preview() {
	const [billingInterval, setBillingInterval] = useState<CloudBillingInterval>("yearly");
	const [pricingOpen, setPricingOpen] = useState(true);
	const [choice, setChoice] = useState<DesktopQuote | CloudBillingInterval | null>(null);
	const openPricing = () => setPricingOpen(true);
	return (
		<BillingContext.Provider
			value={{
				officialRelease: true,
				isMac: false,
				pricingOpen,
				setPricingOpen,
				openPricing,
				pricingReason: "general",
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
			<main className="grid h-dvh place-content-center gap-3 bg-background text-center text-foreground">
				{choice && (
					<h1 className="text-xl font-semibold">
						{typeof choice === "object"
							? `Desktop license · ${choice.quantity} ${choice.quantity === 1 ? "device" : "devices"} · ${formatPrice({ currency: "usd", unitAmount: choice.totalCents })} one time`
							: choice === "yearly"
								? "Cloud · $108 billed yearly"
								: "Cloud · $15 billed monthly"}
					</h1>
				)}
				<p className="text-sm text-muted">
					Preview only · Sign-in and payments are disabled
				</p>
				<Button onPress={openPricing}>Compare plans</Button>
			</main>
			<SplitPricingModal
				onSignIn={() => setPricingOpen(false)}
				onPreviewPlan={(plan) => {
					setChoice(plan);
					setPricingOpen(false);
				}}
			/>
		</BillingContext.Provider>
	);
}
createRoot(document.getElementById("root")!).render(
	<I18nProvider>
		<Preview />
	</I18nProvider>,
);
