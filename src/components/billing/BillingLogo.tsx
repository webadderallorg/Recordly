import "./SplitPricingModal.css";
const upgradeIconUrl = `${import.meta.env.BASE_URL}app-icons/recordlymac-512.png`;

export function BillingLogo() {
	return (
		<img className="split-upgrade-icon" src={upgradeIconUrl} width={72} height={72} alt="" />
	);
}
