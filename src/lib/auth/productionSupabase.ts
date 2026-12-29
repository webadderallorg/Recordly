const productionProjectRef = "kgmqmaivltdolfzjrjjs";
const productionStorageKey = `sb-${productionProjectRef}-auth-token`;
export const aliasStorageKey = "sb-recordly-auth-token";

export function isRecordlyProductionSupabase(url: URL): boolean {
	return (
		url.href === `https://${productionProjectRef}.supabase.co/` ||
		url.href === "https://recordly.supabase.co/"
	);
}

export function usesProductionAuthStore(): boolean {
	const url = import.meta.env?.VITE_SUPABASE_URL?.trim().replace(/\/+$/, "");
	return !!url && URL.canParse(url) && isRecordlyProductionSupabase(new URL(url));
}

export function getRecordlyAuthStorageKey(supabaseUrl: string): string {
	const url = new URL(supabaseUrl);
	// Both production hostnames must read the same encrypted session and PKCE keys.
	if (isRecordlyProductionSupabase(url)) return productionStorageKey;
	const ref = url.hostname.split(".")[0];
	const key = `sb-${ref}-auth-token`;
	// An unrelated host with the same first DNS label must not read either production store.
	if (key === productionStorageKey || key === aliasStorageKey)
		return `sb-custom-${ref}-auth-token`;
	return key;
}

export function migrateProductionAuthKeys(
	entries: Record<string, string>,
	keys = Object.keys(entries),
) {
	const hasSession = productionStorageKey in entries;
	for (const key of keys) {
		if (!key.startsWith(aliasStorageKey)) continue;
		const suffix = key.slice(aliasStorageKey.length);
		// Don't attach the old account's user record to a newer canonical session.
		if (!hasSession || suffix !== "-user")
			entries[productionStorageKey + suffix] ??= entries[key];
		delete entries[key];
	}
}
