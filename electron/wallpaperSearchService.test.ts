import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The Cloudflare Worker is plain JavaScript.
import { handleRequest } from "../services/wallpaper-search/src/worker.js";

const photo = {
	id: "ocean-id",
	description: "Ocean cliff",
	alt_description: null,
	urls: {
		raw: "https://images.unsplash.com/photo-ocean",
		thumb: "https://images.unsplash.com/t",
	},
	links: {
		html: "https://unsplash.com/photos/ocean-id",
		download_location: "https://api.unsplash.com/photos/ocean-id/download?ixid=x",
	},
	user: { name: "Artist", links: { html: "https://unsplash.com/@artist" }, email: "private" },
	exif: { make: "private" },
};

function memoryCache() {
	const entries = new Map<string, Response>();
	return {
		entries,
		match: vi.fn(async (key: string) => entries.get(key)?.clone()),
		put: vi.fn(async (key: string, response: Response) => {
			entries.set(key, response);
		}),
	};
}

let cache: ReturnType<typeof memoryCache>;
let upstream: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;
let allowed: boolean;
const pending: Promise<unknown>[] = [];
const auth = vi.fn(async (_url: string, _init: RequestInit) =>
	Response.json({ id: "free", is_anonymous: false }),
);
const env = {
	SUPABASE_URL: "https://auth.example.test",
	SUPABASE_PUBLISHABLE_KEY: "public-test",
	UNSPLASH_ACCESS_KEY: "secret-key",
	SEARCH_LIMITER: { limit: vi.fn(async () => ({ success: allowed })) },
};

async function call(path: string, init: RequestInit = {}, overrides: object = {}) {
	const response: Response = await handleRequest(
		new Request(`https://wallpapers.recordly.dev${path}`, {
			...init,
			headers: {
				"CF-Connecting-IP": "203.0.113.7",
				Authorization: "Bearer session",
				...init.headers,
			},
		}),
		{ ...env, ...overrides },
		{ waitUntil: (promise: Promise<unknown>) => pending.push(promise) },
		{
			fetch: (url: string, options: RequestInit) =>
				url === "https://auth.example.test/auth/v1/user"
					? auth(url, options)
					: upstream(url, options),
			cache,
		},
	);
	await Promise.all(pending.splice(0));
	return { status: response.status, body: await response.json(), response };
}

describe("wallpaper search worker", () => {
	beforeEach(() => {
		cache = memoryCache();
		auth.mockClear();
		upstream = vi.fn();
		allowed = true;
		env.SEARCH_LIMITER.limit.mockClear();
	});

	it("searches Unsplash with the server key and relays only the fields the app needs", async () => {
		upstream.mockResolvedValueOnce(Response.json({ results: [photo] }));
		const { status, body, response } = await call("/v1/photos?query=%20Ocean%20%20Cliff");
		expect(status).toBe(200);
		expect(body.photos).toEqual([
			{
				id: "ocean-id",
				description: "Ocean cliff",
				alt_description: null,
				urls: photo.urls,
				links: photo.links,
				user: { name: "Artist", links: { html: "https://unsplash.com/@artist" } },
			},
		]);
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
		const [url, init] = upstream.mock.calls[0];
		expect(new URL(url).searchParams.get("query")).toBe("ocean cliff");
		expect(new URL(url).searchParams.get("content_filter")).toBe("high");
		expect(init.headers).toMatchObject({ Authorization: "Client-ID secret-key" });
		expect(init.redirect).toBe("manual");
		expect(env.SEARCH_LIMITER.limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
	});

	it("answers repeat searches from the shared cache without spending quota", async () => {
		upstream.mockResolvedValueOnce(Response.json({ results: [photo] }));
		await call("/v1/photos?query=Ocean");
		allowed = false;
		const repeat = await call("/v1/photos?query=ocean");
		expect(repeat.status).toBe(200);
		expect(repeat.body.photos).toHaveLength(1);
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it("limits each IP address on requests that would reach Unsplash", async () => {
		allowed = false;
		expect(await call("/v1/photos?query=Lakes")).toMatchObject({
			status: 429,
			body: { status: "throttled" },
		});
		expect(upstream).not.toHaveBeenCalled();
	});

	it("stops calling Unsplash for everyone once the quota is spent", async () => {
		upstream.mockResolvedValueOnce(
			new Response("Rate Limit Exceeded", {
				status: 403,
				headers: { "X-Ratelimit-Remaining": "0" },
			}),
		);
		expect(await call("/v1/photos?query=Lakes")).toMatchObject({
			status: 429,
			body: { status: "rateLimited" },
		});
		expect(await call("/v1/photos")).toMatchObject({
			status: 429,
			body: { status: "rateLimited" },
		});
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it("treats other Unsplash failures as errors without blocking later searches", async () => {
		upstream
			.mockResolvedValueOnce(new Response("", { status: 401 }))
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(Response.json([photo]));
		expect((await call("/v1/photos?query=a")).body).toEqual({ status: "error" });
		expect((await call("/v1/photos?query=b")).body).toEqual({ status: "error" });
		const discover = await call("/v1/photos");
		expect(discover.body.photos).toHaveLength(1);
		expect(new URL(upstream.mock.calls[2][0]).pathname).toBe("/photos/random");
	});

	it("rejects bad input and reports a missing key", async () => {
		expect((await call("/v1/photos?query=%20")).status).toBe(400);
		expect((await call(`/v1/photos?query=${"a".repeat(151)}`)).status).toBe(400);
		expect((await call("/v1/photos", { method: "POST" })).status).toBe(404);
		expect((await call("/v1/anything")).status).toBe(404);
		expect(await call("/v1/photos?query=Lakes", {}, { UNSPLASH_ACCESS_KEY: "" })).toMatchObject(
			{ status: 503, body: { status: "unconfigured" } },
		);
		expect(upstream).not.toHaveBeenCalled();
	});

	it("throttles unsigned download reports separately from signed-in searches", async () => {
		const location = encodeURIComponent(photo.links.download_location);
		const fallback = { DOWNLOAD_LIMITER: { limit: vi.fn(async () => ({ success: false })) } };
		const unsigned = await call(
			`/v1/downloads?location=${location}`,
			{
				method: "POST",
				headers: { Authorization: "" },
			},
			fallback,
		);
		expect(unsigned.status).toBe(429);
		expect(fallback.DOWNLOAD_LIMITER.limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
		expect(env.SEARCH_LIMITER.limit).not.toHaveBeenCalled();
		expect(upstream).not.toHaveBeenCalled();
		upstream.mockResolvedValueOnce(Response.json([photo]));
		expect((await call("/v1/photos", {}, fallback)).status).toBe(200);
	});

	it("keeps manual searches and signed reports available when background and unsigned limits are full", async () => {
		const full = { limit: vi.fn(async () => ({ success: false })) };
		const limits = {
			FEED_LIMITER: full,
			REPORT_CLASS_LIMITER: {
				limit: vi.fn(async ({ key }: { key: string }) => ({
					success: key.startsWith("signed:"),
				})),
			},
		};
		expect((await call("/v1/photos", {}, limits)).status).toBe(429);
		expect((await call("/v1/photos?query=Sea&feed=1", {}, limits)).status).toBe(429);
		upstream.mockResolvedValueOnce(Response.json({ results: [photo] }));
		expect((await call("/v1/photos?query=Sea", {}, limits)).status).toBe(200);
		const url = "/v1/downloads?location=" + encodeURIComponent(photo.links.download_location);
		expect(
			(await call(url, { method: "POST", headers: { Authorization: "" } }, limits)).status,
		).toBe(429);
		upstream.mockResolvedValueOnce(Response.json({ url: photo.urls.raw }));
		expect((await call(url, { method: "POST" }, limits)).status).toBe(200);
		expect(upstream).toHaveBeenCalledTimes(2);
	});
	it("reserves the last known upstream requests for reporting downloads", async () => {
		upstream.mockResolvedValueOnce(
			Response.json({ results: [photo] }, { headers: { "X-Ratelimit-Remaining": "2" } }),
		);
		expect((await call("/v1/photos?query=Ocean")).status).toBe(200);
		expect((await call("/v1/photos")).status).toBe(429);
		allowed = false;
		const limit = vi.fn(async () => ({ success: true }));
		upstream.mockResolvedValueOnce(Response.json({ url: photo.urls.raw }));
		const result = await call(
			"/v1/downloads?location=" + encodeURIComponent(photo.links.download_location),
			{ method: "POST" },
			{ DOWNLOAD_LIMITER: { limit } },
		);
		expect(result.status).toBe(200);
		expect(limit).toHaveBeenCalledOnce();
		expect(upstream).toHaveBeenCalledTimes(2);
	});
	it("reports downloads only for Unsplash download locations", async () => {
		const location = encodeURIComponent(photo.links.download_location);
		for (const bad of [
			"https://api.unsplash.com/me",
			"https://evil.test/photos/ocean-id/download",
			"https://user:pass@api.unsplash.com/photos/ocean-id/download",
			"not a url",
		]) {
			const result = await call(`/v1/downloads?location=${encodeURIComponent(bad)}`, {
				method: "POST",
			});
			expect(result.status).toBe(400);
		}
		expect(upstream).not.toHaveBeenCalled();
		upstream.mockResolvedValueOnce(Response.json({ url: photo.urls.raw }));
		expect(await call(`/v1/downloads?location=${location}`, { method: "POST" })).toMatchObject({
			status: 200,
			body: { status: "ok", url: photo.urls.raw },
		});
		expect(upstream.mock.calls[0][0]).toBe(photo.links.download_location);
	});
});

it("checks free users and denies missing, expired and anonymous sessions even on cached searches", async () => {
	cache = memoryCache();
	upstream = vi.fn().mockResolvedValue(Response.json({ results: [photo] }));
	allowed = true;
	auth.mockClear();
	const path = "/v1/photos?query=ocean";
	expect((await call(path)).status).toBe(200);
	expect(auth).toHaveBeenCalledWith(
		"https://auth.example.test/auth/v1/user",
		expect.objectContaining({
			headers: { Authorization: "Bearer session", apikey: "public-test" },
			redirect: "manual",
		}),
	);
	expect((await call(path, { headers: { Authorization: "" } })).status).toBe(401);
	auth.mockResolvedValueOnce(new Response(null, { status: 401 }));
	expect((await call(path)).status).toBe(401);
	auth.mockResolvedValueOnce(Response.json({ id: "guest", is_anonymous: true }));
	expect((await call("/v1/photos")).status).toBe(401);
	auth.mockRejectedValueOnce(new Error("offline"));
	expect((await call(path)).status).toBe(503);
	expect((await call(path, {}, { SUPABASE_URL: "" })).status).toBe(503);
	expect(upstream).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(upstream.mock.calls)).not.toContain("Bearer session");
});
