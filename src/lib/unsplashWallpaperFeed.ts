import type { UnsplashWallpaper } from "./unsplashWallpapers";

export const wallpaperFeedSize = 15;
const wallpaperQuery = "wallpaper";
const starterWallpaperSlots = 4;
export type WallpaperFeedItem = { photo: UnsplashWallpaper; term?: string };
export type WallpaperFeed = {
	items: WallpaperFeedItem[];
	// Set only when the feed is empty because Unsplash could not be reached.
	failure?: "unconfigured" | "rateLimited" | "throttled" | "error";
};
type FeedFailure = NonNullable<WallpaperFeed["failure"]>;

// Electron caches successful searches per session. Always go through its access check.
async function searchFeedPhotos(
	token: string,
	term?: string,
): Promise<UnsplashWallpaper[] | FeedFailure> {
	try {
		const result = await window.electronAPI.searchUnsplashWallpapers(term, token, true);
		return result.status === "ok" ? result.photos : result.status;
	} catch {
		return "error";
	}
}

export async function loadWallpaperFeed(
	token: string,
	isHidden: (photo: UnsplashWallpaper) => boolean,
): Promise<WallpaperFeed> {
	// Search history is for local suggestions only. Do not resubmit past
	// searches when the Web tab opens.
	const queries = [
		{ term: undefined, slots: wallpaperFeedSize - starterWallpaperSlots },
		{ term: wallpaperQuery, slots: starterWallpaperSlots },
	];
	const responses = await Promise.all(queries.map(({ term }) => searchFeedPhotos(token, term)));
	const failures = responses.filter((response) => typeof response === "string");
	const sources = queries.map(({ term, slots }, index) => {
		const response = responses[index];
		return {
			term,
			slots,
			photos: Array.isArray(response) ? response.filter((photo) => !isHidden(photo)) : [],
		};
	});
	const items: WallpaperFeedItem[] = [];
	const seen = new Set<string>();

	// Interleave the sources within their budgets, then fill gaps from whatever is left.
	for (const respectBudget of [true, false]) {
		while (items.length < wallpaperFeedSize) {
			const previousCount = items.length;
			for (const source of sources) {
				if (respectBudget && source.slots === 0) continue;
				const photo = source.photos.find((candidate) => !seen.has(candidate.id));
				if (!photo) continue;
				seen.add(photo.id);
				items.push({ photo, term: source.term });
				source.slots -= 1;
				if (items.length === wallpaperFeedSize) break;
			}
			if (items.length === previousCount) break;
		}
	}
	if (items.length > 0 || failures.length === 0) return { items };
	return {
		items,
		failure: failures.every((failure) => failure === "unconfigured")
			? "unconfigured"
			: ((["rateLimited", "throttled"] as const).find((reason) =>
					failures.includes(reason),
				) ?? "error"),
	};
}
