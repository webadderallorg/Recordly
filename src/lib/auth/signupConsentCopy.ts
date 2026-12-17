// Bump this version when the signup wording or linked policies change.
export const SIGNUP_CONSENT_VERSION = "2026-12-12.1";
export const MARKETING_CONSENT_LABEL =
	"Email me the latest updates, deals and offers from Recordly.";
export const LEGAL_CONSENT_LABEL =
	"By continuing, you agree to the Terms and acknowledge the Privacy Policy.";

// A PKCE callback or account-bound retry can outlive an app update. Validate
// the exact notice shown at signup without upgrading a historical receipt.
export function matchesSignupNotice(version: unknown, wording: unknown) {
	if (version === SIGNUP_CONSENT_VERSION) return wording === LEGAL_CONSENT_LABEL;
	return (
		version === "2026-10-29.1" &&
		wording === "By continuing, you agree to the Terms and acknowledge the Privacy Policy."
	);
}
