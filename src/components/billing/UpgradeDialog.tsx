import { Modal } from "@heroui/react";
import type { ReactNode } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import "./Billing.css";
import "./SplitPricingModal.css";

/** Shared by the billing flow and the local, payment-free pricing preview. */
export function UpgradeDialog({
	isOpen,
	onOpenChange,
	comparison,
	children,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
	comparison: boolean;
	children: ReactNode;
}) {
	const { t: appT } = useI18n();
	const t = useScopedT("billing");
	const title = comparison ? t("upgradeRecordly", "Upgrade Recordly") : "Recordly Plus";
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
								<Modal.Heading>{title}</Modal.Heading>
							</Modal.Header>
						)}
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
