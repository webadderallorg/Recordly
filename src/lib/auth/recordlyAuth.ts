import { createClient, type Provider, type Session, type User } from "@supabase/supabase-js";
import { diskFullErrorCode } from "@/hooks/recordingError";
import { translate } from "@/i18n/runtime";
import { traceAuthOperation } from "./authDiagnostics";
import { oauthFlowIdRedirectsEnabled } from "./oauthFlowRedirects";
import {
	createPendingSignupConsentStore,
	createSignupConsentRetryStore,
	isSignupConsentStorageSuffix,
} from "./pendingSignupConsent";
import {
	aliasStorageKey,
	getRecordlyAuthStorageKey,
	migrateProductionAuthKeys,
	usesProductionAuthStore,
} from "./productionSupabase";
import { isSavedSignInLocked, SESSION_SAVE_FAILED } from "./savedSignIn";
import { marketingEmailMetadata, type SignupConsent, signupConsentMetadata } from "./signupConsent";
import {
	SignupConsentScopeChangedError,
	saveSignupConsentForAccount,
	validateSignupConsentAuthConfig,
} from "./signupConsentTransport";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, "");
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
// Windows/Linux return through the app's loopback page (see electron/authCallback.ts)
// so sign-in never depends on the browser's "Open app?" prompt. macOS keeps the
// recordly:// route. Both are in the Supabase redirect allow list.
const usesLoopbackReturn =
	import.meta.env.DEV ||
	(typeof navigator !== "undefined" && /Windows|Linux/i.test(navigator.userAgent));
const callbackUrl = usesLoopbackReturn
	? "http://127.0.0.1:43821/auth/callback"
	: "recordly://auth/callback";

export const recordlyAuthConfigured = Boolean(supabaseUrl && supabasePublishableKey);

// A translated deadline is only valid while the device clock stays fast.
// Detect a backwards correction even late in a session using elapsed time.
// After a renderer restart only the persisted wall-clock start is comparable.
function checkRefreshClock(value: string | null) {
	if (!value) return value;
	try {
		const session = JSON.parse(value);
		const timing = session?.recordlyRefreshClock;
		if (!timing) return value;
		const elapsed =
			timing.origin === performance.timeOrigin ? performance.now() - timing.tick : 0;
		if (Date.now() + 5000 < timing.started + elapsed) {
			// Force the SDK to rotate once, without extending or rewriting the saved session.
			return JSON.stringify({ ...session, expires_at: 1 });
		}
	} catch {
		// Leave malformed values for the SDK's normal storage handling.
	}
	return value;
}

function createAuthStorage(storageKey: string, legacyKey?: string) {
	// Packaged renderer ports change between launches. Keep desktop credentials
	// in the main process's encrypted store rather than an origin-bound session.
	const memory = new Map<string, string>();
	const prefixes = legacyKey ? [storageKey, legacyKey] : [storageKey];
	// false means the OS reported an unavailable keyring. Keep this distinct
	// from missing IPC or migration failures, which must still surface on reads.
	let nativeReady: Promise<Window["electronAPI"] | false | null> | undefined;
	let memoryOnly = false;
	const browserStorage = (): Storage | undefined => {
		try {
			return globalThis.localStorage;
		} catch {
			return undefined;
		}
	};
	const legacyKeys = (local: Storage | undefined, browserOnly: boolean) => {
		const metadata: string[] = [];
		const owned = new Set(
			prefixes.flatMap((prefix) => [prefix, `${prefix}-code-verifier`, `${prefix}-user`]),
		);
		try {
			// Browser-only builds also need to rename receipts and callback markers.
			// Keep optional browser metadata out of the encrypted credential snapshot.
			for (let index = 0; local && index < local.length; index++) {
				const key = local.key(index);
				if (browserOnly && legacyKey && key?.startsWith(legacyKey)) {
					const suffix = key.slice(legacyKey.length);
					if (suffix === "-completed-callback" || isSignupConsentStorageSuffix(suffix))
						metadata.push(key);
				}
				if (
					key &&
					prefixes.some(
						(prefix) =>
							key.startsWith(prefix) &&
							/^-(?:flows|flow-[A-Za-z0-9_-]{8,64})-code-verifier$/.test(
								key.slice(prefix.length),
							),
					)
				)
					owned.add(key);
			}
		} catch {
			/* Blocked browser storage must not prevent memory-only/native auth. */
		}
		return { owned, metadata };
	};
	const removeLegacyCopies = (local: Storage | undefined, owned: Set<string>) => {
		for (const key of owned) {
			try {
				local?.removeItem(key);
			} catch {
				/* An inaccessible browser store is never used as desktop fallback. */
			}
		}
	};
	const nativeStorage = () => {
		nativeReady ??= (async () => {
			const bridge = typeof window === "undefined" ? undefined : window.electronAPI;
			// A desktop bridge must never fall back to plaintext localStorage when
			// its OS-encrypted store is unavailable, incomplete or fails to unlock.
			memoryOnly = Boolean(bridge);
			const local = browserStorage();
			const browserOnly = !bridge && !oauthFlowIdRedirectsEnabled;
			const { owned, metadata } = legacyKeys(local, browserOnly);
			if (browserOnly && legacyKey && local) {
				// Browser previews have no encrypted store. Copy before removing legacy
				// values so a storage quota failure leaves the original session intact.
				const hasSession = local.getItem(storageKey) !== null;
				const migrate = (key: string) => {
					const value = local.getItem(key);
					if (value === null) return;
					const suffix = key.slice(legacyKey.length);
					const target = storageKey + suffix;
					if ((!hasSession || suffix !== "-user") && local.getItem(target) === null)
						local.setItem(target, value);
					local.removeItem(key);
				};
				for (const key of owned) {
					if (key.startsWith(legacyKey)) migrate(key);
				}
				// Give credentials priority when space is limited. Optional metadata
				// can retry on the next launch without blocking a working session.
				for (const key of metadata) {
					try {
						migrate(key);
					} catch {
						// A failed copy leaves the alias intact.
					}
				}
			}
			if (
				!bridge?.authStorageAvailable ||
				!bridge.authStorageMigrate ||
				!bridge.authStorageGetItem ||
				!bridge.authStorageSetItem ||
				!bridge.authStorageRemoveItem
			) {
				if (memoryOnly) removeLegacyCopies(local, owned);
				return null;
			}
			let available: boolean | undefined;
			try {
				available = await bridge.authStorageAvailable();
			} catch {
				// Browser previews and older development preloads have no native store.
			}
			if (!available) {
				removeLegacyCopies(local, owned);
				return available === false ? false : null;
			}
			const snapshot: Record<string, string> = {};
			for (const key of owned) {
				try {
					const value = local?.getItem(key);
					if (value != null) snapshot[key] = value;
				} catch {
					// A blocked browser store must not prevent native session recovery.
				}
			}
			if (legacyKey) migrateProductionAuthKeys(snapshot);
			try {
				await bridge.authStorageMigrate(snapshot);
			} catch (error) {
				removeLegacyCopies(local, owned);
				return isSavedSignInLocked(error) ? bridge : null;
			}
			// Main migrates existing credentials once. Remove old copies so
			// logging out cannot restore a stale browser session.
			removeLegacyCopies(local, owned);
			return bridge;
		})().catch((error: unknown) => {
			// A browser can temporarily deny storage access. Retry migration on the
			// next operation rather than caching a rejected promise for this window.
			nativeReady = undefined;
			throw error;
		});
		return nativeReady;
	};
	return {
		async requireSecureNative(): Promise<void> {
			// Startup can run before the Linux keyring unlocks. Re-probe only on
			// interactive sign-in and share the new probe across concurrent callers.
			const previous = nativeReady;
			const cached = previous && (await previous);
			if (oauthFlowIdRedirectsEnabled && previous && !cached && nativeReady === previous)
				nativeReady = undefined;
			// A keyring can lock between requesting an email code and redeeming it.
			const native = await nativeStorage();
			if (
				oauthFlowIdRedirectsEnabled &&
				(!native || (cached && !(await native.authStorageAvailable().catch(() => false))))
			) {
				throw Object.assign(new Error(translate("support.authInsecure")), {
					code: "secure_storage_unavailable",
				});
			}
			// Availability alone cannot tell us whether the existing encrypted file
			// opens. Check before consuming a one-time code or starting OAuth.
			if (native) await native.authStorageGetItem(storageKey, true);
		},
		async getItem(key: string): Promise<string | null> {
			const native = await nativeStorage();
			if (oauthFlowIdRedirectsEnabled && !native) {
				// Supabase reads the session on subscription without catching storage
				// rejections. A locked keyring exposes no session. Keep verifier reads,
				// mutations and failures reading an existing encrypted store strict.
				if (native === false && key === storageKey) return null;
				throw new Error(translate("support.authInsecure"));
			}
			const value = native
				? await native.authStorageGetItem(key)
				: memoryOnly
					? (memory.get(key) ?? null)
					: (browserStorage()?.getItem(key) ?? memory.get(key) ?? null);
			return key === storageKey ? checkRefreshClock(value) : value;
		},
		async setItem(key: string, value: string): Promise<void> {
			const native = await nativeStorage();
			if (native) {
				try {
					if ((await native.authStorageSetItem(key, value)) !== false) return;
					nativeReady = Promise.resolve(null);
					if (oauthFlowIdRedirectsEnabled)
						throw new Error(translate("support.authInsecure"));
				} catch (cause) {
					if (key !== storageKey || diskFullErrorCode(String(cause))) throw cause;
					throw Object.assign(new Error(SESSION_SAVE_FAILED), { cause });
				}
			}
			if (oauthFlowIdRedirectsEnabled) throw new Error(translate("support.authInsecure"));
			const local = memoryOnly ? undefined : browserStorage();
			if (local) local.setItem(key, value);
			else memory.set(key, value);
		},
		async removeItem(key: string): Promise<void> {
			const native = await nativeStorage();
			if (oauthFlowIdRedirectsEnabled && !native)
				throw new Error(translate("support.authInsecure"));
			if (native) await native.authStorageRemoveItem(key);
			else {
				if (!memoryOnly) browserStorage()?.removeItem(key);
				memory.delete(key);
			}
		},
	};
}

export type RecordlyOAuthProvider = "google" | "azure" | "apple";

export async function getEnabledSignInProviders(
	signal?: AbortSignal,
): Promise<RecordlyOAuthProvider[]> {
	if (!recordlyAuthConfigured) return [];
	const response = await fetch(`${supabaseUrl}/auth/v1/settings`, {
		headers: { apikey: supabasePublishableKey! },
		signal,
	});
	if (!response.ok)
		throw Object.assign(new Error(translate("support.authUnavailable")), {
			status: response.status,
		});
	const settings = await response.json();
	return (["google", "azure", "apple"] as const).filter(
		(provider) => settings.external?.[provider] === true,
	);
}

const authStorageKey = supabaseUrl ? getRecordlyAuthStorageKey(supabaseUrl) : "";
const legacyAuthKey = usesProductionAuthStore() ? aliasStorageKey : undefined;
const authStorage = createAuthStorage(authStorageKey, legacyAuthKey);
const pendingSignupConsent = createPendingSignupConsentStore(
	authStorage,
	authStorageKey,
	legacyAuthKey,
);
const signupConsentRetries = createSignupConsentRetryStore(authStorage, authStorageKey);
const consentRetryInFlight = new Map<string, Promise<void>>();

// Desktop exchanges are serialized by the recordly-auth-callback Web Lock.
// Count successful responses without retaining codes, verifiers or tokens.
let successfulPkceResponses = 0;

// A fast device clock can make a freshly rotated token look expired on every
// SDK tick. Translate the server lifetime only on fresh refresh responses,
// never on storage reads (which would slide the deadline indefinitely).
const fetchWithRefreshTiming: typeof fetch = async (input, init) => {
	const recordlyRefreshClock = {
		started: Date.now(),
		tick: performance.now(),
		origin: performance.timeOrigin,
	};
	const started = Math.floor(recordlyRefreshClock.started / 1000);
	const response = await fetch(input, init);
	if (!response.ok) return response;
	const tokenEndpoint = `${supabaseUrl}/auth/v1/token`;
	if (String(input) === `${tokenEndpoint}?grant_type=pkce`) successfulPkceResponses++;
	if (String(input) !== `${tokenEndpoint}?grant_type=refresh_token`) return response;

	const session = await response
		.clone()
		.json()
		.catch(() => null);
	if (
		!Number.isSafeInteger(session?.expires_at) ||
		!Number.isSafeInteger(session.expires_in) ||
		session.expires_in <= 120 ||
		session.expires_at > started + 120
	)
		return response;

	// Only the SDK's local scheduling hint changes. The signed JWT and the
	// server's enforcement of its expiry remain untouched.
	return Response.json({
		...session,
		recordlyRefreshClock,
		expires_at: started + session.expires_in,
	});
};

export const recordlyAuth = recordlyAuthConfigured
	? createClient(supabaseUrl!, supabasePublishableKey!, {
			global: { fetch: fetchWithRefreshTiming },
			auth: {
				storageKey: authStorageKey,
				storage: authStorage,
				flowType: "pkce",
				...(oauthFlowIdRedirectsEnabled
					? { experimental: { appendPkceFlowIdToRedirects: true } }
					: {}),
				persistSession: true,
				// Dev previews must not poll the account in the background.
				autoRefreshToken: !import.meta.env.DEV,
				detectSessionInUrl: false,
			},
		})
	: null;

function requireAuth() {
	if (!recordlyAuth) {
		throw new Error(translate("support.authUnconfigured"));
	}
	return recordlyAuth;
}

function persistAcceptedSignupConsent(
	account: { userId: string; accessToken: string },
	metadata: ReturnType<typeof signupConsentMetadata>,
): Promise<void> {
	const existing = consentRetryInFlight.get(account.userId);
	if (existing) return existing;
	const operation = (async () => {
		let accepted = metadata;
		try {
			await signupConsentRetries.set(account.userId, metadata);
			accepted = (await signupConsentRetries.get(account.userId)) ?? metadata;
		} catch {
			// Continue the initial account-bound save if optional queue locking fails.
		}
		try {
			await traceAuthOperation("callback-consent-save", () =>
				saveSignupConsentForAccount(
					{ url: supabaseUrl!, publishableKey: supabasePublishableKey! },
					account,
					accepted.signup_consent,
					{
						isCurrent: async () => {
							try {
								const current = await requireAuth().auth.getSession();
								return (
									!current.error &&
									current.data.session?.user.id === account.userId
								);
							} catch {
								return false;
							}
						},
					},
				),
			);
			await signupConsentRetries.remove(account.userId);
		} catch (error) {
			// The code was consumed successfully. Keep only the account-bound notice
			// for a later session restore/event; never replay the one-use code.
			if (!(error instanceof SignupConsentScopeChangedError))
				console.warn("[auth] Signed in; signup preferences will be retried.");
		}
	})();
	consentRetryInFlight.set(account.userId, operation);
	void operation
		.finally(() => {
			if (consentRetryInFlight.get(account.userId) === operation)
				consentRetryInFlight.delete(account.userId);
		})
		.catch(() => undefined);
	return operation;
}

/** Retry this signed-in account's accepted notice without reusing an OAuth code. */
export async function retryPendingSignupConsent(
	session: Pick<Session, "user" | "access_token">,
): Promise<void> {
	// getSession() can rotate a near-expiry token and emit TOKEN_REFRESHED again.
	// Use the event snapshot. The transport still verifies the current account
	// before each request, and only when there is a receipt to save.
	if (!session.user?.id || session.user.is_anonymous || consentRetryInFlight.has(session.user.id))
		return;
	try {
		const metadata = await signupConsentRetries.get(session.user.id);
		if (metadata)
			await persistAcceptedSignupConsent(
				{ userId: session.user.id, accessToken: session.access_token },
				metadata,
			);
	} catch {
		// Retain the receipt for the next session event or application launch.
	}
}

export async function signInWithEmail(
	email: string,
	password: string,
	captchaToken?: string,
): Promise<User> {
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const { data, error } = await client.auth.signInWithPassword({
		email,
		password,
		...(captchaToken ? { options: { captchaToken } } : {}),
	});
	if (error) throw error;
	if (!data.user) throw new Error(translate("support.authNoUser"));
	return data.user;
}

// Returning to the email form must not invalidate a code that is still in
// transit. Keep only the latest address, in this renderer, for the resend window.
let pendingEmailCode: { email: string; resendAt: number } | undefined;
const EMAIL_CODE_RESEND_MS = 60_000;

export async function sendSignInCode(
	email: string,
	consent: SignupConsent,
	captchaToken?: string,
): Promise<number> {
	const metadata = signupConsentMetadata(consent);
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const address = email.trim().toLowerCase();
	if (pendingEmailCode?.email === address) {
		const remaining = pendingEmailCode.resendAt - Date.now();
		if (remaining > 0 && remaining <= EMAIL_CODE_RESEND_MS) return remaining;
	}
	const { error } = await client.auth.signInWithOtp({
		email,
		// Supabase applies this metadata only when creating a user. Signing in
		// must not resubscribe an existing account or overwrite its preferences.
		options: {
			emailRedirectTo: callbackUrl,
			shouldCreateUser: true,
			data: metadata,
			...(captchaToken ? { captchaToken } : {}),
		},
	});
	let delay = EMAIL_CODE_RESEND_MS;
	if (error) {
		// Another window may have requested the code. Only resume code entry for
		// the short per-address resend cooldown, never a general provider limit.
		if (error.status !== 429 || error.code !== "over_email_send_rate_limit") throw error;
		const cooldown =
			/^For security purposes, you can only request this after (\d+) seconds?\.?$/i;
		const seconds = Number(cooldown.exec(error.message)?.[1]);
		if (!seconds || seconds * 1000 > EMAIL_CODE_RESEND_MS) throw error;
		delay = seconds * 1000;
	}
	pendingEmailCode = { email: address, resendAt: Date.now() + delay };
	return delay;
}

/** Email OTPs work even when the inbox is opened on a different device. */
export async function verifySignInCode(email: string, token: string): Promise<User> {
	if (!/^[0-9]{6}$/.test(token)) throw new Error(translate("onboarding.invalidCode"));
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const { data, error } = await client.auth.verifyOtp({
		email: email.trim(),
		token,
		type: "email",
	});
	if (error) throw error;
	if (!data.user || !data.session || data.user.is_anonymous)
		throw new Error(translate("support.authNoUser"));
	pendingEmailCode = undefined;
	return data.user;
}

export async function updateRecordlyPassword(password: string): Promise<void> {
	if (password.length < 12) throw new Error(translate("settings.account.passwordMinimum"));
	const client = requireAuth();
	const { data, error: identityError } = await client.auth.getUser();
	if (identityError) throw identityError;
	if (!data.user?.email_confirmed_at || data.user.is_anonymous)
		throw new Error(translate("support.authNoUser"));
	const { error } = await client.auth.updateUser({ password });
	if (error) throw error;
}

// Keep existing callers and in-flight release branches source-compatible.
export const sendSignInLink = sendSignInCode;

export async function sendPasswordReset(email: string, captchaToken?: string): Promise<void> {
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const { error } = await client.auth.resetPasswordForEmail(email, {
		redirectTo: callbackUrl,
		...(captchaToken ? { captchaToken } : {}),
	});
	if (error) throw error;
}

async function openAuthUrl(url: string | null) {
	if (!url) throw new Error(translate("support.authNoUrl"));
	const result = await window.electronAPI.openExternalUrl(url);
	if (!result.success) throw new Error(translate("support.authOpenError"));
}

export class SignInBrowserError extends Error {
	constructor(
		readonly url: string,
		readonly cause: unknown,
	) {
		super(cause instanceof Error ? cause.message : translate("support.authOpenError"));
		this.name = "SignInBrowserError";
	}
}

export async function signInWithSocial(
	provider: RecordlyOAuthProvider,
	consent: SignupConsent,
	{ selectAccount = false }: { selectAccount?: boolean } = {},
): Promise<string> {
	const metadata = signupConsentMetadata(consent);
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const { data, error } = await client.auth.signInWithOAuth({
		provider: provider as Provider,
		options: {
			redirectTo: callbackUrl,
			skipBrowserRedirect: true,
			scopes: provider === "azure" ? "email" : undefined,
			...(selectAccount && (provider === "google" || provider === "azure")
				? { queryParams: { prompt: "select_account" } }
				: {}),
		},
	});
	if (error) throw error;
	if (!data.url) throw new Error(translate("support.authNoUrl"));
	const challenge = new URL(data.url).searchParams.get("code_challenge");
	if (!challenge) throw new Error(translate("support.authInsecure"));
	// Bind the choice to this exact PKCE flow, never to the next arbitrary user
	// who happens to sign in. No tokens or verifiers are stored here.
	await pendingSignupConsent.set(challenge, metadata);
	try {
		await openAuthUrl(data.url);
	} catch (error) {
		// The same flow can still be opened manually, so keep its acknowledgement.
		throw new SignInBrowserError(data.url, error);
	}
	return data.url;
}

export async function signInWithSaml(email: string): Promise<void> {
	const client = requireAuth();
	await authStorage.requireSecureNative();
	const domain = email.trim().split("@")[1];
	if (!domain) throw new Error(translate("support.workEmailInvalid"));
	const { data, error } = await client.auth.signInWithSSO({
		domain,
		options: { redirectTo: callbackUrl, skipBrowserRedirect: true },
	});
	if (error) throw error;
	await openAuthUrl(data.url);
}

async function exchangeAuthCallback(url: string): Promise<void> {
	const params = new URL(url).searchParams;
	const providerError = params.get("error_description") || params.get("error");
	if (params.get("error") === "flow_unavailable")
		throw new Error(translate("support.authNewLink"));
	if (providerError) throw new Error(providerError);
	const code = params.get("code");
	if (!code) {
		throw new Error(translate("support.authNewLink"));
	}
	const client = requireAuth();
	const flowId = params.get("sb_flow_id");
	if (
		oauthFlowIdRedirectsEnabled &&
		(!flowId ||
			!/^[A-Za-z0-9_-]{8,64}$/.test(flowId) ||
			params.getAll("sb_flow_id").length !== 1)
	)
		throw new Error(translate("support.authNewLink"));
	let pendingChallenge: string | undefined;
	let pendingConsent: ReturnType<typeof signupConsentMetadata> | undefined;
	// Read the verifier before Supabase consumes it during the exchange.
	const verifier = await traceAuthOperation("callback-verifier", () =>
		authStorage.getItem(
			flowId
				? `${authStorageKey}-flow-${flowId}-code-verifier`
				: `${authStorageKey}-code-verifier`,
		),
	);
	if (oauthFlowIdRedirectsEnabled && !verifier) throw new Error(translate("support.authNewLink"));
	if (verifier) {
		// Supabase serializes storage values as JSON, including verifier strings.
		const decodedVerifier: unknown = JSON.parse(verifier);
		if (typeof decodedVerifier !== "string")
			throw new Error(translate("support.authInvalidVerifier"));
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(decodedVerifier.split("/")[0]),
		);
		const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		pendingChallenge = challenge;
		pendingConsent = (await pendingSignupConsent.get(challenge)) ?? undefined;
	}
	const consentConfig = { url: supabaseUrl!, publishableKey: supabasePublishableKey! };
	if (pendingConsent) validateSignupConsentAuthConfig(consentConfig);
	const { data } = await traceAuthOperation("callback-token-exchange", async () => {
		// The browser may have been open for minutes since the verifier was saved.
		await authStorage.requireSecureNative();
		const beforeExchange = successfulPkceResponses;
		try {
			const result = flowId
				? await client.auth.exchangeCodeForSession(code, { flowId })
				: await client.auth.exchangeCodeForSession(code);
			if (result.error) throw result.error;
			return result;
		} catch (cause) {
			// The SDK reads the verifier before sending the code and removes
			// it after the response. Only the latter requires a new sign-in.
			if (!isSavedSignInLocked(cause) || successfulPkceResponses === beforeExchange)
				throw cause;
			throw Object.assign(new Error(SESSION_SAVE_FAILED), { cause });
		}
	});
	// Record the acknowledgement made in this exact successful PKCE flow. Account
	// age and client clocks cannot establish whether the notice was accepted.
	// Existing consent and email preferences, including an unsubscribe, stay intact.
	try {
		if (
			pendingConsent &&
			data?.user?.id &&
			data.session?.access_token &&
			Reflect.getOwnPropertyDescriptor(data.user.user_metadata ?? {}, "signup_consent") ===
				undefined
		) {
			await persistAcceptedSignupConsent(
				{ userId: data.user.id, accessToken: data.session.access_token },
				pendingConsent,
			);
		}
	} finally {
		if (pendingChallenge) await pendingSignupConsent.remove(pendingChallenge);
	}
}

export async function signOutRecordly(scope: "local" | "global" = "local"): Promise<void> {
	const client = requireAuth();
	const { error } = await client.auth.signOut({ scope });
	if (error) throw error;
}

export async function updateMarketingEmailPreference(enabled: boolean): Promise<void> {
	const { error } = await requireAuth().auth.updateUser({
		data: marketingEmailMetadata(enabled),
	});
	if (error) throw error;
}

export async function updateAccountName(name: string): Promise<User> {
	const fullName = name.trim();
	if (!fullName || fullName.length > 80) throw new Error(translate("support.nameInvalid"));
	const { data, error } = await requireAuth().auth.updateUser({ data: { full_name: fullName } });
	if (error) throw error;
	if (!data.user) throw new Error(translate("support.profileFailure"));
	return data.user;
}

export async function requestAccountEmailChange(email: string): Promise<User> {
	const address = email.trim();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))
		throw new Error(translate("support.emailInvalid"));
	const { data, error } = await requireAuth().auth.updateUser(
		{ email: address },
		{ emailRedirectTo: callbackUrl },
	);
	if (error) throw error;
	if (!data.user) throw new Error(translate("support.emailChangeFailure"));
	return data.user;
}

export async function hasRecordlySession(): Promise<boolean> {
	if (!recordlyAuth) return false;
	const { data, error } = await recordlyAuth.auth.getSession();
	return !error && Boolean(data.session?.user && !data.session.user.is_anonymous);
}

let lastCallback: { url: string; completion: Promise<void> } | undefined;

async function exchangeCallbackAcrossWindows(url: string): Promise<void> {
	let storage: Storage | undefined;
	try {
		storage = globalThis.localStorage;
	} catch {
		/* Storage can be unavailable outside the desktop renderer. */
	}
	if (!globalThis.navigator?.locks || !globalThis.crypto?.subtle) {
		await exchangeAuthCallback(url);
		return;
	}
	// Electron broadcasts callbacks to the editor, HUD and onboarding. An OAuth
	// code is single-use, so serialize the exchange across their shared origin.
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
	const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	await navigator.locks.request("recordly-auth-callback", async () => {
		const key = "recordly.auth.completed-callback";
		const nativeKey = `${authStorageKey}-completed-callback`;
		let completed: string | null = null;
		try {
			completed = await authStorage.getItem(nativeKey);
		} catch {
			/* Bookkeeping is optional. */
		}
		try {
			if (completed === null) completed = storage?.getItem(key) ?? null;
		} catch {
			/* Browser storage may be blocked. */
		}
		if (completed === fingerprint) {
			const { data, error } = await requireAuth().auth.getSession();
			if (error) throw error;
			if (!data.session) throw new Error(translate("support.authNewLink"));
			return;
		}
		await exchangeAuthCallback(url);
		try {
			await authStorage.setItem(nativeKey, fingerprint);
		} catch {
			/* Auth already succeeded. */
		}
		// Store only a fingerprint, never the callback URL or authorization code.
		try {
			storage?.setItem(key, fingerprint);
		} catch {
			// A failed bookkeeping write must not turn a successful sign-in into an error.
		}
	});
}

export function completeAuthCallback(url: string): Promise<void> {
	if (lastCallback?.url === url) return lastCallback.completion;
	const completion = traceAuthOperation("callback-completion", () =>
		exchangeCallbackAcrossWindows(url),
	);
	lastCallback = { url, completion };
	return completion;
}
