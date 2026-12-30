import { lazy, Suspense } from "react";
import { useBilling } from "./BillingProvider";
import { ClassicPricingModal } from "./ClassicPricingModal";
import { SplitPricingModal } from "./SplitPricingModal";

const Preview =
	import.meta.env.DEV && import.meta.env.VITE_LOCAL_PLAN_COMPARISON === "true"
		? lazy(async () => ({
				default: (await import("./PreviewPricingModal")).PreviewPricingModal,
			}))
		: null;

function LocalComparison() {
	const { pricingOpen, setPricingOpen, pricingReason, isMac } = useBilling();
	return pricingOpen && Preview ? (
		<Suspense fallback={null}>
			<Preview
				pricingOpen={pricingOpen}
				setPricingOpen={setPricingOpen}
				reason={pricingReason}
				isMac={isMac}
			/>
		</Suspense>
	) : null;
}

export { formatCloudBytes } from "./formatBillingValues";

export type UpgradeModalDesign = "split" | "classic";
// Keep the original design available without changing any upgrade entry points.
export const DEFAULT_UPGRADE_MODAL_DESIGN: UpgradeModalDesign = "split";

export function PricingModal({
	onSignIn,
	design = DEFAULT_UPGRADE_MODAL_DESIGN,
}: {
	onSignIn: () => void;
	design?: UpgradeModalDesign;
}) {
	const { status, catalog } = useBilling();
	const experiment = status?.billing.desktopExperiment || catalog?.desktopPricingTest === "flex";
	const previewClassic =
		import.meta.env.DEV &&
		new URLSearchParams(window.location.search).get("upgradeModal") === "classic";
	return design === "classic" || previewClassic ? (
		<ClassicPricingModal onSignIn={onSignIn} />
	) : Preview && !experiment ? (
		<LocalComparison />
	) : (
		<SplitPricingModal onSignIn={onSignIn} />
	);
}
