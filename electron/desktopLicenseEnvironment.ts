// The packaged license service is production-only. Never forward another
// Supabase project's bearer tokens to it, even with valid signing metadata.
export function productionDesktopEnvironment() {
	return (
		import.meta.env.VITE_CLOUD_SHARE_ENDPOINT?.trim() ===
			"https://videos.recordly.dev/api/upload" &&
		import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/$/, "") ===
			"https://kgmqmaivltdolfzjrjjs.supabase.co"
	);
}
