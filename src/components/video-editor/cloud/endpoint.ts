export const PUBLIC_BILLING_ENDPOINT =
	URL.parse(import.meta.env.VITE_CLOUD_SHARE_ENDPOINT)?.href === "https://recordly.dev/api/upload"
		? "https://recordly.dev/api/upload"
		: "https://videos.recordly.dev/api/upload";

export function isSelfHostedShareEndpoint(endpoint: string): boolean {
	const url = URL.parse(endpoint);
	return (
		url !== null &&
		(url.protocol === "https:" || url.protocol === "http:") &&
		!["videos.recordly.dev", "recordly.dev"].includes(url.hostname.replace(/\.$/, ""))
	);
}

export const CLOUD_SHARE_ENDPOINT =
	import.meta.env.VITE_CLOUD_SHARE_ENDPOINT?.trim() ||
	(import.meta.env.DEV ? "http://localhost:8787/api/upload" : "");
