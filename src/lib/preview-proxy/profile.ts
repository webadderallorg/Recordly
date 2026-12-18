/** Shared by the WebCodecs worker and Electron's hardware/software encoders. */
export const PREVIEW_PROXY_PROFILES = {
	"1440p": { longEdge: 2560, shortEdge: 1440, nativeBitrate: 10_000_000 },
	"1080p": { longEdge: 1920, shortEdge: 1080, nativeBitrate: 6_000_000 },
	"720p": { longEdge: 1280, shortEdge: 720, nativeBitrate: 3_000_000 },
	"540p": { longEdge: 960, shortEdge: 540, nativeBitrate: 1_800_000 },
} as const;

export type PreviewProxyProfile = keyof typeof PREVIEW_PROXY_PROFILES;
export const DEFAULT_PREVIEW_PROXY_PROFILE = "1440p" satisfies PreviewProxyProfile;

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

/** Pick the next tier that actually reduces the decoded frame size. */
export function smallerPreview(profile: PreviewProxyProfile, width: number, height: number) {
	const profiles = Object.keys(PREVIEW_PROXY_PROFILES) as PreviewProxyProfile[];
	return profiles.slice(profiles.indexOf(profile) + 1).find((key) => {
		const fit = proxyDimensions(width, height, key);
		return fit.width < width || fit.height < height;
	});
}

/** For long clips, budget enough cache space for two previews plus audio. */
export function proxyVideoBitrate(
	duration: number,
	profile: PreviewProxyProfile = DEFAULT_PREVIEW_PROXY_PROFILE,
): number | undefined {
	if (!Number.isFinite(duration) || duration <= 0) return undefined;
	const videoBudgetBits = 8 * 750 * 1024 ** 2;
	const cap = Math.floor(videoBudgetBits / duration);
	if (duration < 30 * 60) {
		return cap < PREVIEW_PROXY_PROFILES[profile].nativeBitrate ? cap : undefined;
	}
	const target = Math.max(300_000, Math.min(1_500_000, cap));
	const ratio =
		PREVIEW_PROXY_PROFILES[profile].nativeBitrate /
		PREVIEW_PROXY_PROFILES["720p"].nativeBitrate;
	return Math.floor(target * Math.min(1, ratio));
}
