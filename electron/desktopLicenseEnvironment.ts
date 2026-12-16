// The packaged license service is production-only. Never forward another
// Supabase project's bearer tokens to it, even with valid signing metadata.
export function productionDesktopEnvironment() {
	try {
		return (
			new URL(import.meta.env.VITE_CLOUD_SHARE_ENDPOINT).href ===
				"https://videos.recordly.dev/api/upload" &&
			new URL(import.meta.env.VITE_SUPABASE_URL).href ===
				"https://kgmqmaivltdolfzjrjjs.supabase.co/"
		);
	} catch {
		return false;
	}
}
