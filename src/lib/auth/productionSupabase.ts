const productionProjectRef = "kgmqmaivltdolfzjrjjs";

export function isRecordlyProductionSupabase(url: URL): boolean {
	return (
		url.href === `https://${productionProjectRef}.supabase.co/` ||
		url.href === "https://recordly.supabase.co/"
	);
}

export function getRecordlyAuthStorageKey(supabaseUrl: string): string {
	const url = new URL(supabaseUrl);
	// Both production hostnames must read the same encrypted session and PKCE keys.
	const projectRef = isRecordlyProductionSupabase(url)
		? productionProjectRef
		: url.hostname.split(".")[0];
	return `sb-${projectRef}-auth-token`;
}
