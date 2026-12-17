import { useCallback, useEffect, useRef } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { type UpgradeReason, useOptionalBilling } from "./BillingProvider";

const EXPORT_UPGRADE_PROMPT_DELAY_MS = 1_500;
const EXPORT_UPGRADE_PROMPT_COOLDOWN_MS = 120_000;
const LAST_EXPORT_UPGRADE_PROMPT_KEY = "recordly.lastExportUpgradePromptAt";
let lastExportUpgradePromptAt = 0;

type BillingSnapshot = {
	loading: boolean;
	signedIn: boolean;
	plan: string | null | undefined;
};

/**
 * Free means signed out, or signed in with a loaded plan that is not on Cloud.
 * A signed-in plan that failed to load (offline, server error) is unknown, so a
 * paying user is never prompted because their status could not be read.
 */
export function isKnownFreePlan({ loading, signedIn, plan }: BillingSnapshot): boolean {
	if (loading) return false;
	if (!signedIn) return true;
	return plan != null && plan !== "pro";
}

export function useUpgradeHeading(reason: UpgradeReason | null, fallback: string) {
	const t = useScopedT("billing");
	switch (reason) {
		case "agents":
			return t("upgradeHeadingAgents", "Upgrade to connect agents");
		case "share":
			return t("upgradeHeadingShare", "Get Cloud to share");
		case "commercial":
			return t("upgradeHeadingCommercial", "Get Cloud for commercial use");
		default:
			return fallback;
	}
}

/**
 * Offers Cloud when a free user starts a local export, at most once every two minutes.
 */
export function useExportUpgradePrompt() {
	const billing = useOptionalBilling();
	const free = billing
		? isKnownFreePlan({
				loading: billing.loading,
				signedIn: Boolean(billing.user),
				plan: billing.status?.billing.plan,
			})
		: false;
	// The provider recreates these on every render; read the latest at fire time.
	const latest = useRef({ free, billing });
	latest.current = { free, billing };
	const timer = useRef<number | undefined>(undefined);
	const cancelExportUpgradePrompt = useCallback(() => {
		window.clearTimeout(timer.current);
		timer.current = undefined;
	}, []);
	useEffect(() => cancelExportUpgradePrompt, [cancelExportUpgradePrompt]);

	const scheduleExportUpgradePrompt = useCallback(() => {
		if (import.meta.env.DEV) return;
		cancelExportUpgradePrompt();
		timer.current = window.setTimeout(() => {
			timer.current = undefined;
			const { free, billing } = latest.current;
			if (
				!free ||
				!billing ||
				billing.pricingOpen ||
				billing.desktopLicense?.result?.state === "active"
			)
				return;
			const now = Date.now();
			const savedAt = loadAppSetting<number>(LAST_EXPORT_UPGRADE_PROMPT_KEY) ?? 0;
			const lastShownAt = Math.max(
				lastExportUpgradePromptAt,
				Number.isFinite(savedAt) ? savedAt : 0,
			);
			if (now - lastShownAt < EXPORT_UPGRADE_PROMPT_COOLDOWN_MS) return;
			lastExportUpgradePromptAt = now;
			saveAppSetting(LAST_EXPORT_UPGRADE_PROMPT_KEY, now);
			billing.openPricing();
		}, EXPORT_UPGRADE_PROMPT_DELAY_MS);
	}, [cancelExportUpgradePrompt]);

	return { scheduleExportUpgradePrompt, cancelExportUpgradePrompt };
}
