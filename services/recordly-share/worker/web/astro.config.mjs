import { fileURLToPath } from "node:url";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { viewerContentSecurityPolicy } from "./scripts/viewer-content-security-policy.mjs";

const shared = (path) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

export default defineConfig({
	output: "static",
	integrations: [react(), viewerContentSecurityPolicy()],
	vite: {
		plugins: [tailwindcss()],
		// The viewer reuses the desktop sign-in form and demo. Keep the rest of
		// the checkout outside the development server's file allowlist.
		server: {
			fs: {
				allow: [
					fileURLToPath(new URL(".", import.meta.url)),
					...[
						"src/components/auth/RecordlySignInFields.tsx",
						"src/components/auth/RecordlyBotChallenge.tsx",
						"src/components/auth/RecordlyPasswordForm.tsx",
						"src/components/ui/RecordlyDemoVideo.tsx",
						"src/components/ui/RecordlyDemoVideo.css",
						"src/assets/onboarding/media.ts",
						"src/lib/auth/cloudAuthProtection.ts",
						"src/lib/auth/signupConsentCopy.ts",
						"src/lib/auth/signupConsentTransport.ts",
						"src/i18n/locales/en/onboarding.json",
						"src/i18n/locales/en/settings.json",
						"docs/media/recordly-app-fade.png",
					].map(shared),
				],
			},
		},
		resolve: { dedupe: ["react", "react-dom", "@heroui/react", "@phosphor-icons/react"] },
		define: {
			__RECORDLY_PUBLIC_DIR__: JSON.stringify(shared("public/")),
		},
	},
	build: {
		format: "file",
	},
});
