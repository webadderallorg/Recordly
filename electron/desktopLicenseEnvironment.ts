// The packaged license service is production-only. Never forward another
// Supabase project's bearer tokens to it, even with valid signing metadata.
export function productionDesktopOrigin(): string | null {
	try {
		const endpoint = new URL(import.meta.env.VITE_CLOUD_SHARE_ENDPOINT);
		if (
			new URL(import.meta.env.VITE_SUPABASE_URL).href !==
			"https://kgmqmaivltdolfzjrjjs.supabase.co/"
		)
			return null;
		return [
			"https://recordly.dev/api/upload",
			"https://videos.recordly.dev/api/upload",
		].includes(endpoint.href)
			? endpoint.origin
			: null;
	} catch {
		return null;
	}
}
