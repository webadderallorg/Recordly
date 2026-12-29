import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testAppDocument, testAppPath } from "../../testing/rendererFixture";

const mocks = vi.hoisted(() => ({ handle: vi.fn(), openExternal: vi.fn(), systemFetch: vi.fn() }));
vi.mock("electron", () => ({
	app: { getAppPath: () => testAppPath },
	ipcMain: { handle: mocks.handle },
	net: { fetch: mocks.systemFetch },
	shell: { openExternal: mocks.openExternal },
}));

import { parseCloudBillingStatus } from "../../../src/types/cloudBilling";
import { parseStripeBillingUrl, registerCloudBillingHandlers } from "./cloudBilling";

const endpoint = "https://videos.recordly.dev/api/upload";
const input = { endpoint, token: "signed-access-token", action: "status" };
const free = {
	billing: {
		plan: "free",
		subscriptionStatus: null,
		currentPeriodEnd: null,
		cancelAtPeriodEnd: false,
		checkoutAvailable: false,
		portalAvailable: false,
		checkoutIntervals: [],
		prices: [],
	},
	usage: {
		recordings: 5,
		recordingLimit: 5,
		maxRecordingBytes: 1_000_000_000,
		storageBytes: 40,
		storageLimitBytes: 100_000_000_000,
	},
};
type Frame = { url: string };
let sender: EventEmitter & { id: number; isDestroyed: () => boolean; mainFrame: Frame };
let handler: (
	event: { sender: typeof sender; senderFrame?: Frame },
	input: unknown,
) => Promise<unknown>;
const verifyDesktop = vi.fn(async () => true);
const offer = { ...free, billing: { ...free.billing, desktopOffer: "usd69-v1" } };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
	vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", endpoint);
	vi.stubEnv("VITE_SUPABASE_URL", "https://kgmqmaivltdolfzjrjjs.supabase.co");
	mocks.handle.mockReset();
	mocks.systemFetch.mockReset().mockRejectedValue(new TypeError("offline"));
	mocks.openExternal.mockReset().mockResolvedValue(undefined);
	sender = Object.assign(new EventEmitter(), {
		id: 42,
		isDestroyed: () => false,
		mainFrame: { url: `${testAppDocument}?windowType=editor` },
	});
	fetchMock = vi.fn().mockResolvedValue(Response.json(free));
	vi.stubGlobal("fetch", fetchMock);
	verifyDesktop.mockReset();
	registerCloudBillingHandlers(verifyDesktop);
	handler = mocks.handle.mock.calls.find(([channel]) => channel === "cloud-billing")![1];
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
const call = (request: unknown = input) =>
	handler({ sender, senderFrame: sender.mainFrame }, request);

it("loads public verified pricing without sending an account token or opening a browser", async () => {
	const catalog = {
		prices: [{ interval: "monthly", unitAmount: 1500, currency: "usd" }],
		limits: {
			freeRecordingLimit: 5,
			freeMaxRecordingBytes: 1_000_000_000,
			plusMaxRecordingBytes: 10_000_000_000,
			storageLimitBytes: 100_000_000_000,
		},
	};
	fetchMock.mockResolvedValue(Response.json(catalog));
	expect(await call({ endpoint, action: "catalog" })).toEqual({ success: true, ...catalog });
	expect(String(fetchMock.mock.calls[0][0])).toBe(
		"https://videos.recordly.dev/api/billing/catalog",
	);
	expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("authorization");
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("cancels account requests without interrupting the public price load", async () => {
	const signals = new Map<string, AbortSignal>();
	let finish!: (response: Response) => void;
	const catalogResponse = new Promise<Response>((resolve) => {
		finish = resolve;
	});
	fetchMock.mockImplementation((url: URL, { signal }: { signal: AbortSignal }) => {
		signals.set(url.pathname, signal);
		return catalogResponse.then((response) => response.clone());
	});
	const catalog = call({ endpoint, action: "catalog" });
	const status = call();
	const cancel = mocks.handle.mock.calls.find(
		([channel]) => channel === "cloud-billing-cancel",
	)![1];
	expect(cancel({ sender, senderFrame: sender.mainFrame })).toEqual({ success: true });
	expect(signals.get("/api/billing")?.aborted).toBe(true);
	expect(signals.get("/api/billing/catalog")?.aborted).toBe(false);
	finish(
		Response.json({
			prices: [],
			limits: {
				freeRecordingLimit: 5,
				freeMaxRecordingBytes: 1_000_000_000,
				plusMaxRecordingBytes: 10_000_000_000,
				storageLimitBytes: 100_000_000_000,
			},
		}),
	);
	await expect(catalog).resolves.toMatchObject({ success: true });
	await expect(status).resolves.toMatchObject({ success: false });
});

describe("trusted Stripe links", () => {
	it("accepts Stripe checkout and portal sessions", () => {
		expect(
			parseStripeBillingUrl(
				"https://checkout.stripe.com/c/pay/cs_test_example#token",
				"checkout",
			),
		).toContain("checkout.stripe.com/c/pay/");
		expect(
			parseStripeBillingUrl("https://billing.stripe.com/p/session/example", "portal"),
		).toContain("billing.stripe.com/p/session/");
		expect(
			parseStripeBillingUrl(
				"https://billing.stripe.com/p/session?secret=test_session",
				"portal",
			),
		).toBe("https://billing.stripe.com/p/session?secret=test_session");
	});
	it.each([
		"https://billing.stripe.com/p/session",
		"https://billing.stripe.com/p/session?secret=",
		"https://billing.stripe.com/p/session-other?secret=test_session",
		"https://billing.stripe.com.evil.test/p/session?secret=test_session",
		"https://user@billing.stripe.com/p/session?secret=test_session",
	])("rejects invalid query-style portal sessions %s", (url) => {
		expect(() => parseStripeBillingUrl(url, "portal")).toThrow();
	});
	it.each([
		"http://checkout.stripe.com/c/pay/session",
		"https://checkout.stripe.com.evil.test/c/pay/session",
		"https://checkout.stripe.com@evil.test/c/pay/session",
		"https://evil:pass@checkout.stripe.com/c/pay/session",
		"https://checkout.stripe.com:444/c/pay/session",
		"https://checkout.stripe.com/redirect?url=https://evil.test",
		"https://checkout.stripe.com.evil.test/g/pay/cs_test_example",
		"http://checkout.stripe.com/g/pay/cs_test_example",
		"https://user@checkout.stripe.com/g/pay/cs_test_example",
		"https://checkout.stripe.com:444/g/pay/cs_test_example",
		"https://checkout.stripe.com/g/pay-other/cs_test_example",
		"https://checkout.stripe.com/g/pay/cs_test_example\n",
		"https://billing.stripe.com/p/session/example",
		"javascript:alert(1)",
		"https://checkout.stripe.com/c/pay/session\n",
	])("rejects untrusted or wrong-action links %s", (url) => {
		expect(() => parseStripeBillingUrl(url, "checkout")).toThrow();
	});
});

it("fetches verified status without opening a browser or forwarding client plan claims", async () => {
	expect(await call({ ...input, plan: "pro", customer: "victim" })).toEqual({
		success: true,
		...free,
	});
	const [url, options] = fetchMock.mock.calls[0];
	expect(String(url)).toBe("https://videos.recordly.dev/api/billing");
	expect(options).toMatchObject({
		method: "GET",
		redirect: "error",
		headers: { authorization: "Bearer signed-access-token" },
	});
	expect(options.body).toBeUndefined();
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it.each([
	null,
	[],
	{ ...input, endpoint: "https://evil.test/api/upload" },
	{ ...input, token: "" },
	{ ...input, token: "token\r\nX: value" },
	{ ...input, token: "a".repeat(8193) },
	{ ...input, action: "grant-pro" },
	{ ...input, action: "checkout", interval: "price_fake" },
])("rejects invalid request before networking %j", async (request) => {
	expect(await call(request)).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
	"c",
	"g",
])("opens a validated /%s/pay/ checkout session and sends server-selected plan interval", async (route) => {
	const checkoutUrl = `https://checkout.stripe.com/${route}/pay/cs_test_example#token`;
	fetchMock.mockResolvedValue(Response.json({ url: checkoutUrl }));
	expect(
		await call({
			...input,
			action: "checkout",
			interval: "monthly",
			price: "price_client",
			return_url: "https://evil.test",
		}),
	).toEqual({ success: true });
	expect(fetchMock.mock.calls[0][1].body).toBe('{"interval":"monthly"}');
	expect(mocks.openExternal).toHaveBeenCalledWith(checkoutUrl);
});

it("portal requests cannot choose another customer's ID", async () => {
	fetchMock.mockResolvedValue(
		Response.json({ url: "https://billing.stripe.com/p/session/example" }),
	);
	expect(await call({ ...input, action: "portal", customer: "victim" })).toEqual({
		success: true,
	});
	expect(fetchMock.mock.calls[0][1].body).toBe("{}");
});

it("rejects a forged unlimited free plan, malformed response or unsafe payment link", async () => {
	for (const data of [
		{ ...free, usage: { ...free.usage, recordingLimit: null } },
		{ url: "https://evil.test" },
		null,
	]) {
		fetchMock.mockResolvedValueOnce(Response.json(data));
		expect(
			await call({ ...input, action: data && "url" in data ? "portal" : "status" }),
		).toMatchObject({ success: false });
	}
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("bounds streaming responses before opening any payment page", async () => {
	let canceled = false;
	fetchMock.mockResolvedValue(
		new Response(
			new ReadableStream({
				pull(controller) {
					controller.enqueue(new Uint8Array(33000));
				},
				cancel() {
					canceled = true;
				},
			}),
		),
	);
	expect(await call()).toMatchObject({ success: false });
	expect(canceled).toBe(true);
});

it("prevents concurrent mutation clicks while allowing status refresh and subsequent retry", async () => {
	let release!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				release = resolve;
			}),
	);
	const mutation = { ...input, action: "checkout", interval: "monthly" };
	const pending = call(mutation);
	expect(await call(mutation)).toMatchObject({
		success: false,
		error: expect.stringContaining("in progress"),
	});
	expect(await call()).toMatchObject({ success: true });
	release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }));
	expect(await pending).toEqual({ success: true });
	fetchMock.mockResolvedValue(
		Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }),
	);
	expect(await call(mutation)).toEqual({ success: true });
	expect(sender.listenerCount("destroyed")).toBe(0);
});

it("does not open checkout after the requesting window is destroyed", async () => {
	let release!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				release = resolve;
			}),
	);
	const pending = call({ ...input, action: "checkout", interval: "monthly" });
	sender.emit("destroyed");
	release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }));
	expect(await pending).toMatchObject({ success: false });
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("does not expose upstream secrets or raw network errors", async () => {
	fetchMock.mockResolvedValueOnce(
		Response.json({ error: "secret-key-diagnostic" }, { status: 503 }),
	);
	expect(JSON.stringify(await call())).not.toContain("secret-key");
	fetchMock.mockRejectedValueOnce(new Error("signed-access-token internal details"));
	expect(JSON.stringify(await call())).not.toContain("signed-access-token");
});

it("cancels only the requesting window and never opens its pending checkout", async () => {
	let release!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				release = resolve;
			}),
	);
	const pending = call({ ...input, action: "checkout", interval: "monthly" });
	const cancel = mocks.handle.mock.calls.find(
		([channel]) => channel === "cloud-billing-cancel",
	)![1];
	expect(
		cancel({ sender: { id: 999, mainFrame: sender.mainFrame }, senderFrame: sender.mainFrame }),
	).toEqual({ success: true });
	expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
	expect(cancel({ sender, senderFrame: sender.mainFrame })).toEqual({ success: true });
	expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
	release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }));
	expect(await pending).toMatchObject({ success: false });
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("does not open a previous account's checkout after a new token checks its plan", async () => {
	let release!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				release = resolve;
			}),
	);
	const pending = call({ ...input, action: "checkout", interval: "monthly" });
	expect(await call({ ...input, token: "new-account-token" })).toMatchObject({ success: true });
	release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }));
	expect(await pending).toMatchObject({ success: false });
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("rejects foreign main frames and embedded frames before billing networking", async () => {
	const valid = sender.mainFrame;
	for (const frame of [undefined, { ...valid }, { url: "https://foreign.test/" }]) {
		if (frame?.url === "https://foreign.test/") sender.mainFrame = frame;
		expect(await handler({ sender, senderFrame: frame }, input)).toMatchObject({
			success: false,
		});
	}
	expect(fetchMock).not.toHaveBeenCalled();
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("shows an unfinished Plus checkout as a free account that can reach the billing portal", async () => {
	const incomplete = {
		billing: {
			...free.billing,
			plan: "pro",
			subscriptionStatus: "incomplete",
			portalAvailable: true,
		},
		usage: { ...free.usage, recordingLimit: null, storageLimitBytes: null },
	};
	fetchMock.mockResolvedValue(Response.json(incomplete));
	const result = await call();
	expect(result).toMatchObject({
		success: true,
		billing: { plan: "free", subscriptionStatus: "incomplete", portalAvailable: true },
		usage: { recordingLimit: 0, storageLimitBytes: null },
	});
	// The renderer validates the bridge result again; that second parse must agree.
	expect(parseCloudBillingStatus(result)).toMatchObject({
		billing: { plan: "free" },
		usage: { recordingLimit: 0 },
	});
});

it("names the failing billing step without reflecting provider details", async () => {
	fetchMock.mockResolvedValueOnce(
		Response.json({ error: "secret-key-diagnostic" }, { status: 500 }),
	);
	expect(await call()).toMatchObject({
		success: false,
		error: expect.stringContaining("HTTP 500"),
	});
	fetchMock.mockRejectedValueOnce(new TypeError("fetch failed signed-access-token"));
	const offline = await call();
	expect(offline).toMatchObject({ error: expect.stringContaining("Could not reach") });
	expect(JSON.stringify(offline)).not.toContain("signed-access-token");
	fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
	expect(await call()).toMatchObject({ error: expect.stringContaining("too long") });
	fetchMock.mockResolvedValueOnce(Response.json({ billing: { plan: "enterprise" } }));
	expect(await call()).toMatchObject({
		error: expect.stringContaining("could not read the billing response"),
	});
});

it("opens a one-time session only for the selected desktop quote", async () => {
	const purchase = { ...input, action: "desktop", account: "buyer", devices: 3, total: 12834 };
	for (const altered of [{ devices: 0 }, { devices: 11 }, { total: 6900 }])
		expect(await call({ ...purchase, ...altered })).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
	const url = "https://checkout.stripe.com/c/pay/cs_test_desktop";
	fetchMock
		.mockResolvedValueOnce(Response.json(offer))
		.mockResolvedValueOnce(Response.json({ url }));
	expect(await call(purchase)).toEqual({ success: true });
	expect(verifyDesktop).toHaveBeenCalledWith("buyer", input.token, expect.any(AbortSignal));
	const [target, options] = fetchMock.mock.calls[1];
	expect(target.pathname).toBe("/api/billing/desktop/checkout");
	expect(JSON.parse(options.body)).toEqual({ devices: 3, total: 12834 });
	expect(mocks.openExternal).toHaveBeenCalledWith(url);
});

it("recovers a failed status read through the system proxy within the original deadline", async () => {
	fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
	mocks.systemFetch.mockResolvedValueOnce(Response.json(free));
	expect(await call()).toMatchObject({ success: true });
	expect(mocks.systemFetch).toHaveBeenCalledExactlyOnceWith(
		"https://videos.recordly.dev/api/billing",
		expect.objectContaining({
			method: "GET",
			redirect: "error",
			credentials: "omit",
			signal: fetchMock.mock.calls[0][1].signal,
			headers: expect.objectContaining({ authorization: "Bearer signed-access-token" }),
		}),
	);
});

it("never replays billing mutations or HTTP rejections through the system proxy", async () => {
	fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
	await call({ ...input, action: "checkout", interval: "monthly" });
	fetchMock
		.mockResolvedValueOnce(Response.json(offer))
		.mockRejectedValueOnce(new TypeError("fetch failed"));
	await call({ ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 });
	expect(fetchMock).toHaveBeenCalledTimes(3);
	fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
	await call();
	expect(mocks.systemFetch).not.toHaveBeenCalled();
});

it("requires both a current desktop offer and verified installation before posting", async () => {
	const request = { ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 };
	expect(await call(request)).toMatchObject({ success: false });
	expect(verifyDesktop).not.toHaveBeenCalled();
	fetchMock.mockResolvedValueOnce(Response.json(offer));
	verifyDesktop.mockResolvedValueOnce(false);
	expect(await call(request)).toMatchObject({ success: false });
	expect(fetchMock.mock.calls.map(([, options]) => options.method)).toEqual(["GET", "GET"]);
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("blocks development checkout and abandons verification when the owner closes", async () => {
	const request = { ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 };
	expect(await call({ ...request, endpoint: "http://localhost:8787/api/upload" })).toMatchObject({
		success: false,
	});
	expect(fetchMock).not.toHaveBeenCalled();
	fetchMock.mockResolvedValueOnce(Response.json(offer));
	verifyDesktop.mockImplementationOnce(async () => {
		sender.emit("destroyed");
		return true;
	});
	expect(await call(request)).toMatchObject({ success: false });
	expect(fetchMock).toHaveBeenCalledOnce();
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("cancels an in-flight installation check before the next account checks out", async () => {
	const started = Promise.withResolvers<void>();
	fetchMock.mockResolvedValueOnce(Response.json(offer));
	verifyDesktop.mockImplementationOnce(
		(...args: unknown[]) =>
			new Promise<boolean>((resolve) => {
				const signal = args[2] as AbortSignal;
				signal.addEventListener("abort", () => resolve(false), { once: true });
				started.resolve();
			}),
	);
	const pending = call({
		...input,
		action: "desktop",
		account: "buyer",
		devices: 1,
		total: 6900,
	});
	await started.promise;
	const cancel = mocks.handle.mock.calls.find(([name]) => name === "cloud-billing-cancel")![1];
	cancel({ sender, senderFrame: sender.mainFrame });
	expect(await pending).toMatchObject({ success: false });
	fetchMock.mockResolvedValueOnce(
		Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_next" }),
	);
	expect(
		await call({ ...input, token: "next", action: "checkout", interval: "monthly" }),
	).toEqual({ success: true });
	expect(mocks.openExternal).toHaveBeenCalledOnce();
});

it.each([
	["VITE_SUPABASE_URL", "https://other.supabase.co"],
	["VITE_CLOUD_SHARE_ENDPOINT", "http://localhost:8787/api/upload"],
])("rejects a nonproduction %s before sending credentials", async (key, value) => {
	vi.stubEnv(key, value);
	expect(
		await call({ ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 }),
	).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
	expect(verifyDesktop).not.toHaveBeenCalled();
});

it.each([
	"https://kgmqmaivltdolfzjrjjs.supabase.co:443/",
	"https://recordly.supabase.co:443/",
])("recognizes the production Supabase URL %s with an explicit default port", async (url) => {
	vi.stubEnv("VITE_SUPABASE_URL", url);
	vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", "https://videos.recordly.dev:443/api/upload");
	fetchMock.mockResolvedValueOnce(Response.json(offer));
	verifyDesktop.mockResolvedValueOnce(false);
	await call({ ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 });
	expect(verifyDesktop).toHaveBeenCalledOnce();
});

it("keeps the control arm subscription-only even with a stale Desktop offer", async () => {
	fetchMock.mockResolvedValue(
		Response.json({ ...offer, billing: { ...offer.billing, desktopVariant: "plus-only" } }),
	);
	const result = await call();
	expect(result).toMatchObject({ success: true, billing: { desktopVariant: "plus-only" } });
	expect(result).not.toHaveProperty("billing.desktopOffer");
});

it("posts a pricing view without opening a payment URL or trusting a supplied account", async () => {
	const view = {
		...input,
		action: "pricing-view",
		variant: "desktop",
		surface: "preview",
		account: "other",
	};
	expect(await call({ ...view, variant: "unknown" })).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
	fetchMock.mockResolvedValue(
		Response.json({ success: true, url: "https://checkout.stripe.com/c/pay/x" }),
	);
	expect(await call(view)).toEqual({ success: true });
	const [url, options] = fetchMock.mock.calls[0];
	expect(String(url)).toBe("https://videos.recordly.dev/api/billing/pricing-view");
	expect(options.method).toBe("POST");
	expect(JSON.parse(options.body)).toEqual({ variant: "desktop", surface: "preview" });
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("pins Desktop billing to the selected production origin during the domain migration", async () => {
	const apex = "https://recordly.dev/api/upload";
	const buy = { ...input, action: "desktop", account: "buyer", devices: 1, total: 6900 };
	expect(await call({ ...buy, endpoint: apex })).toMatchObject({ success: false });
	vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", apex);
	expect(await call(buy)).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
	fetchMock.mockResolvedValueOnce(Response.json(offer));
	verifyDesktop.mockResolvedValueOnce(false);
	await call({ ...buy, endpoint: apex });
	expect(String(fetchMock.mock.calls[0][0])).toBe("https://recordly.dev/api/billing");
	expect(verifyDesktop).toHaveBeenCalledOnce();
});

it.each([
	["usd59-v2", 5900],
	["usd79-v2", 7900],
	["usd99-v2", 9900],
])("rechecks %s before posting the assigned amount", async (variant, total) => {
	const status = {
		...free,
		billing: { ...free.billing, desktopVariant: variant, desktopOffer: variant },
	};
	const purchase = { ...input, action: "desktop", account: "buyer", devices: 1, total };
	const url = "https://checkout.stripe.com/c/pay/cs_test_assigned";
	fetchMock
		.mockResolvedValueOnce(Response.json(status))
		.mockResolvedValueOnce(Response.json(status))
		.mockResolvedValueOnce(Response.json({ url }));
	expect(await call({ ...purchase, total: total === 5900 ? 7900 : 5900 })).toMatchObject({
		success: false,
	});
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(await call(purchase)).toEqual({ success: true });
	expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ devices: 1, total });
});

it("checks the paid order and validates allocation before returning gift links", async () => {
	const order = "b".repeat(32);
	const request = { ...input, account: "buyer", order, action: "purchase" };
	const purchase = { id: order, created: 1797470000, devices: 3, remaining: 2 };
	fetchMock
		.mockResolvedValueOnce(Response.json({ purchase: { ...purchase, id: "c".repeat(32) } }))
		.mockResolvedValueOnce(Response.json({ purchase }));
	expect((await call(request)).success).toBe(false);
	expect(await call(request)).toEqual({ success: true, purchase });
	const allocation = { ...request, action: "allocate", remaining: 2, keep: 1 };
	expect((await call({ ...allocation, keep: 3 })).success).toBe(false);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	const snapshot = (link: string) => ({
		total: 2,
		installations: [],
		orders: [{ id: order, created: purchase.created, devices: 3, links: [link] }],
	});
	const inventory = snapshot("https://recordly.dev/library?desktop=1#gift=" + "a".repeat(64));
	fetchMock
		.mockResolvedValueOnce(Response.json(inventory))
		.mockResolvedValueOnce(Response.json(snapshot("https://example.org/")));
	expect(await call(allocation)).toEqual({ success: true, inventory });
	const [url, options] = fetchMock.mock.calls[2];
	expect(url.pathname).toBe("/api/billing/desktop/license");
	expect(JSON.parse(options.body)).toEqual({
		action: "allocate",
		expectedAccount: "buyer",
		order,
		remaining: 2,
		keep: 1,
	});
	expect((await call({ ...request, action: "devices" })).success).toBe(false);
	expect(mocks.openExternal).not.toHaveBeenCalled();
});

it("checks the exact experiment revision before checkout and forwards it on views", async () => {
	const experiment = "flex:rollout:0123456789abcdef";
	const variant = "usd4999-v4";
	const status = {
		...free,
		billing: {
			...free.billing,
			desktopVariant: variant,
			desktopOffer: variant,
			desktopExperiment: experiment,
		},
	};
	const purchase = {
		...input,
		action: "desktop",
		account: "buyer",
		devices: 1,
		total: 4999,
		experiment,
	};
	const view = { ...input, action: "pricing-view", variant, experiment, surface: "checkout" };
	expect(await call({ ...view, experiment: "oops" })).toMatchObject({ success: false });
	expect(fetchMock).not.toHaveBeenCalled();
	fetchMock
		.mockResolvedValueOnce(Response.json({ success: true }))
		.mockResolvedValueOnce(Response.json(status))
		.mockResolvedValueOnce(Response.json(status))
		.mockResolvedValueOnce(
			Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_assigned" }),
		);
	expect(await call(view)).toEqual({ success: true });
	expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
		variant,
		experiment,
		surface: "checkout",
	});
	expect(await call({ ...purchase, experiment: "flex:rollout:1111111111111111" })).toMatchObject({
		success: false,
	});
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(await call(purchase)).toEqual({ success: true });
	expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual({
		devices: 1,
		total: 4999,
		experiment,
	});
});
