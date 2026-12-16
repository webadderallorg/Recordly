/** Shared by the WebCodecs worker and Electron's hardware/software encoders. */
export const PREVIEW_PROXY_PROFILES = {
	"720p": { longEdge: 1280, shortEdge: 720, nativeBitrate: 3_000_000 },
	"540p": { longEdge: 960, shortEdge: 540, nativeBitrate: 1_800_000 },
} as const;

export type PreviewProxyProfile = keyof typeof PREVIEW_PROXY_PROFILES;
export const DEFAULT_PREVIEW_PROXY_PROFILE = "720p" satisfies PreviewProxyProfile;

export function isPreviewProxyProfile(profile: unknown): profile is PreviewProxyProfile {
	return typeof profile === "string" && Object.keys(PREVIEW_PROXY_PROFILES).includes(profile);
}

/** Fit portrait or landscape footage using even dimensions, never upscaling. */
export function proxyDimensions(
	width: number,
	height: number,
	profile: PreviewProxyProfile = DEFAULT_PREVIEW_PROXY_PROFILE,
) {
	if (![width, height].every((n) => Number.isFinite(n) && n >= 2)) {
		throw new DOMException("Invalid video dimensions", "NotSupportedError");
	}
	const { longEdge, shortEdge } = PREVIEW_PROXY_PROFILES[profile];
	const scale = Math.min(
		1,
		longEdge / Math.max(width, height),
		shortEdge / Math.min(width, height),
	);
	const even = (n: number) =>
		2 * Math.max(1, Math.min(Math.floor(n / 2), Math.round((n * scale) / 2)));
	return { width: even(width), height: even(height) };
}

/** For long clips, budget enough cache space for two previews plus audio. */
export function proxyVideoBitrate(
	duration: number,
	profile: PreviewProxyProfile = DEFAULT_PREVIEW_PROXY_PROFILE,
): number | undefined {
	if (!Number.isFinite(duration) || duration < 30 * 60) return undefined;
	const videoBudgetBits = 8 * 750 * 1024 ** 2;
	const target = Math.max(300_000, Math.min(1_500_000, Math.floor(videoBudgetBits / duration)));
	const ratio =
		PREVIEW_PROXY_PROFILES[profile].nativeBitrate /
		PREVIEW_PROXY_PROFILES["720p"].nativeBitrate;
	return Math.floor(target * ratio);
}
