export const PUBLIC_BILLING_ENDPOINT = "https://videos.recordly.dev/api/upload";

const PUBLIC_BILLING_HOST = new URL(PUBLIC_BILLING_ENDPOINT).hostname;

export function isSelfHostedShareEndpoint(endpoint: string): boolean {
	const url = URL.parse(endpoint);
	return (
		url !== null &&
		(url.protocol === "https:" || url.protocol === "http:") &&
		url.hostname.replace(/\.$/, "") !== PUBLIC_BILLING_HOST
	);
}

export const CLOUD_SHARE_ENDPOINT =
	import.meta.env.VITE_CLOUD_SHARE_ENDPOINT?.trim() ||
	(import.meta.env.DEV ? "http://localhost:8787/api/upload" : "");
