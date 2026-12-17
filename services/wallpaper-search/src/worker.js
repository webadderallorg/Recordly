// Recordly wallpaper search: keeps the Unsplash Access Key off users' machines,
// limits each IP address, and shares answers between everyone through the Cache API.

const UNSPLASH_ORIGIN = "https://api.unsplash.com";
const RESULT_LIMIT = 30;
const MAX_QUERY_LENGTH = 150;
const SEARCH_TTL_SECONDS = 60 * 60;
const DISCOVER_TTL_SECONDS = 10 * 60;
const QUOTA_COOLDOWN_SECONDS = 10 * 60;
const UPSTREAM_TIMEOUT_MS = 10_000;
// Cache keys only; this host is never contacted.
const CACHE_ORIGIN = "https://wallpaper-search.cache";
const REPORT_RESERVE_KEY = `${CACHE_ORIGIN}/reserve-downloads`;
const QUOTA_KEY = `${CACHE_ORIGIN}/quota-spent`;
const DOWNLOAD_PATH = /^\/photos\/[A-Za-z0-9_-]+\/download$/;

function reply(status, body, headers = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			...headers,
		},
	});
}

function normalizeQuery(value) {
	return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

// Unsplash spends a request on every answer and says so in X-Ratelimit-Remaining.
function quotaSpent(response) {
	const remaining = response.headers.get("x-ratelimit-remaining");
	return (
		response.status === 429 ||
		(response.status === 403 && remaining === "0") ||
		(response.ok && remaining === "0")
	);
}

function upstreamFailure(response) {
	return quotaSpent(response)
		? reply(429, { status: "rateLimited" })
		: reply(502, { status: "error" });
}

// Only the fields the app shows, so the worker never relays more than it needs.
function trimPhoto(photo) {
	if (!photo || typeof photo !== "object") return null;
	return {
		id: photo.id,
		description: photo.description,
		alt_description: photo.alt_description,
		premium: photo.premium,
		plus: photo.plus,
		urls: { raw: photo.urls?.raw, thumb: photo.urls?.thumb },
		links: { html: photo.links?.html, download_location: photo.links?.download_location },
		user: { name: photo.user?.name, links: { html: photo.user?.links?.html } },
	};
}

async function limited(limiter, ip) {
	if (!limiter) return false;
	const { success } = await limiter.limit({ key: ip });
	return !success;
}

// Verify even cache hits. The session goes only to the configured auth server.
async function verifySession(request, env, fetchUser) {
	const authorization = request.headers.get("Authorization");
	if (!authorization || authorization.length > 16400 || !/^Bearer [^\s]+$/.test(authorization))
		return reply(401, { status: "unauthorized" });
	const key = env.SUPABASE_PUBLISHABLE_KEY?.trim();
	if (!key || !env.SUPABASE_URL) return reply(503, { status: "unconfigured" });
	try {
		const url = new URL("/auth/v1/user", env.SUPABASE_URL);
		if (url.protocol !== "https:" || url.username || url.password)
			return reply(503, { status: "unconfigured" });
		const response = await fetchUser(url.href, {
			headers: { Authorization: authorization, apikey: key },
			redirect: "manual",
			signal: AbortSignal.timeout(5000),
		});
		if (response.status === 401 || response.status === 403)
			return reply(401, { status: "unauthorized" });
		if (!response.ok) return reply(503, { status: "error" });
		const user = await response.json();
		if (!user?.id || user.is_anonymous !== false) return reply(401, { status: "unauthorized" });
		return null;
	} catch {
		return reply(503, { status: "error" });
	}
}

export async function handleRequest(request, env, ctx, deps) {
	const url = new URL(request.url);
	const key = env.UNSPLASH_ACCESS_KEY?.trim();
	const ip = request.headers.get("CF-Connecting-IP") || "unknown";
	const later = (promise) => ctx?.waitUntil?.(promise.catch(() => undefined));
	const unsplash = (target) =>
		deps.fetch(target.href, {
			headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" },
			// Workers reject redirect: "error"; with "manual" a redirect is just a failed answer.
			redirect: "manual",
			signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
		});
	const markQuotaSpent = (cacheKey = QUOTA_KEY) =>
		later(
			deps.cache.put(
				cacheKey,
				new Response("1", {
					headers: { "Cache-Control": `max-age=${QUOTA_COOLDOWN_SECONDS}` },
				}),
			),
		);

	if (url.pathname === "/v1/photos" && request.method === "GET") {
		const raw = url.searchParams.get("query");
		const discover = raw === null;
		const query = discover ? "" : normalizeQuery(raw);
		if (!discover && (!query || raw.length > MAX_QUERY_LENGTH)) {
			return reply(400, { status: "error" });
		}
		const denied = await verifySession(request, env, deps.fetch);
		if (denied) return denied;
		const cacheKey = `${CACHE_ORIGIN}/photos?${discover ? "discover" : `q=${encodeURIComponent(query)}`}`;
		const cached = await deps.cache.match(cacheKey);
		if (cached) return reply(200, await cached.json());
		if (!key) return reply(503, { status: "unconfigured" });
		if (await deps.cache.match(QUOTA_KEY)) return reply(429, { status: "rateLimited" });
		if (await deps.cache.match(REPORT_RESERVE_KEY)) return reply(429, { status: "throttled" });
		const feed = discover || url.searchParams.get("feed") === "1";
		if (feed && (await limited(env.FEED_LIMITER, ip)))
			return reply(429, { status: "throttled" });
		if (await limited(env.SEARCH_LIMITER, ip)) return reply(429, { status: "throttled" });

		const target = new URL(discover ? "/photos/random" : "/search/photos", UNSPLASH_ORIGIN);
		target.search = new URLSearchParams({
			orientation: "landscape",
			content_filter: "high",
			...(discover
				? { count: String(RESULT_LIMIT) }
				: { query, per_page: String(RESULT_LIMIT) }),
		}).toString();
		let response;
		try {
			response = await unsplash(target);
		} catch {
			return reply(502, { status: "error" });
		}
		if (quotaSpent(response)) markQuotaSpent();
		else if (
			response.ok &&
			Number(response.headers.get("x-ratelimit-remaining") ?? Infinity) <= 3
		)
			markQuotaSpent(REPORT_RESERVE_KEY);
		if (!response.ok) return upstreamFailure(response);
		const payload = await response.json().catch(() => null);
		const results = discover ? payload : payload?.results;
		if (!Array.isArray(results)) return reply(502, { status: "error" });
		const body = {
			status: "ok",
			photos: results.slice(0, RESULT_LIMIT).map(trimPhoto).filter(Boolean),
		};
		later(
			deps.cache.put(
				cacheKey,
				new Response(JSON.stringify(body), {
					headers: {
						"Content-Type": "application/json",
						"Cache-Control": `max-age=${discover ? DISCOVER_TTL_SECONDS : SEARCH_TTL_SECONDS}`,
					},
				}),
			),
		);
		return reply(200, body);
	}

	// Unsplash requires reporting each download; the app asks here when a wallpaper is used.
	if (url.pathname === "/v1/downloads" && request.method === "POST") {
		let location;
		try {
			location = new URL(url.searchParams.get("location") || "");
		} catch {
			return reply(400, { status: "error" });
		}
		if (
			location.origin !== UNSPLASH_ORIGIN ||
			location.username ||
			location.password ||
			!DOWNLOAD_PATH.test(location.pathname)
		) {
			return reply(400, { status: "error" });
		}
		// Reserve a separate share of the per-IP budget for mandatory reports.
		// Older deployments without the binding still enforce the shared limit.
		if (request.headers.get("Authorization")) {
			const denied = await verifySession(request, env, deps.fetch);
			if (denied) return denied;
		}
		if (!key) return reply(503, { status: "unconfigured" });
		if (await deps.cache.match(QUOTA_KEY)) return reply(429, { status: "rateLimited" });
		const limiter = env.DOWNLOAD_LIMITER ?? env.SEARCH_LIMITER;
		const caller = request.headers.get("Authorization") ? "signed" : "unsigned";
		if (await limited(env.REPORT_CLASS_LIMITER, caller + ":" + ip))
			return reply(429, { status: "throttled" });
		if (await limited(limiter, ip)) return reply(429, { status: "throttled" });
		let response;
		try {
			response = await unsplash(location);
		} catch {
			return reply(502, { status: "error" });
		}
		if (quotaSpent(response)) markQuotaSpent();
		if (!response.ok) return upstreamFailure(response);
		const payload = await response.json().catch(() => null);
		// Electron compares the CDN path with the requested photo before saving.
		return reply(200, { status: "ok", url: payload?.url });
	}

	return reply(404, { status: "error" });
}

export default {
	fetch(request, env, ctx) {
		return handleRequest(request, env, ctx, {
			fetch: (input, init) => fetch(input, init),
			cache: caches.default,
		});
	},
};
