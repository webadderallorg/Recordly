import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { parseCloudBillingCatalog } from "@/types/cloudBilling";

type Catalog = ReturnType<typeof parseCloudBillingCatalog>;
const maxAge = 24 * 60 * 60 * 1000;
const key = (endpoint: string) => `recordly:pricing:v1:${encodeURIComponent(endpoint)}`;

// Only the parsed public catalog crosses launches. Never persist a user's offer or access.
export function rememberPublicPrices(endpoint: string, catalog: Catalog) {
	saveAppSetting(key(endpoint), catalog.prices.length ? { at: Date.now(), catalog } : null);
}

export function readPublicPrices(endpoint: string): Catalog | null {
	const saved = loadAppSetting<{ at: number; catalog: Catalog }>(key(endpoint));
	if (!saved || !Number.isSafeInteger(saved.at)) return null;
	const age = Date.now() - saved.at;
	if (age < 0 || age > maxAge) return null;
	try {
		const catalog = parseCloudBillingCatalog({ ...saved.catalog, success: true });
		return catalog.prices.length ? catalog : null;
	} catch {
		return null;
	}
}
