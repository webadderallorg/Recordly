import "./SplitPricingModal.css";
import { useAppIcon } from "@/lib/appIcon";

export function BillingLogo() {
	return <img className="split-upgrade-icon" src={useAppIcon()} width={72} height={72} alt="" />;
}
