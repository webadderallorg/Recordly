import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ipcMain, net } from "electron";
import {
	getUnsplashDownloadLocation,
	getUnsplashImageUrl,
	parseUnsplashApiPhoto,
	UNSPLASH_API_ORIGIN,
	type UnsplashSearchResult,
	type UnsplashWallpaper,
} from "../../../src/lib/unsplashWallpapers";
import { USER_DATA_PATH } from "../../appPaths";
import { isTrustedRenderer } from "../../trustedRenderer";

const PHOTO_RESULT_LIMIT = 30;
// Every app instance shares one Unsplash quota with all other users, so spend it carefully.
const SEARCH_CACHE_MS = 20 * 60 * 1000;
const SEARCH_CACHE_LIMIT = 50;
const SEARCH_BURST_LIMIT = 10;
const SEARCH_BURST_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 10 * 60 * 1000;
const OFFLINE_IMAGE_LIMIT = 12 * 1024 * 1024;

declare const __RECORDLY_WALLPAPER_SEARCH_URL__: string | undefined;
declare const __RECORDLY_UNSPLASH_ACCESS_KEY__: string | undefined;

// Release builds talk to Recordly's wallpaper search service, which holds the Unsplash key.
// Development builds may call Unsplash directly with a key from .env.local instead.
type SearchBackend = { kind: "service"; base: string } | { kind: "direct"; key: string };
type PhotoSearch = UnsplashSearchResult & { quotaSpent?: boolean };

// A runtime environment variable overrides the value bundled at build time.
function configured(runtime: string | undefined, bundled: unknown) {
	return (runtime ?? (typeof bundled === "string" ? bundled : "")).trim();
}

export function parseWallpaperSearchServiceUrl(value: string): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
		if (
			(url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
			url.username ||
			url.password ||
			url.search ||
			url.hash
		)
			return null;
		return url.href.replace(/\/+$/, "");
	} catch {
		return null;
	}
}

function getSearchBackend(): SearchBackend | null {
	const base = parseWallpaperSearchServiceUrl(
		configured(
			process.env.RECORDLY_WALLPAPER_SEARCH_URL,
			typeof __RECORDLY_WALLPAPER_SEARCH_URL__ === "undefined"
				? undefined
				: __RECORDLY_WALLPAPER_SEARCH_URL__,
		),
	);
	if (base) return { kind: "service", base };
	const key = configured(
		process.env.RECORDLY_UNSPLASH_ACCESS_KEY,
		typeof __RECORDLY_UNSPLASH_ACCESS_KEY__ === "undefined"
			? undefined
			: __RECORDLY_UNSPLASH_ACCESS_KEY__,
	);
	return key ? { kind: "direct", key } : null;
}

function request(url: URL | string, init: { method?: string; key?: string; token?: string } = {}) {
	return net.fetch(typeof url === "string" ? url : url.href, {
		method: init.method ?? "GET",
		headers: init.key
			? { Authorization: `Client-ID ${init.key}`, "Accept-Version": "v1" }
			: {
					Accept: "application/json",
					...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
				},
		credentials: "omit",
		redirect: "error",
		signal: AbortSignal.timeout(10000),
	});
}

// Unsplash answers an exhausted hourly quota with 403 and X-Ratelimit-Remaining: 0.
function isRateLimited(response: Response) {
	return (
		response.status === 429 ||
		(response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
	);
}

function parsePhotos(results: unknown): UnsplashWallpaper[] | null {
	if (!Array.isArray(results)) return null;
	return results
		.slice(0, PHOTO_RESULT_LIMIT)
		.map(parseUnsplashApiPhoto)
		.filter((photo) => photo !== null);
}

async function searchPhotos(
	backend: SearchBackend,
	token: string,
	query?: string,
	automatic = false,
): Promise<PhotoSearch> {
	if (backend.kind === "service") {
		const url = new URL(`${backend.base}/v1/photos`);
		if (query !== undefined) url.searchParams.set("query", query);
		if (automatic && query !== undefined) url.searchParams.set("feed", "1");
		// A runtime URL override must never redirect a Recordly session to another server.
		const bundled =
			typeof __RECORDLY_WALLPAPER_SEARCH_URL__ === "string"
				? parseWallpaperSearchServiceUrl(__RECORDLY_WALLPAPER_SEARCH_URL__)
				: null;
		if (url.origin !== "https://wallpapers.recordly.dev" && backend.base !== bundled)
			return { status: "unconfigured" };
		const response = await request(url, { token });
		const payload = await response.json().catch(() => null);
		if (response.status === 429) {
			return payload?.status === "throttled"
				? { status: "throttled" }
				: { status: "rateLimited", quotaSpent: true };
		}
		const photos = response.ok && payload?.status === "ok" ? parsePhotos(payload.photos) : null;
		return photos ? { status: "ok", photos } : { status: "error" };
	}

	const url = new URL(
		query === undefined ? "/photos/random" : "/search/photos",
		UNSPLASH_API_ORIGIN,
	);
	url.search = new URLSearchParams({
		orientation: "landscape",
		content_filter: "high",
		...(query === undefined
			? { count: String(PHOTO_RESULT_LIMIT) }
			: { query, per_page: String(PHOTO_RESULT_LIMIT) }),
	}).toString();
	const response = await request(url, { key: backend.key });
	if (isRateLimited(response)) return { status: "rateLimited", quotaSpent: true };
	if (!response.ok) return { status: "error" };
	const payload = await response.json();
	const photos = parsePhotos(query === undefined ? payload : payload?.results);
	if (!photos) return { status: "error" };
	// This answer spent the last request; the next one would be refused.
	return {
		status: "ok",
		photos,
		quotaSpent: response.headers.get("x-ratelimit-remaining") === "0",
	};
}

async function reportDownload(
	backend: SearchBackend,
	location: URL,
	image?: URL,
): Promise<boolean> {
	const response =
		backend.kind === "service"
			? await request(
					`${backend.base}/v1/downloads?${new URLSearchParams({ location: location.href })}`,
					{ method: "POST" },
				)
			: await request(location, { key: backend.key });
	if (!response.ok || !image) return response.ok;
	// Unsplash identifies the photo by its CDN path. Query parameters vary
	// between the reporting response and resized images.
	const payload = await response.json().catch(() => null);
	return getUnsplashImageUrl(payload?.url)?.pathname === image.pathname;
}

export function registerUnsplashWallpaperHandlers() {
	const offlineDirectory = path.join(USER_DATA_PATH, "saved-unsplash-wallpapers");
	const pendingSaves = new Map<string, Promise<boolean>>();
	const searchCache = new Map<string, { expiresAt: number; photos: UnsplashWallpaper[] }>();
	const recentSearches: number[] = [];
	let rateLimitedUntil = 0;
	const offlinePath = (url: URL) => {
		// The CDN path identifies the photo across Unsplash search and thumbnail URLs.
		const hash = createHash("sha256").update(url.pathname).digest("hex");
		return path.join(offlineDirectory, `${hash}.jpg`);
	};
	const hasCopy = async (filename: string) => {
		const stats = await fs.lstat(filename).catch(() => null);
		return Boolean(stats?.isFile() && stats.size > 0 && stats.size <= OFFLINE_IMAGE_LIMIT);
	};

	ipcMain.handle("find-unsplash-wallpaper-copy", async (event, source: unknown) => {
		const url = getUnsplashImageUrl(source);
		if (!isTrustedRenderer(event) || !url) return null;
		const filename = offlinePath(url);
		return (await hasCopy(filename)) ? filename : null;
	});

	ipcMain.handle(
		"save-unsplash-wallpaper-copy",
		async (event, source: unknown, location: unknown) => {
			const url = getUnsplashImageUrl(source);
			const download = getUnsplashDownloadLocation(location);
			if (!isTrustedRenderer(event) || !url || !download) return false;
			const filename = offlinePath(url);
			const pending = pendingSaves.get(filename);
			if (pending) return pending;

			const save = (async () => {
				if (await hasCopy(filename)) return true;
				const backend = getSearchBackend();
				if (!backend || !(await reportDownload(backend, download, url))) return false;
				url.searchParams.set("w", "1920");
				url.searchParams.set("fit", "max");
				url.searchParams.set("fm", "jpg");
				url.searchParams.set("q", "82");
				url.searchParams.delete("auto");
				const response = await net.fetch(url.href, {
					credentials: "omit",
					redirect: "error",
					signal: AbortSignal.timeout(10000),
				});
				if (
					!response.ok ||
					response.headers.get("content-type")?.split(";")[0] !== "image/jpeg" ||
					Number(response.headers.get("content-length")) > OFFLINE_IMAGE_LIMIT
				)
					return false;
				const bytes = Buffer.from(await response.arrayBuffer());
				if (bytes.length > OFFLINE_IMAGE_LIMIT || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
					return false;
				}

				await fs.mkdir(offlineDirectory, { recursive: true });
				const temporary = `${filename}.${randomUUID()}.tmp`;
				try {
					await fs.writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
					await fs.rename(temporary, filename);
				} finally {
					await fs.rm(temporary, { force: true }).catch(() => undefined);
				}
				return true;
			})()
				.catch(() => false)
				.finally(() => pendingSaves.delete(filename));
			pendingSaves.set(filename, save);
			return save;
		},
	);

	ipcMain.handle(
		"search-unsplash-wallpapers",
		async (
			event,
			query: unknown,
			token: unknown,
			automatic?: boolean,
		): Promise<UnsplashSearchResult> => {
			if (
				!isTrustedRenderer(event) ||
				typeof token !== "string" ||
				!token ||
				token.length > 16384 ||
				/\s/.test(token) ||
				(query !== undefined &&
					(typeof query !== "string" || !query.trim() || query.length > 150))
			) {
				return { status: "error" };
			}
			const backend = getSearchBackend();
			if (!backend) return { status: "unconfigured" };

			const discover = query === undefined;
			const now = Date.now();
			// Random discovery photos share one entry; searches are keyed by their wording.
			const session = createHash("sha256").update(token).digest("hex");
			const cacheKey = `${session}:${discover ? "" : query.trim().toLowerCase()}`;
			for (const [entryKey, entry] of searchCache) {
				if (entry.expiresAt <= now) searchCache.delete(entryKey);
			}
			const cached = searchCache.get(cacheKey);
			if (cached) return { status: "ok", photos: cached.photos };
			if (now < rateLimitedUntil) return { status: "rateLimited" };
			while (recentSearches.length && recentSearches[0] <= now - SEARCH_BURST_WINDOW_MS) {
				recentSearches.shift();
			}
			// Leave capacity for explicit searches when the automatic feed is cold.
			const feed = discover || automatic === true;
			if (recentSearches.length >= SEARCH_BURST_LIMIT - (feed ? 2 : 0))
				return { status: "throttled" };
			recentSearches.push(now);

			try {
				const { quotaSpent, ...result } = await searchPhotos(
					backend,
					token,
					discover ? undefined : query.trim(),
					feed,
				);
				if (quotaSpent) rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
				if (result.status !== "ok") return result;
				searchCache.delete(cacheKey);
				searchCache.set(cacheKey, {
					expiresAt: Date.now() + SEARCH_CACHE_MS,
					photos: result.photos,
				});
				if (searchCache.size > SEARCH_CACHE_LIMIT) {
					searchCache.delete(searchCache.keys().next().value!);
				}
				return result;
			} catch {
				return { status: "error" };
			}
		},
	);

	ipcMain.handle("track-unsplash-wallpaper", async (event, location: unknown) => {
		const url = getUnsplashDownloadLocation(location);
		const backend = getSearchBackend();
		if (!isTrustedRenderer(event) || !url || !backend) return false;
		try {
			return await reportDownload(backend, url);
		} catch {
			return false;
		}
	});
}
