# Recordly wallpaper search

A Cloudflare Worker between Recordly and the Unsplash API. Release builds of Recordly search
wallpapers here, so the Unsplash Access Key stays on the server instead of shipping in the app.

What it does:

- Keeps the key in a Worker secret.
- Requires a signed-in Recordly account for search and discovery, including cache hits. Free accounts qualify. The Worker checks the session with Supabase before contacting Unsplash. Download reporting remains available for existing projects.
- Reserves six of each IP’s 30 upstream requests per minute for download reports. Signed and unsigned callers can each use at most five of those six. The remaining 24 are for search and discovery, with automatic feeds capped at 22 so manual searches retain two slots. Cache hits do not count. When an upstream search reports three or fewer requests left, uncached queries pause for ten minutes to leave capacity for reports. Concurrent requests and other locations still share Unsplash’s hourly quota.
- Shares answers between all users through the Cache API: searches for an hour, random
  discovery photos for 10 minutes.
- Stops calling Unsplash for 10 minutes once the hourly quota is spent, and tells the app,
  which then shows its rate-limit message.
- Relays only the photo fields the app shows, and sends no CORS headers, so web pages can't use it.

## Endpoints

| Request | Purpose |
| --- | --- |
| `GET /v1/photos?query=…` | Search (up to 150 characters). Without `query`: random discovery photos. |
| `POST /v1/downloads?location=…` | Reports a download to Unsplash, as its guidelines require. Only `https://api.unsplash.com/photos/<id>/download` locations are accepted. |

Every reply is JSON with a `status`: `ok`, `throttled` (this IP is too fast, HTTP 429),
`rateLimited` (Unsplash quota spent, HTTP 429), `unconfigured` (no key, HTTP 503) or `error`.

## Deploy

The Cache API only works on a custom domain, so the Worker is routed to
`wallpapers.recordly.dev` in `wrangler.jsonc`. Change that line if you want another address.

```bash
cd services/wallpaper-search
npm install
npx wrangler login
npx wrangler secret put UNSPLASH_ACCESS_KEY
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npm run deploy
```

Then set the `RECORDLY_WALLPAPER_SEARCH_URL` repository variable (not secret) in GitHub to the
Worker's address, for example `https://wallpapers.recordly.dev`. Release builds read it.

Use the same Supabase project and public publishable key as the app. Never use a service-role key. Deploy the Worker with download URL responses before releasing clients that verify offline copies. Older clients ignore the extra response field.

An unsigned request should return HTTP 401. Check the signed-in path from Background → Web in the editor.

```bash
curl "https://wallpapers.recordly.dev/v1/photos?query=mountains"
```

## Local development

```bash
cp .dev.vars.example .dev.vars   # then set the Unsplash key and both Supabase values in .dev.vars
npm run dev
```

By default, `npm run dev` uses `https://wallpapers.recordly.dev` and leaves the Unsplash key
out of the app. To test the local Worker, set `RECORDLY_WALLPAPER_SEARCH_URL=http://127.0.0.1:8787`
in the app's `.env.local` and restart. To test Unsplash directly, explicitly set
`RECORDLY_WALLPAPER_SEARCH_URL=` and supply `RECORDLY_UNSPLASH_ACCESS_KEY` in that file.

Tests live in the app repo: `npx vitest run electron/wallpaperSearchService.test.ts`.
