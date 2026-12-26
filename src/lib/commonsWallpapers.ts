interface CommonsWallpaperCredit {
	id: string;
	title: string;
	creator: string;
	license: string;
	licenseUrl: string;
	pageUrl: string;
}

export interface DownloadedCommonsWallpaper extends CommonsWallpaperCredit {
	path: string;
}

export function commonsWallpaperKey(id: string) {
	return `commons/${id}`;
}

export function normalizeDownloadedCommonsWallpapers(value: unknown): DownloadedCommonsWallpaper[] {
	if (!Array.isArray(value)) return [];
	const entries = new Map<string, DownloadedCommonsWallpaper>();
	for (const item of value) {
		if (
			typeof item?.id === "string" &&
			typeof item.title === "string" &&
			typeof item.creator === "string" &&
			typeof item.license === "string" &&
			typeof item.licenseUrl === "string" &&
			item.licenseUrl.startsWith("https://creativecommons.org/") &&
			typeof item.pageUrl === "string" &&
			item.pageUrl.startsWith("https://commons.wikimedia.org/") &&
			typeof item.path === "string" &&
			item.path
		) {
			entries.set(item.id, item);
		}
	}
	return [...entries.values()];
}
