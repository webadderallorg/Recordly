import { Modal } from "@heroui/react";
import type { ReactNode } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { BillingLogo } from "./BillingLogo";
import type { UpgradeReason } from "./BillingProvider";
import "./Billing.css";
import "./SplitPricingModal.css";

/** Shared by the billing flow and the local, payment-free pricing preview. */
export function UpgradeDialog({
	isOpen,
	onOpenChange,
	comparison,
	reason,
	children,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
	comparison: boolean;
	reason: UpgradeReason;
	children: ReactNode;
}) {
	const { t: appT } = useI18n();
	const t = useScopedT("billing");
	let title = "Recordly Cloud";
	if (comparison) {
		switch (reason) {
			case "commercial":
				title = t("headingCommercial", "Get a commercial license");
				break;
			case "agents":
				title = t("upgradeHeadingAgents", "Upgrade to connect agents");
				break;
			case "share":
				title = t("headingShare", "Share videos with a link");
				break;
			default:
				title = t("upgradeRecordly", "Upgrade Recordly");
		}
	}
	return (
		<Modal isOpen={isOpen} onOpenChange={onOpenChange}>
			<Modal.Backdrop variant="opaque">
				<Modal.Container size={comparison ? "lg" : "sm"} scroll="inside" placement="center">
					<Modal.Dialog
						aria-label={title}
						className={
							comparison
								? "split-upgrade-modal plan-comparison max-sm:p-4"
								: "split-upgrade-modal max-sm:p-5"
						}
					>
						<Modal.CloseTrigger aria-label={appT("common.actions.close", "Close")} />
						{comparison && (
							<Modal.Header className="items-center gap-1 px-7 text-center">
								<BillingLogo />
								<Modal.Heading>{title}</Modal.Heading>
								{reason === "agents" && (
									<p className="text-sm text-muted">
										{t(
											"agentAutomation",
											"Let agents record, edit and export with your permission.",
										)}
									</p>
								)}
							</Modal.Header>
						)}
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
