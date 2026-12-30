import { Button } from "@heroui/react";
import { useScopedT } from "@/contexts/I18nContext";
import { useBilling } from "./BillingProvider";
import { getDiscountPercent, getPlusPrice } from "./pricingOffer";

export function showUpgradePromotion() {
	return !import.meta.env.DEV;
}

export function UpgradeButton({
	className,
	label,
	showDiscount = true,
	truncateLabel = false,
	size = "sm",
}: {
	className?: string;
	label?: string;
	showDiscount?: boolean;
	truncateLabel?: boolean;
	size?: "sm" | "md" | "lg";
}) {
	const t = useScopedT("billing");
	const { status, catalog, openPricing } = useBilling();
	const percent = getDiscountPercent(getPlusPrice(catalog));
	const discount =
		!showDiscount || percent === null ? null : t("discount", "{{percent}}% off", { percent });
	if (!showUpgradePromotion() || status?.billing.plan === "pro") return null;
	const text = label ?? t("upgradeButtonLabel", "Upgrade");

	return (
		<Button
			variant="ghost"
			size={size}
			className={`gap-2 text-foreground/80 ${className ?? ""}`}
			aria-label={[text, discount].filter(Boolean).join(", ")}
			onPress={() => openPricing()}
		>
			<span
				className={truncateLabel ? "min-w-0 truncate" : "whitespace-nowrap"}
				title={truncateLabel ? text : undefined}
			>
				{text}
			</span>
			{discount && (
				<span className="shrink-0 whitespace-nowrap rounded-full bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-danger">
					{discount}
				</span>
			)}
		</Button>
	);
}
