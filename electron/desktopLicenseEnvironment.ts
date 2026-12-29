import { isRecordlyProductionSupabase } from "../src/lib/auth/productionSupabase";

// The packaged license service is production-only. Never forward another
// Supabase project's bearer tokens to it, even with valid signing metadata.
export function productionDesktopOrigin(): string | null {
	try {
		const endpoint = new URL(import.meta.env.VITE_CLOUD_SHARE_ENDPOINT);
		if (!isRecordlyProductionSupabase(new URL(import.meta.env.VITE_SUPABASE_URL))) return null;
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
