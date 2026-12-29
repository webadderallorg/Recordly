export const ONBOARDING_COMPLETED_KEY = "recordly.onboarding.v1.seen";

export function hasCompletedOnboarding(readSetting: (key: string) => unknown): boolean {
	if (readSetting(ONBOARDING_COMPLETED_KEY) === true) return true;
	// Recordly 1.x saved editor preferences before the onboarding flag existed.
	const legacyPreferences = readSetting("recordly.editor.preferences");
	return (
		legacyPreferences !== null &&
		typeof legacyPreferences === "object" &&
		!Array.isArray(legacyPreferences)
	);
}
