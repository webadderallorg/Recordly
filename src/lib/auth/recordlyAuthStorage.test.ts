import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	createPendingSignupConsentStore,
	createSignupConsentRetryStore,
} from "./pendingSignupConsent";
import { signupConsentMetadata } from "./signupConsent";

type AuthStorage = {
	getItem: (key: string) => Promise<string | null>;
	setItem: (key: string, value: string) => Promise<void>;
	removeItem: (key: string) => Promise<void>;
};
const captured = vi.hoisted(() => ({
	storage: undefined as AuthStorage | undefined,
	storageKey: "",
}));
vi.mock("@supabase/supabase-js", () => ({
	createClient: (
		_url: string,
		_key: string,
		options: { auth: { storage: AuthStorage; storageKey: string } },
	) => {
		captured.storage = options.auth.storage;
		captured.storageKey = options.auth.storageKey;
		return { auth: {} };
	},
}));
const project = "sb-auth-auth-token";
let values: Map<string, string>;
let local: Storage;
function bridge() {
	return {
		authStorageAvailable: vi.fn(async () => true),
		authStorageMigrate: vi.fn(async (_snapshot: Record<string, string>) => undefined),
		authStorageGetItem: vi.fn(async (_key: string): Promise<string | null> => null),
		authStorageSetItem: vi.fn(
			async (_key: string, _value: string): Promise<void | false> => undefined,
		),
		authStorageRemoveItem: vi.fn(async (_key: string) => undefined),
	};
}
async function storage(api?: Partial<ReturnType<typeof bridge>>) {
	vi.stubGlobal("window", api === undefined ? {} : { electronAPI: api });
	await import("./recordlyAuth");
	return captured.storage!;
}
beforeEach(() => {
	vi.resetModules();
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "public-key");
	values = new Map();
	local = {
		get length() {
			return values.size;
		},
		key: (index) => [...values.keys()][index] ?? null,
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
		removeItem: (key) => {
			values.delete(key);
		},
		clear: () => values.clear(),
	};
	vi.stubGlobal("localStorage", local);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it.each([
	"https://kgmqmaivltdolfzjrjjs.supabase.co",
	"https://recordly.supabase.co",
])("reuses the production session and pending sign-in keys from %s", async (url) => {
	vi.stubEnv("VITE_SUPABASE_URL", url);
	const originalKey = "sb-kgmqmaivltdolfzjrjjs-auth-token";
	const pendingFlow = `${originalKey}-flow-0123456789abcdef-code-verifier`;
	const native = bridge();
	native.authStorageGetItem.mockImplementation(async (key) =>
		key === originalKey ? "saved-session" : null,
	);
	values.set(pendingFlow, "saved-verifier");

	const auth = await storage(native);

	expect(captured.storageKey).toBe(originalKey);
	expect(await auth.getItem(captured.storageKey)).toBe("saved-session");
	expect(native.authStorageMigrate).toHaveBeenCalledExactlyOnceWith({
		[pendingFlow]: "saved-verifier",
	});
});

it("migrates plaintext alias credentials to the canonical project only", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://kgmqmaivltdolfzjrjjs.supabase.co");
	const alias = "sb-recordly-auth-token";
	const flow = "-flow-0123456789abcdef-code-verifier";
	values.set(alias, "legacy");
	values.set(alias + flow, "pending");
	values.set(alias + "-unrelated", "other");
	const native = bridge();
	const auth = await storage(native);
	await auth.getItem(captured.storageKey);
	expect(native.authStorageMigrate).toHaveBeenCalledExactlyOnceWith({
		[captured.storageKey]: "legacy",
		[captured.storageKey + flow]: "pending",
	});
	expect([...values.keys()]).toEqual([alias + "-unrelated"]);
});

it("retains browser sign-in and PKCE when switching production hostnames", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co");
	const alias = "sb-recordly-auth-token";
	values.set(alias, "legacy");
	values.set(alias + "-code-verifier", "pending");
	const auth = await storage();
	expect(await auth.getItem(captured.storageKey)).toBe("legacy");
	expect(await auth.getItem(captured.storageKey + "-code-verifier")).toBe("pending");
	expect(values.has(alias)).toBe(false);
});

it("keeps the matching notice, account receipt and callback marker across a browser alias migration", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co");
	const alias = "sb-recordly-auth-token";
	const challenge = "a".repeat(43);
	const pending = `-signup-consent-${challenge}`;
	const retry = "-signup-consent-retry:account-a";
	const accepted = signupConsentMetadata({ legalAccepted: true });
	values.set(alias + "-code-verifier", "pending");
	values.set(alias + pending, JSON.stringify(accepted));
	values.set(alias + retry, JSON.stringify({ userId: "account-a", metadata: accepted }));
	values.set(alias + "-completed-callback", "1".repeat(64));
	values.set(alias + "-signup-consent-choice", "untouched");
	const auth = await storage();
	const key = captured.storageKey;
	expect(await auth.getItem(key + "-code-verifier")).toBe("pending");
	expect(await createPendingSignupConsentStore(auth, key).get(challenge)).toEqual(accepted);
	expect(await createSignupConsentRetryStore(auth, key).get("account-a")).toEqual(accepted);
	expect(await auth.getItem(key + "-completed-callback")).toBe("1".repeat(64));
	expect([...values.keys()].filter((k) => k.startsWith(alias))).toEqual([
		alias + "-signup-consent-choice",
	]);
});

it.each([
	`-signup-consent-${"a".repeat(43)}`,
	"-signup-consent-retry:account-a",
	"-completed-callback",
])("keeps a saved session and pending flow available when copying %s exceeds quota", async (suffix) => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co");
	const auth = await storage();
	const alias = "sb-recordly-auth-token";
	const key = captured.storageKey;
	const flow = "-flow-0123456789abcdef-code-verifier";
	values.set(key, "current");
	values.set(alias + suffix, "metadata");
	values.set(alias + flow, "pending");
	const write = vi.spyOn(local, "setItem").mockImplementation((name, value) => {
		if (name === key + suffix) throw new DOMException("Storage full", "QuotaExceededError");
		values.set(name, value);
	});
	expect(await auth.getItem(key)).toBe("current");
	expect(await auth.getItem(key + flow)).toBe("pending");
	expect(await auth.getItem(key)).toBe("current");
	expect(values.get(alias + suffix)).toBe("metadata");
	write.mockRestore();
	vi.resetModules();
	expect(await (await storage()).getItem(key + suffix)).toBe("metadata");
	expect(values.has(alias + suffix)).toBe(false);
});

it.each([
	"getItem",
	"setItem",
] as const)("retries browser migration after a blocked %s", async (method) => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co");
	const alias = "sb-recordly-auth-token";
	values.set(alias, "legacy");
	const auth = await storage();
	vi.spyOn(local, method).mockImplementationOnce(() => {
		throw new Error("Storage blocked");
	});
	await expect(auth.getItem(captured.storageKey)).rejects.toThrow("Storage blocked");
	expect(values.get(alias)).toBe("legacy");
	expect(await auth.getItem(captured.storageKey)).toBe("legacy");
	expect(values.has(alias)).toBe(false);
});

it("keeps the canonical browser session and never restores a stale alias on sign-out", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co");
	const auth = await storage();
	values.set("sb-recordly-auth-token", "legacy");
	values.set("sb-recordly-auth-token-user", "legacy user");
	values.set(captured.storageKey, "current");
	expect(await auth.getItem(captured.storageKey)).toBe("current");
	expect(await auth.getItem(captured.storageKey + "-user")).toBeNull();
	await auth.removeItem(captured.storageKey);
	expect(values.size).toBe(0);
});

it.each([
	"recordly",
	"kgmqmaivltdolfzjrjjs",
])("does not expose production credentials to %s on another domain", async (host) => {
	vi.stubEnv("VITE_SUPABASE_URL", `https://${host}.supabase.co.example.test`);
	values.set("sb-recordly-auth-token", "alias");
	values.set("sb-kgmqmaivltdolfzjrjjs-auth-token", "original");
	const auth = await storage();
	expect(await auth.getItem(captured.storageKey)).toBeNull();
	expect(values.size).toBe(2);
});

it.each([
	"unavailable",
	"throws",
	"incomplete",
	"migration fails",
])("keeps desktop session and PKCE values only in memory when native storage %s", async (failure) => {
	const native = bridge();
	if (failure === "unavailable") native.authStorageAvailable.mockResolvedValue(false);
	if (failure === "throws")
		native.authStorageAvailable.mockRejectedValue(new Error("OS store locked"));
	if (failure === "migration fails")
		native.authStorageMigrate.mockRejectedValue(new Error("Could not unlock"));
	const flow = `${project}-flow-0123456789abcdef-code-verifier`;
	const owned = [
		project,
		`${project}-code-verifier`,
		`${project}-user`,
		`${project}-flows-code-verifier`,
		flow,
	];
	for (const key of owned) values.set(key, "legacy-plaintext");
	values.set("sb-other-auth-token", "other-project-session");
	values.set(`${project}-signup-consent-choice`, "consent");
	const auth = await storage(failure === "incomplete" ? {} : native);
	expect(await auth.getItem(project)).toBeNull();
	for (const key of owned) {
		expect(values.has(key)).toBe(false);
		await auth.setItem(key, "memory-only");
		expect(await auth.getItem(key)).toBe("memory-only");
		expect(values.has(key)).toBe(false);
		await auth.removeItem(key);
		expect(await auth.getItem(key)).toBeNull();
	}
	expect(values.get("sb-other-auth-token")).toBe("other-project-session");
	expect(values.get(`${project}-signup-consent-choice`)).toBe("consent");
	expect(native.authStorageSetItem).not.toHaveBeenCalled();
});

it("migrates recognized project sessions and pending flows into available native storage", async () => {
	const native = bridge();
	const legacy = {
		[project]: "legacy-session",
		[`${project}-flows-code-verifier`]: '["0123456789abcdef"]',
		[`${project}-flow-0123456789abcdef-code-verifier`]: '"verifier"',
	};
	for (const [key, value] of Object.entries(legacy)) values.set(key, value);
	values.set("sb-other-auth-token", "other");
	native.authStorageGetItem.mockResolvedValue("native-session");
	const auth = await storage(native);
	expect(await auth.getItem(project)).toBe("native-session");
	expect(native.authStorageMigrate).toHaveBeenCalledExactlyOnceWith(legacy);
	for (const key of Object.keys(legacy)) expect(values.has(key)).toBe(false);
	expect(values.get("sb-other-auth-token")).toBe("other");
	await auth.setItem(project, "new-session");
	await auth.removeItem(project);
	expect(native.authStorageSetItem).toHaveBeenCalledWith(project, "new-session");
	expect(native.authStorageRemoveItem).toHaveBeenCalledWith(project);
});

it("keeps normal browser-preview persistence when no desktop bridge exists", async () => {
	values.set(project, "browser-session");
	const auth = await storage();
	expect(await auth.getItem(project)).toBe("browser-session");
	await auth.setItem(project, "new-browser-session");
	expect(values.get(project)).toBe("new-browser-session");
	await auth.removeItem(project);
	expect(values.has(project)).toBe(false);
});

it("keeps temporary sign-in in memory when the first native write cannot be encrypted", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "false");
	const native = bridge();
	native.authStorageSetItem.mockResolvedValue(false);
	const auth = await storage(native);

	expect(await auth.getItem(project)).toBeNull();
	await auth.setItem(project, "temporary-session");
	await auth.setItem(`${project}-code-verifier`, "temporary-verifier");
	expect(await auth.getItem(project)).toBe("temporary-session");
	expect(native.authStorageSetItem).toHaveBeenCalledTimes(1);
	expect(values.size).toBe(0);
	await auth.removeItem(project);
	expect(await auth.getItem(project)).toBeNull();
	expect(native.authStorageRemoveItem).not.toHaveBeenCalled();
});

it("requires encrypted storage when the first write fails in explicit flow routing mode", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const native = bridge();
	native.authStorageSetItem.mockResolvedValue(false);
	const auth = await storage(native);

	await expect(auth.setItem(project, "must-not-save")).rejects.toThrow();
	await expect(auth.getItem(project)).rejects.toThrow();
	expect(values.size).toBe(0);
});

it("never falls back to browser or memory credentials when explicit flow routing requires secure native storage", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const native = bridge();
	native.authStorageAvailable.mockResolvedValue(false);
	values.set(project, "plaintext-session");
	const auth = await storage(native);
	await expect(auth.getItem(project)).resolves.toBeNull();
	await expect(auth.getItem(project + "-code-verifier")).rejects.toThrow();
	expect(native.authStorageGetItem).not.toHaveBeenCalled();
	await expect(auth.setItem(project, "must-not-save")).rejects.toThrow();
	await expect(auth.removeItem(project)).rejects.toThrow();
	expect(values.has(project)).toBe(false);
	expect(native.authStorageSetItem).not.toHaveBeenCalled();
});

it("propagates a failed encrypted session read even when the OS reports an available keyring", async () => {
	vi.stubEnv("VITE_OAUTH_FLOW_ID_REDIRECTS", "true");
	const native = bridge();
	const locked = new Error(
		"Could not unlock saved authentication. Restart Recordly and try again.",
	);
	native.authStorageGetItem.mockRejectedValue(locked);
	const auth = await storage(native);
	await expect(auth.getItem(project)).rejects.toBe(locked);
	expect(native.authStorageRemoveItem).not.toHaveBeenCalled();
});

it("still supports desktop memory-only sign-in if browser storage is inaccessible", async () => {
	const native = bridge();
	native.authStorageAvailable.mockResolvedValue(false);
	const fail = () => {
		throw new Error("Storage blocked");
	};
	vi.stubGlobal("localStorage", {
		get length() {
			return fail();
		},
		getItem: fail,
		setItem: fail,
		removeItem: fail,
	});
	const auth = await storage(native);
	await auth.setItem(project, "memory-session");
	expect(await auth.getItem(project)).toBe("memory-session");
	await auth.removeItem(project);
	expect(await auth.getItem(project)).toBeNull();
});

it("separates a rejected session save from preflight or verifier failures", async () => {
	const { SESSION_SAVE_FAILED, SAVED_SIGN_IN_LOCKED } = await import("./savedSignIn");
	const native = bridge();
	const locked = new Error(SAVED_SIGN_IN_LOCKED);
	native.authStorageSetItem.mockRejectedValue(locked);
	const auth = await storage(native);
	await expect(auth.setItem(project, "new-session")).rejects.toMatchObject({
		message: SESSION_SAVE_FAILED,
		cause: locked,
	});
	await expect(auth.setItem(project + "-code-verifier", "verifier")).rejects.toBe(locked);
	expect(values.size).toBe(0);
});

it.each(["ENOSPC", "EDQUOT"])("keeps %s actionable on a session write", async (code) => {
	const native = bridge();
	const cause = new Error(code);
	native.authStorageSetItem.mockRejectedValue(cause);
	const auth = await storage(native);
	await expect(auth.setItem(project, "new-session")).rejects.toBe(cause);
});
