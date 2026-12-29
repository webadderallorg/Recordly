export const UNSPLASH_API_ORIGIN = "https://api.unsplash.com";
const IMAGE_ORIGIN = "https://images.unsplash.com";
const SITE_ORIGIN = "https://unsplash.com";

export interface UnsplashWallpaper {
	id: string;
	title: string;
	searchTerm?: string;
	imageUrl: string;
	previewUrl: string;
	downloadLocation: string;
	artist: string;
	artistUrl: string;
	pageUrl: string;
}

export type UnsplashSearchResult =
	| { status: "ok"; photos: UnsplashWallpaper[] }
	| { status: "unconfigured" | "rateLimited" | "throttled" | "error" };

export function unsplashWallpaperKey(id: string) {
	return `unsplash/${id}`;
}

function parseUrl(input: unknown, origin: string): URL | null {
	if (typeof input !== "string") return null;
	try {
		const url = new URL(input);
		return url.origin === origin && !url.username && !url.password ? url : null;
	} catch {
		return null;
	}
}

export function getUnsplashImageUrl(input: unknown): URL | null {
	return parseUrl(input, IMAGE_ORIGIN);
}

export function getUnsplashDownloadLocation(input: unknown): URL | null {
	const url = parseUrl(input, UNSPLASH_API_ORIGIN);
	return url && /^\/photos\/[a-zA-Z\d_-]+\/download$/.test(url.pathname) ? url : null;
}

function referralLink(input: unknown) {
	const url = parseUrl(input, SITE_ORIGIN);
	if (!url) return null;
	url.searchParams.set("utm_source", "recordly");
	url.searchParams.set("utm_medium", "referral");
	return url.href;
}

export function normalizeUnsplashWallpapers(value: unknown): UnsplashWallpaper[] {
	if (!Array.isArray(value)) return [];
	const photos = new Map<string, UnsplashWallpaper>();
	for (const photo of value) {
		if (
			typeof photo?.id === "string" &&
			typeof photo.title === "string" &&
			typeof photo.artist === "string" &&
			parseUrl(photo.imageUrl, IMAGE_ORIGIN) &&
			parseUrl(photo.previewUrl, IMAGE_ORIGIN) &&
			parseUrl(photo.artistUrl, SITE_ORIGIN) &&
			parseUrl(photo.pageUrl, SITE_ORIGIN) &&
			getUnsplashDownloadLocation(photo.downloadLocation)
		) {
			const searchTerm = typeof photo.searchTerm === "string" ? photo.searchTerm.trim() : "";
			photos.set(photo.id, { ...photo, searchTerm: searchTerm || undefined });
		}
	}
	return [...photos.values()];
}

interface UnsplashApiPhoto {
	id?: unknown;
	description?: unknown;
	alt_description?: unknown;
	urls?: { raw?: unknown; thumb?: unknown };
	links?: { html?: unknown; download_location?: unknown };
	user?: { name?: unknown; links?: { html?: unknown } };
	premium?: unknown;
	plus?: unknown;
}

export function parseUnsplashApiPhoto(input: unknown): UnsplashWallpaper | null {
	if (!input || typeof input !== "object") return null;
	const photo = input as UnsplashApiPhoto;
	if (photo.premium === true || photo.plus === true) return null;
	const imageUrl = parseUrl(photo.urls?.raw, IMAGE_ORIGIN);
	const previewUrl = parseUrl(photo.urls?.thumb, IMAGE_ORIGIN);
	const download = getUnsplashDownloadLocation(photo.links?.download_location);
	const artistUrl = referralLink(photo.user?.links?.html);
	const pageUrl = referralLink(photo.links?.html);
	const artist = photo.user?.name;
	if (
		typeof photo.id !== "string" ||
		!imageUrl ||
		!previewUrl ||
		!download ||
		download.pathname !== `/photos/${photo.id}/download` ||
		!artistUrl ||
		!pageUrl ||
		typeof artist !== "string" ||
		!artist.trim()
	)
		return null;
	const title = [photo.description, photo.alt_description].find(
		(value): value is string => typeof value === "string" && Boolean(value.trim()),
	);
	imageUrl.searchParams.set("w", "1920");
	imageUrl.searchParams.set("fit", "max");
	imageUrl.searchParams.set("fm", "jpg");
	imageUrl.searchParams.set("q", "82");
	return {
		id: photo.id,
		title: title?.trim() ?? artist,
		imageUrl: imageUrl.href,
		previewUrl: previewUrl.href,
		downloadLocation: download.href,
		artist,
		artistUrl,
		pageUrl,
	};
}
