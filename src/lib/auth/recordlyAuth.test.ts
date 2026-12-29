import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { translate } from "@/i18n/runtime";

const verifyOtp = vi.hoisted(() => vi.fn());
const getUser = vi.hoisted(() => vi.fn());
const emailOtp = vi.hoisted(() =>
	vi.fn(async (_options: unknown): Promise<{ error: Error | null }> => ({ error: null })),
);
const exchange = vi.hoisted(() =>
	vi.fn(async (_code: string, _options?: { flowId: string }) => ({ error: null })),
);
const updateUser = vi.hoisted(() => vi.fn(async (_update: unknown) => ({ error: null })));
const password = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const clientConfiguration = vi.hoisted(() => vi.fn());
const oauth = vi.hoisted(() =>
	vi.fn(async (_options: unknown) => ({
		data: { url: "https://auth.example.test/oauth" },
		error: null,
	})),
);
vi.mock("@supabase/supabase-js", () => ({
	createClient: (...args: unknown[]) => {
		clientConfiguration(...args);
		return {
			auth: {
				exchangeCodeForSession: exchange,
				signInWithOAuth: oauth,
				signInWithOtp: emailOtp,
				verifyOtp,
				getUser,
				signInWithPassword: password,
				getSession,
				signOut,
				updateUser,
			},
		};
	},
}));
beforeEach(() => {
	vi.resetModules();
	exchange.mockClear();
	oauth.mockClear();
	emailOtp.mockClear();
	verifyOtp.mockReset();
	getUser.mockReset();
	password.mockReset();
	getSession.mockReset();
	signOut.mockClear();
	updateUser.mockClear();
	clientConfiguration.mockClear();
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key");
	// Generic Node cases model no browser APIs. Node versions expose different
	// Navigator/Web Storage subsets; desktop fixtures supply their own below.
	vi.stubGlobal("navigator", {});
	vi.stubGlobal("localStorage", undefined);
});

it("sends former demo credentials to Supabase even during development", async () => {
	vi.stubEnv("DEV", true);
	password.mockResolvedValue({
		data: { user: null },
		error: new Error("Invalid login credentials"),
	});
	const { signInWithEmail } = await import("./recordlyAuth");
	await expect(signInWithEmail("test@email.com", "1234")).rejects.toThrow(
		"Invalid login credentials",
	);
	expect(password).toHaveBeenCalledExactlyOnceWith({ email: "test@email.com", password: "1234" });
});

for (const [description, session, error, expected] of [
	["signed-in user", { user: { id: "user", is_anonymous: false } }, null, true],
	["missing session", null, null, false],
	["anonymous user", { user: { id: "guest", is_anonymous: true } }, null, false],
	["session error", null, new Error("Session expired"), false],
] as const) {
	it(`requires a Supabase session: ${description}`, async () => {
		getSession.mockResolvedValue({ data: { session }, error });
		const { hasRecordlySession } = await import("./recordlyAuth");
		await expect(hasRecordlySession()).resolves.toBe(expected);
	});
}

it("does not permit recording when Supabase is unconfigured", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "");
	const { hasRecordlySession } = await import("./recordlyAuth");
	await expect(hasRecordlySession()).resolves.toBe(false);
	expect(getSession).not.toHaveBeenCalled();
});

it.each(["local", "global"] as const)("signs out with %s scope through Supabase", async (scope) => {
	const { signOutRecordly } = await import("./recordlyAuth");
	if (scope === "local") await signOutRecordly();
	else await signOutRecordly(scope);
	expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope });
});

it.each([false, true])("offers Apple only when enabled (%s) and excludes GitHub", async (apple) => {
	const fetchSettings = vi.fn(
		async () =>
			new Response(
				JSON.stringify({ external: { google: true, azure: false, apple, github: true } }),
				{ status: 200 },
			),
	);
	vi.stubGlobal("fetch", fetchSettings);
	const { getEnabledSignInProviders } = await import("./recordlyAuth");
	await expect(getEnabledSignInProviders()).resolves.toEqual(
		apple ? ["google", "apple"] : ["google"],
	);
	expect(fetchSettings).toHaveBeenCalledWith(
		"https://auth.example.test/auth/v1/settings",
		expect.objectContaining({ headers: { apikey: "test-key" } }),
	);
});

it("uses one separator for a Supabase base URL with a trailing slash", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test/proxy/");
	const fetchSettings = vi.fn(async () => Response.json({ external: {} }));
	vi.stubGlobal("fetch", fetchSettings);
	const { getEnabledSignInProviders } = await import("./recordlyAuth");
	await getEnabledSignInProviders();
	expect(fetchSettings).toHaveBeenCalledWith(
		"https://auth.example.test/proxy/auth/v1/settings",
		expect.anything(),
	);
});

it("reports an unavailable Auth settings endpoint instead of assuming providers are enabled", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response("Bad Gateway", { status: 502 })),
	);
	const { getEnabledSignInProviders } = await import("./recordlyAuth");
	await expect(getEnabledSignInProviders()).rejects.toThrow("Sign-in is temporarily unavailable");
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([
	undefined,
	"false",
	"true",
])("enables SDK flow-id redirects only for explicit true (%s)", async (flag) => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", flag);
	await import("./recordlyAuth");
	const config = clientConfiguration.mock.calls[0][2];
	expect(config.auth.experimental).toEqual(
		flag === "true" ? { appendPkceFlowIdToRedirects: true } : undefined,
	);
});

it("rejects opt-in OAuth before provider initiation when the secure native store is unavailable", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture");
	const openExternalUrl = vi.fn();
	const available = vi.fn(async () => false);
	const migrate = vi.fn(async () => undefined);
	vi.stubGlobal("window", {
		electronAPI: {
			authStorageAvailable: available,
			authStorageMigrate: migrate,
			authStorageGetItem: async () => null,
			authStorageSetItem: async () => undefined,
			authStorageRemoveItem: async () => undefined,
			openExternalUrl,
		},
	});
	const auth = await import("./recordlyAuth");
	expect(auth.recordlyAuthConfigured).toBe(true);
	await expect(auth.signInWithSocial("apple", { legalAccepted: true })).rejects.toThrow(
		translate("support.authInsecure"),
	);
	expect(available).toHaveBeenCalledOnce();
	expect(migrate).not.toHaveBeenCalled();
	expect(oauth).not.toHaveBeenCalled();
	expect(openExternalUrl).not.toHaveBeenCalled();

	// The desktop keyring can be unlocked without restarting Recordly.
	available.mockResolvedValue(true);
	oauth.mockResolvedValueOnce({
		data: { url: "https://auth.example.test/oauth?code_challenge=retry" },
		error: null,
	});
	openExternalUrl.mockResolvedValue({ success: true });
	await auth.signInWithSocial("google", { legalAccepted: true });
	expect(available).toHaveBeenCalledTimes(2);
	expect(migrate).toHaveBeenCalledOnce();
	expect(openExternalUrl).toHaveBeenCalledOnce();
});

it.each([
	"recordly://auth/callback?code=private",
	"recordly://auth/callback?code=private&sb_flow_id=flow_missing",
	"recordly://auth/callback?code=private&sb_flow_id=flow_alice&sb_flow_id=flow_bob00",
])("never borrows the legacy verifier in opt-in callbacks: %s", async (url) => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const { auth } = await pendingOAuthFixture(false);
	await expect(auth.completeAuthCallback(url)).rejects.toThrow(translate("support.authNewLink"));
	expect(exchange).not.toHaveBeenCalled();
});

it("uses only the explicit stored flow verifier for opt-in completion", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const { auth, native } = await pendingOAuthFixture(false);
	native.set(
		"sb-auth-auth-token-flow-flow_alice-code-verifier",
		JSON.stringify("exact-flow-verifier"),
	);
	await auth.completeAuthCallback(
		"recordly://auth/callback?code=matching-code&sb_flow_id=flow_alice",
	);
	expect(exchange).toHaveBeenCalledExactlyOnceWith("matching-code", { flowId: "flow_alice" });
});

it("exchanges a callback once when live and pending delivery overlap", async () => {
	const { completeAuthCallback } = await import("./recordlyAuth");
	const url = "recordly://auth/callback?code=one-time-code";
	await Promise.all([completeAuthCallback(url), completeAuthCallback(url)]);
	await completeAuthCallback(url);
	expect(exchange).toHaveBeenCalledExactlyOnceWith("one-time-code");
});

it("shows provider errors without attempting a code exchange", async () => {
	const { completeAuthCallback } = await import("./recordlyAuth");
	await expect(
		completeAuthCallback(
			"recordly://auth/callback?error=denied&error_description=Sign-in+cancelled",
		),
	).rejects.toThrow("Sign-in cancelled");
	expect(exchange).not.toHaveBeenCalled();
});

it("exchanges the verifier for the callback's PKCE flow rather than the latest login", async () => {
	const { completeAuthCallback } = await import("./recordlyAuth");
	await completeAuthCallback(
		"recordly://auth/callback?code=older-login-code&sb_flow_id=0123456789abcdef0123456789abcdef",
	);
	expect(exchange).toHaveBeenCalledExactlyOnceWith("older-login-code", {
		flowId: "0123456789abcdef0123456789abcdef",
	});
});

it("requests Microsoft's email scope and opens its OAuth URL externally", async () => {
	const openExternalUrl = vi.fn(async () => ({ success: true }));
	vi.stubGlobal("window", { electronAPI: { openExternalUrl } });
	const { signInWithSocial } = await import("./recordlyAuth");
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	});
	oauth.mockResolvedValueOnce({
		data: { url: "https://auth.example.test/oauth?code_challenge=test-challenge" },
		error: null,
	});
	await signInWithSocial("azure", { legalAccepted: true });
	expect(oauth).toHaveBeenCalledWith(
		expect.objectContaining({
			provider: "azure",
			options: expect.objectContaining({ scopes: "email", skipBrowserRedirect: true }),
		}),
	);
	expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(
		"https://auth.example.test/oauth?code_challenge=test-challenge",
	);
	oauth.mockResolvedValueOnce({
		data: { url: "https://auth.example.test/oauth?code_challenge=account-switch-challenge" },
		error: null,
	});
	await signInWithSocial("google", { legalAccepted: true }, { selectAccount: true });
	expect(oauth).toHaveBeenLastCalledWith(
		expect.objectContaining({
			provider: "google",
			options: expect.objectContaining({ queryParams: { prompt: "select_account" } }),
		}),
	);
});

it("forwards the one-use security token to Supabase for email code and password requests", async () => {
	const { sendSignInCode, signInWithEmail } = await import("./recordlyAuth");
	await sendSignInCode("owner@example.test", { legalAccepted: true }, "captcha-code-token");
	expect(emailOtp).toHaveBeenCalledWith(
		expect.objectContaining({
			options: expect.objectContaining({ captchaToken: "captcha-code-token" }),
		}),
	);
	password.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
	await signInWithEmail("owner@example.test", "private-password", "captcha-password-token");
	expect(password).toHaveBeenCalledWith({
		email: "owner@example.test",
		password: "private-password",
		options: { captchaToken: "captcha-password-token" },
	});
});

for (const dev of [true, false]) {
	it(`requests an app-initiated email link with the ${dev ? "development" : "installed"} callback`, async () => {
		vi.stubEnv("DEV", dev);
		const { sendSignInLink } = await import("./recordlyAuth");
		await sendSignInLink("owner@example.test", { legalAccepted: true });
		expect(emailOtp).toHaveBeenCalledExactlyOnceWith({
			email: "owner@example.test",
			options: {
				emailRedirectTo: dev
					? "http://127.0.0.1:43821/auth/callback"
					: "recordly://auth/callback",
				shouldCreateUser: true,
				data: expect.objectContaining({
					signup_consent: expect.objectContaining({
						legal_accepted: true,
						version: "2026-12-12.1",
					}),
				}),
			},
		});
	});
}

it("does not accept dashboard implicit session tokens as a PKCE callback", async () => {
	const { completeAuthCallback } = await import("./recordlyAuth");
	await expect(
		completeAuthCallback("recordly://auth/callback#access_token=test&refresh_token=test"),
	).rejects.toThrow("Request a new sign-in link from Recordly");
	expect(exchange).not.toHaveBeenCalled();
});

it("rejects signup without legal acknowledgement before contacting Auth", async () => {
	const { sendSignInLink, signInWithSocial } = await import("./recordlyAuth");
	const consent = { legalAccepted: false };
	await expect(sendSignInLink("owner@example.test", consent)).rejects.toThrow("Please agree");
	await expect(signInWithSocial("google", consent)).rejects.toThrow("Please agree");
	expect(emailOtp).not.toHaveBeenCalled();
	expect(oauth).not.toHaveBeenCalled();
});

for (const existing of [false, true]) {
	it(`OAuth records matching legal acceptance without replacing an existing acknowledgement (${existing})`, async () => {
		const { auth, native, challenge, requests, user } = await pendingOAuthFixture();
		await auth.signInWithSocial("google", { legalAccepted: true });
		const previous = existing
			? {
					signup_consent: { legal_accepted: true, marketing_emails: false },
					email_preferences: { marketing_emails: false },
				}
			: {};
		user.user_metadata = previous;
		exchange.mockResolvedValueOnce(consentExchange(previous));
		await auth.completeAuthCallback("recordly://auth/callback?code=consent-test");
		const writes = requests.mock.calls.filter(([, init]) => init?.method === "PUT");
		expect(writes).toHaveLength(existing ? 0 : 1);
		if (!existing)
			expect(JSON.parse(writes[0][1]!.body as string)).toEqual({
				data: {
					signup_consent: expect.objectContaining({
						legal_accepted: true,
						version: "2026-12-12.1",
					}),
				},
			});
		expect(updateUser).not.toHaveBeenCalled();
		expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(false);
	});
}

function consentExchange(
	userMetadata: Record<string, unknown> = {},
	createdAt = "2026-11-07T00:00:00Z",
) {
	const user = { id: "account-a", created_at: createdAt, user_metadata: userMetadata };
	return {
		data: { user, session: { access_token: "account-a-token", user } },
		error: null,
	} as never;
}

function queuedBrowserLocks() {
	const pending = new Map<string, Promise<void>>();
	return {
		request<T>(name: string, callback: () => T | Promise<T>): Promise<T> {
			const result = (pending.get(name) ?? Promise.resolve()).then(callback);
			const released = result.then(
				() => undefined,
				() => undefined,
			);
			pending.set(name, released);
			void released.then(() => {
				if (pending.get(name) === released) pending.delete(name);
			});
			return result;
		},
	};
}

async function pendingOAuthFixture(prepareProvider = true) {
	// Electron's trusted renderer has Web Locks. Keep one queued lock manager
	// across simulated renderer module reloads instead of using Node's version.
	vi.stubGlobal("navigator", { locks: queuedBrowserLocks() });
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture");
	const native = new Map<string, string>();
	const user = {
		id: "account-a",
		user_metadata: { email_preferences: { marketing_emails: false } } as Record<
			string,
			unknown
		>,
	};
	const requests = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
		if (init?.method === "PUT") {
			const body = JSON.parse(init.body as string) as { data: Record<string, unknown> };
			user.user_metadata = { ...user.user_metadata, ...body.data };
		}
		return Response.json(user);
	});
	vi.stubGlobal("fetch", requests);
	getSession.mockResolvedValue({
		data: { session: { access_token: "account-a-token", user: { id: "account-a" } } },
		error: null,
	});
	const fail = () => {
		throw new Error("Browser storage blocked");
	};
	vi.stubGlobal("localStorage", {
		get length() {
			return fail();
		},
		getItem: fail,
		setItem: fail,
		removeItem: fail,
	});
	const openExternalUrl = vi.fn(async () => ({ success: true }));
	const remove = vi.fn(async (key: string) => {
		native.delete(key);
	});
	const set = vi.fn(async (key: string, value: string) => {
		native.set(key, value);
	});
	const get = vi.fn(async (key: string) => native.get(key) ?? null);
	vi.stubGlobal("window", {
		electronAPI: {
			openExternalUrl,
			authStorageAvailable: async () => true,
			authStorageMigrate: async () => undefined,
			authStorageGetItem: get,
			authStorageSetItem: set,
			authStorageRemoveItem: remove,
		},
	});
	const verifier = "pending-consent-flow-verifier";
	const challenge = Buffer.from(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
	).toString("base64url");
	native.set("sb-auth-auth-token-code-verifier", JSON.stringify(verifier));
	if (prepareProvider)
		oauth.mockResolvedValueOnce({
			data: { url: `https://auth.example.test/oauth?code_challenge=${challenge}` },
			error: null,
		});
	return {
		auth: await import("./recordlyAuth"),
		native,
		challenge,
		openExternalUrl,
		remove,
		get,
		set,
		requests,
		user,
	};
}

it("completes OAuth in another renderer with blocked browser storage and keeps an existing unsubscribe", async () => {
	const { auth, native, challenge, openExternalUrl, requests, user } =
		await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	expect(openExternalUrl).toHaveBeenCalledOnce();
	expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(true);
	vi.resetModules();
	const nextRenderer = await import("./recordlyAuth");
	exchange.mockResolvedValueOnce(
		consentExchange({ email_preferences: { marketing_emails: false } }, "2020-01-01T00:00:00Z"),
	);
	await expect(
		nextRenderer.completeAuthCallback("recordly://auth/callback?code=accepted-flow"),
	).resolves.toBeUndefined();
	expect(exchange).toHaveBeenCalledExactlyOnceWith("accepted-flow");
	expect(requests.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
	expect(user.user_metadata.email_preferences).toEqual({ marketing_emails: false });
	expect(updateUser).not.toHaveBeenCalled();
	expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(false);
});

it.each([
	"2020-01-01T00:00:00Z",
	"2050-01-01T00:00:00Z",
])("keeps actual flow consent when the client clock changes to %s", async (callbackTime) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2040-01-01T00:00:00Z"));
	const { auth, requests } = await pendingOAuthFixture();
	await auth.signInWithSocial("apple", { legalAccepted: true });
	vi.setSystemTime(new Date(callbackTime));
	exchange.mockResolvedValueOnce(consentExchange());
	await auth.completeAuthCallback("recordly://auth/callback?code=clock-independent");
	expect(requests.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
	expect(updateUser).not.toHaveBeenCalled();
});

it.each([
	null,
	false,
])("preserves an explicitly stored acknowledgement value (%s)", async (stored) => {
	const { auth } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange({ signup_consent: stored }));
	await auth.completeAuthCallback("recordly://auth/callback?code=stored-preference");
	expect(updateUser).not.toHaveBeenCalled();
});

it("does not create consent when a successful callback has no matching acknowledgement", async () => {
	const { auth } = await pendingOAuthFixture(false);
	exchange.mockResolvedValueOnce(consentExchange());
	await auth.completeAuthCallback("recordly://auth/callback?code=no-choice");
	expect(updateUser).not.toHaveBeenCalled();
});

it("does not turn consent cleanup failure into an authentication failure", async () => {
	const { auth, remove, requests } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	remove.mockRejectedValueOnce(new Error("Cleanup unavailable"));
	exchange.mockResolvedValueOnce(consentExchange());
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=cleanup-failure"),
	).resolves.toBeUndefined();
	expect(requests.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
	expect(updateUser).not.toHaveBeenCalled();
	getSession.mockResolvedValue({ data: { session: { user: { id: "signed-in" } } }, error: null });
	vi.resetModules();
	await (await import("./recordlyAuth")).completeAuthCallback(
		"recordly://auth/callback?code=cleanup-failure",
	);
	expect(exchange).toHaveBeenCalledOnce();
});

it("serializes simultaneous renderer callbacks before reading their shared completion marker", async () => {
	const { auth } = await pendingOAuthFixture(false);
	vi.resetModules();
	const secondRenderer = await import("./recordlyAuth");
	let release!: () => void;
	let entered!: () => void;
	const exchanging = new Promise<void>((resolve) => {
		entered = resolve;
	});
	const hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	exchange.mockImplementationOnce(async () => {
		entered();
		await hold;
		return consentExchange();
	});
	const url = "recordly://auth/callback?code=simultaneous-code";
	const first = auth.completeAuthCallback(url);
	await exchanging;
	const second = secondRenderer.completeAuthCallback(url);
	try {
		release();
		await Promise.all([first, second]);
		expect(exchange).toHaveBeenCalledExactlyOnceWith("simultaneous-code");
	} finally {
		release();
	}
});

it("keeps single-renderer completion working when Web Locks are unavailable", async () => {
	const { auth, get } = await pendingOAuthFixture(false);
	vi.stubGlobal("navigator", {});
	exchange.mockResolvedValueOnce(consentExchange());
	const url = "recordly://auth/callback?code=no-locks";
	await Promise.all([auth.completeAuthCallback(url), auth.completeAuthCallback(url)]);
	expect(exchange).toHaveBeenCalledExactlyOnceWith("no-locks");
	expect(get.mock.calls.some(([key]) => key.endsWith("-completed-callback"))).toBe(false);
});

it("does not consume a verifier-bound callback when Web Crypto is unavailable", async () => {
	const { auth, requests } = await pendingOAuthFixture(false);
	vi.stubGlobal("crypto", { subtle: undefined });
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=no-crypto"),
	).rejects.toThrow();
	expect(exchange).not.toHaveBeenCalled();
	expect(requests).not.toHaveBeenCalled();
});

it("ignores an optional fingerprint read failure and deduplicates the completed exchange across renderers", async () => {
	const { auth, get } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	get.mockRejectedValueOnce(new Error("Bookkeeping read unavailable"));
	exchange.mockResolvedValueOnce(consentExchange());
	const url = "recordly://auth/callback?code=fingerprint-read";
	await expect(auth.completeAuthCallback(url)).resolves.toBeUndefined();
	getSession.mockResolvedValue({ data: { session: { user: { id: "signed-in" } } }, error: null });
	vi.resetModules();
	await (await import("./recordlyAuth")).completeAuthCallback(url);
	expect(exchange).toHaveBeenCalledOnce();
});

it("deduplicates another renderer when native fingerprint persistence failed after recording its memory marker", async () => {
	const { auth, native, set } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	set.mockImplementationOnce(async (key, value) => {
		native.set(key, value);
		throw new Error("Persistence unavailable");
	});
	exchange.mockResolvedValueOnce(consentExchange());
	const url = "recordly://auth/callback?code=fingerprint-write";
	await expect(auth.completeAuthCallback(url)).resolves.toBeUndefined();
	getSession.mockResolvedValue({ data: { session: { user: { id: "signed-in" } } }, error: null });
	vi.resetModules();
	await (await import("./recordlyAuth")).completeAuthCallback(url);
	expect(exchange).toHaveBeenCalledOnce();
});

it("does not treat a completion fingerprint as a session or retry its used code after sign-out", async () => {
	const { auth } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	const url = "recordly://auth/callback?code=completed-before-signout";
	await auth.completeAuthCallback(url);
	getSession.mockResolvedValue({ data: { session: null }, error: null });
	vi.resetModules();
	await expect((await import("./recordlyAuth")).completeAuthCallback(url)).rejects.toThrow(
		"Request a new sign-in link",
	);
	expect(exchange).toHaveBeenCalledOnce();
});

it("does not infer legal acceptance if its persisted record cannot be read", async () => {
	const { auth, get } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	const original = get.getMockImplementation()!;
	get.mockImplementation(async (key) => {
		if (key.includes("-signup-consent-")) throw new Error("Metadata unreadable");
		return original(key);
	});
	vi.resetModules();
	exchange.mockResolvedValueOnce(consentExchange());
	await expect(
		(await import("./recordlyAuth")).completeAuthCallback(
			"recordly://auth/callback?code=unreadable-choice",
		),
	).resolves.toBeUndefined();
	expect(updateUser).not.toHaveBeenCalled();
});

it("preserves the launch error and the original OAuth flow for manual browser recovery", async () => {
	const { auth, native, challenge, openExternalUrl } = await pendingOAuthFixture();
	openExternalUrl.mockRejectedValueOnce(new Error("Browser launch failed"));
	await expect(auth.signInWithSocial("google", { legalAccepted: true })).rejects.toMatchObject({
		name: "SignInBrowserError",
		message: "Browser launch failed",
		url: `https://auth.example.test/oauth?code_challenge=${challenge}`,
	});
	expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(true);
});

it("does not send an old flow's legal acceptance after another account takes over during the profile read", async () => {
	const { auth, requests, user } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	requests.mockImplementationOnce(async (_url, init) => {
		expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer account-a-token");
		getSession.mockResolvedValue({
			data: { session: { access_token: "account-b-token", user: { id: "account-b" } } },
			error: null,
		});
		return Response.json(user);
	});
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=account-switch-during-read"),
	).resolves.toBeUndefined();
	expect(requests.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
	expect(user.user_metadata.signup_consent).toBeUndefined();
	expect(updateUser).not.toHaveBeenCalled();
});

it("binds the legal-only write to the exchanged account even if the active account switches at PUT", async () => {
	const { auth, requests, user } = await pendingOAuthFixture();
	const other = {
		id: "account-b",
		user_metadata: { email_preferences: { marketing_emails: false } } as Record<
			string,
			unknown
		>,
	};
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	requests.mockImplementation(async (_url, init) => {
		const authorization = new Headers(init?.headers).get("Authorization");
		expect(authorization).toBe("Bearer account-a-token");
		if (init?.method === "PUT") {
			getSession.mockResolvedValue({
				data: { session: { access_token: "account-b-token", user: { id: other.id } } },
				error: null,
			});
			const patch = JSON.parse(init.body as string) as { data: Record<string, unknown> };
			expect(Object.keys(patch.data)).toEqual(["signup_consent"]);
			user.user_metadata = { ...user.user_metadata, ...patch.data };
		}
		return Response.json(user);
	});
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=account-switch-at-write"),
	).resolves.toBeUndefined();
	expect(user.user_metadata.signup_consent).toMatchObject({ legal_accepted: true });
	expect(user.user_metadata.email_preferences).toEqual({ marketing_emails: false });
	expect(other.user_metadata).toEqual({ email_preferences: { marketing_emails: false } });
	expect(updateUser).not.toHaveBeenCalled();
});

it.each([
	null,
	false,
])("preserves acknowledgement discovered in the fresh server profile (%s)", async (stored) => {
	const { auth, requests, user } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	user.user_metadata.signup_consent = stored;
	await auth.completeAuthCallback("recordly://auth/callback?code=already-accepted-on-server");
	expect(requests.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
	expect(user.user_metadata.signup_consent).toBe(stored);
	expect(updateUser).not.toHaveBeenCalled();
});

it("rejects a private auth key before exchanging a pending legal-consent callback", async () => {
	const { auth, requests } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	vi.resetModules();
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "sb_secret_fixture");
	const callback = await import("./recordlyAuth");
	await expect(
		callback.completeAuthCallback("recordly://auth/callback?code=invalid-public-config"),
	).rejects.toThrow("Secure signup preferences configuration is unavailable");
	expect(exchange).not.toHaveBeenCalled();
	expect(requests).not.toHaveBeenCalled();
});

it("does not attribute an abandoned OAuth choice to another login flow", async () => {
	const { auth, native, challenge } = await pendingOAuthFixture();
	await auth.signInWithSocial("google", { legalAccepted: true });
	native.set("sb-auth-auth-token-code-verifier", JSON.stringify("another-flow-verifier"));
	exchange.mockResolvedValueOnce(consentExchange());
	await auth.completeAuthCallback("recordly://auth/callback?code=different-flow");
	expect(updateUser).not.toHaveBeenCalled();
	expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(true);
});

for (const enabled of [true, false]) {
	it(`saves marketing ${enabled ? "opt-in" : "opt-out"} separately from signup consent`, async () => {
		const { updateMarketingEmailPreference } = await import("./recordlyAuth");
		await updateMarketingEmailPreference(enabled);
		expect(updateUser).toHaveBeenCalledExactlyOnceWith({
			data: {
				email_preferences: expect.objectContaining({
					marketing_emails: enabled,
					source: "account-settings",
					wording: "Email me the latest updates, deals and offers from Recordly.",
				}),
			},
		});
	});
}

it("reports a rejected email preference save", async () => {
	updateUser.mockResolvedValueOnce({ error: new Error("Save failed") } as never);
	const { updateMarketingEmailPreference } = await import("./recordlyAuth");
	await expect(updateMarketingEmailPreference(true)).rejects.toThrow("Save failed");
});

it("preserves earlier signup opt-ins but prioritizes a later unsubscribe", async () => {
	const { marketingEmailsEnabled } = await import("./signupConsent");
	expect(marketingEmailsEnabled(null)).toBe(false);
	expect(marketingEmailsEnabled({ user_metadata: {} })).toBe(false);
	expect(
		marketingEmailsEnabled({ user_metadata: { signup_consent: { marketing_emails: true } } }),
	).toBe(true);
	expect(
		marketingEmailsEnabled({
			user_metadata: {
				signup_consent: { marketing_emails: true },
				email_preferences: { marketing_emails: false },
			},
		}),
	).toBe(false);
});

it("verifies a six-digit email code and requires a real session", async () => {
	const { verifySignInCode } = await import("./recordlyAuth");
	const user = { id: "verified", is_anonymous: false };
	verifyOtp.mockResolvedValue({
		data: { user, session: { access_token: "test-session" } },
		error: null,
	});
	await expect(verifySignInCode(" user@example.com ", "123456")).resolves.toEqual(user);
	expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({
		email: "user@example.com",
		token: "123456",
		type: "email",
	});
	verifyOtp.mockResolvedValue({ data: { user, session: null }, error: null });
	await expect(verifySignInCode("user@example.com", "123456")).rejects.toThrow();
});

it.each([
	"12345",
	"1234567",
	"12abcd",
	"",
	"１２３４５６",
])("rejects malformed code %s before calling auth", async (token) => {
	const { verifySignInCode } = await import("./recordlyAuth");
	await expect(verifySignInCode("user@example.com", token)).rejects.toThrow();
	expect(verifyOtp).not.toHaveBeenCalled();
});

it("does not turn an invalid or expired code into an authenticated session", async () => {
	const { verifySignInCode } = await import("./recordlyAuth");
	verifyOtp.mockResolvedValue({
		data: { user: null, session: null },
		error: new Error("Token has expired or is invalid"),
	});
	await expect(verifySignInCode("user@example.com", "000000")).rejects.toThrow(
		"Token has expired or is invalid",
	);
});

it("only saves optional passwords for a verified account", async () => {
	const { updateRecordlyPassword } = await import("./recordlyAuth");
	await expect(updateRecordlyPassword("short")).rejects.toThrow();
	expect(getUser).not.toHaveBeenCalled();
	getUser.mockResolvedValue({
		data: {
			user: {
				id: "verified",
				email_confirmed_at: "2026-10-24T00:00:00Z",
				is_anonymous: false,
			},
		},
		error: null,
	});
	await expect(updateRecordlyPassword("test-only-password")).resolves.toBeUndefined();
	expect(updateUser).toHaveBeenCalledWith({ password: "test-only-password" });
	updateUser.mockClear();
	getUser.mockResolvedValue({
		data: { user: { id: "unverified", is_anonymous: false } },
		error: null,
	});
	await expect(updateRecordlyPassword("test-only-password")).rejects.toThrow();
	expect(updateUser).not.toHaveBeenCalled();
});

it("marks a consumed callback complete, cleans flow consent, and retries persistence after restart", async () => {
	const { auth, native, challenge, requests, user } = await pendingOAuthFixture();
	const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	await auth.signInWithSocial("apple", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	requests.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
	const url = "recordly://auth/callback?code=consent-save-retry";
	await expect(auth.completeAuthCallback(url)).resolves.toBeUndefined();
	expect(native.has(`sb-auth-auth-token-signup-consent-${challenge}`)).toBe(false);
	expect(native.get("sb-auth-auth-token-completed-callback")).toMatch(/^[a-f0-9]{64}$/);
	const receipt = native.get("sb-auth-auth-token-signup-consent-retry:account-a")!;
	expect(receipt).toContain('"userId":"account-a"');
	expect(receipt).not.toContain("account-a-token");
	expect(user.user_metadata.signup_consent).toBeUndefined();
	vi.resetModules();
	const restored = await import("./recordlyAuth");
	await expect(restored.completeAuthCallback(url)).resolves.toBeUndefined();
	expect(exchange).toHaveBeenCalledExactlyOnceWith("consent-save-retry");
	await restored.retryPendingSignupConsent((await getSession()).data.session);
	expect(user.user_metadata.signup_consent).toMatchObject({ legal_accepted: true });
	expect(user.user_metadata.email_preferences).toEqual({ marketing_emails: false });
	expect(native.has("sb-auth-auth-token-signup-consent-retry:account-a")).toBe(false);
	expect(exchange).toHaveBeenCalledOnce();
	warning.mockRestore();
});

it("retains an account-scoped consent retry across account switches without writing to the new account", async () => {
	const { auth, native, requests, user } = await pendingOAuthFixture();
	const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	await auth.signInWithSocial("google", { legalAccepted: true });
	exchange.mockResolvedValueOnce(consentExchange());
	requests.mockRejectedValueOnce(new Error("offline"));
	await auth.completeAuthCallback("recordly://auth/callback?code=retry-account-scope");
	requests.mockClear();
	getSession.mockResolvedValue({
		data: { session: { user: { id: "account-b" }, access_token: "account-b-token" } },
		error: null,
	});
	await auth.retryPendingSignupConsent((await getSession()).data.session);
	// A delayed event from the previous account must also be harmless.
	await auth.retryPendingSignupConsent({
		user: {
			...user,
			app_metadata: {},
			aud: "authenticated",
			created_at: "2026-11-07T00:00:00Z",
		},
		access_token: "account-a-stale-token",
	});
	expect(requests).not.toHaveBeenCalled();
	expect(native.has("sb-auth-auth-token-signup-consent-retry:account-a")).toBe(true);
	getSession.mockResolvedValue({
		data: { session: { user: { id: "account-a" }, access_token: "account-a-renewed-token" } },
		error: null,
	});
	await auth.retryPendingSignupConsent((await getSession()).data.session);
	expect(new Headers(requests.mock.calls[0][1]?.headers).get("Authorization")).toBe(
		"Bearer account-a-renewed-token",
	);
	expect(user.user_metadata.signup_consent).toMatchObject({ legal_accepted: true });
	expect(exchange).toHaveBeenCalledOnce();
	warning.mockRestore();
});

it("does not redeem a code or submit a password while the keyring is locked", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const available = vi.fn(async () => true);
	vi.stubGlobal("window", {
		electronAPI: {
			authStorageAvailable: available,
			authStorageMigrate: vi.fn(),
			authStorageGetItem: vi.fn(),
			authStorageSetItem: vi.fn(),
			authStorageRemoveItem: vi.fn(),
		},
	});
	const auth = await import("./recordlyAuth");
	const email = "owner@example.test";
	await auth.sendSignInCode(email, { legalAccepted: true });
	available.mockResolvedValue(false);
	const locked = { code: "secure_storage_unavailable" };
	await expect(auth.verifySignInCode(email, "123456")).rejects.toMatchObject(locked);
	await expect(auth.signInWithEmail(email, "fixture")).rejects.toMatchObject(locked);
	expect(password).not.toHaveBeenCalled();
	expect(verifyOtp).not.toHaveBeenCalled();
	available.mockResolvedValue(true);
	verifyOtp.mockResolvedValue({ data: { user: { id: "owner" }, session: {} }, error: null });
	await expect(auth.verifySignInCode(email, "123456")).resolves.toMatchObject({ id: "owner" });
	expect(verifyOtp).toHaveBeenCalledOnce();
});

it("honors the server resend countdown after reopening and propagates general limits", async () => {
	const { sendSignInCode } = await import("./recordlyAuth");
	const send = () => sendSignInCode("owner@example.test", { legalAccepted: true });
	const limit = (message: string) =>
		Object.assign(new Error(message), { code: "over_email_send_rate_limit", status: 429 });
	emailOtp.mockResolvedValueOnce({
		error: limit("For security purposes, you can only request this after 55 seconds."),
	});
	const now = vi.spyOn(Date, "now").mockReturnValue(100000);
	try {
		expect(await send()).toBe(55000);
		now.mockReturnValue(110000);
		expect(await send()).toBe(45000);
		expect(emailOtp).toHaveBeenCalledOnce();
		now.mockReturnValue(155000);
		const general = limit("Email rate limit exceeded");
		emailOtp.mockResolvedValueOnce({ error: general });
		await expect(send()).rejects.toBe(general);
	} finally {
		now.mockRestore();
	}
});

it("reopens code entry during the cooldown without resending or extending the deadline", async () => {
	const { sendSignInCode } = await import("./recordlyAuth");
	const now = vi.spyOn(Date, "now").mockReturnValue(100000);
	const consent = { legalAccepted: true };
	try {
		expect(await sendSignInCode("owner@example.test", consent)).toBe(60000);
		now.mockReturnValue(105000);
		expect(await sendSignInCode("Owner@example.test", consent)).toBe(55000);
		expect(emailOtp).toHaveBeenCalledOnce();
		now.mockReturnValue(160000);
		await sendSignInCode("owner@example.test", consent);
		await sendSignInCode("other@example.test", consent);
		expect(emailOtp).toHaveBeenCalledTimes(3);
	} finally {
		now.mockRestore();
	}
});

it.each([
	"true",
	"false",
])("checks the encrypted store before sign-in with flow routing %s", async (enabled) => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", enabled);
	const { SAVED_SIGN_IN_LOCKED } = await import("./savedSignIn");
	const locked = new Error(
		"Error invoking remote method 'auth-storage:get': " + SAVED_SIGN_IN_LOCKED,
	);
	const get = vi.fn().mockRejectedValue(locked);
	vi.stubGlobal("window", {
		electronAPI: {
			authStorageAvailable: async () => true,
			authStorageMigrate: vi.fn(),
			authStorageGetItem: get,
			authStorageSetItem: vi.fn(),
			authStorageRemoveItem: vi.fn(),
		},
	});
	const auth = await import("./recordlyAuth");
	for (const provider of ["google", "azure"] as const)
		await expect(auth.signInWithSocial(provider, { legalAccepted: true })).rejects.toBe(locked);
	await expect(auth.verifySignInCode("owner@example.test", "123456")).rejects.toBe(locked);
	expect(oauth).not.toHaveBeenCalled();
	expect(verifyOtp).not.toHaveBeenCalled();
	get.mockResolvedValue(null);
	await auth.sendSignInCode("owner@example.test", { legalAccepted: true });
	expect(emailOtp).toHaveBeenCalledOnce();
});

it("rechecks Keychain on browser return before exchanging the single-use code", async () => {
	const { auth, get } = await pendingOAuthFixture(false);
	const { SAVED_SIGN_IN_LOCKED } = await import("./savedSignIn");
	const original = get.getMockImplementation()!;
	get.mockImplementation(async (key, forSignIn?: boolean) => {
		if (forSignIn) throw new Error(SAVED_SIGN_IN_LOCKED);
		return original(key);
	});
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=single-use"),
	).rejects.toThrow(SAVED_SIGN_IN_LOCKED);
	expect(exchange).not.toHaveBeenCalled();
});

it("keeps the unlock error when the SDK cannot reread the verifier before exchange", async () => {
	const { auth } = await pendingOAuthFixture(false);
	const { SAVED_SIGN_IN_LOCKED } = await import("./savedSignIn");
	exchange.mockRejectedValueOnce(new Error(SAVED_SIGN_IN_LOCKED));
	await expect(auth.completeAuthCallback("recordly://auth/callback?code=unused")).rejects.toThrow(
		SAVED_SIGN_IN_LOCKED,
	);
	expect(exchange).toHaveBeenCalledOnce();
});

it("requests a fresh flow when Keychain access fails during verifier removal", async () => {
	const { auth } = await pendingOAuthFixture(false);
	const { SAVED_SIGN_IN_LOCKED, SESSION_SAVE_FAILED } = await import("./savedSignIn");
	const sdkFetch = clientConfiguration.mock.calls[0][2].global.fetch;
	exchange.mockImplementationOnce(async () => {
		await sdkFetch("https://auth.example.test/auth/v1/token?grant_type=pkce");
		throw new Error(SAVED_SIGN_IN_LOCKED);
	});
	await expect(
		auth.completeAuthCallback("recordly://auth/callback?code=exchanged"),
	).rejects.toThrow(SESSION_SAVE_FAILED);
	expect(exchange).toHaveBeenCalledOnce();
});
