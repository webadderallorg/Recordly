import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { safeStorage } from "electron";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

const native = vi.hoisted(() => ({
	directory: "",
	isPackaged: false,
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	key: null as Buffer | null,
	readKey: vi.fn(),
	addKey: vi.fn(),
}));
vi.mock("electron", () => ({
	app: {
		getPath: () => native.directory,
		getAppPath: () => native.directory,
		get isPackaged() {
			return native.isPackaged;
		},
	},
	ipcMain: {
		handle: (name: string, handler: (...args: unknown[]) => unknown) =>
			native.handlers.set(name, handler),
	},
	safeStorage: {
		isEncryptionAvailable: () => true,
		isAsyncEncryptionAvailable: async () => true,
		decryptStringAsync: async (value: Buffer) => ({ result: value.toString() }),
		encryptStringAsync: async (value: string) => Buffer.from(value),
		getSelectedStorageBackend: () => "test",
		encryptString: (value: string) => Buffer.from(value),
		decryptString: (value: Buffer) => value.toString(),
	},
}));
vi.mock("./rendererServer", () => ({
	getPackagedRendererBaseUrl: () => "http://127.0.0.1:49152/",
}));
vi.mock("./savedSignInKeychain", () => ({
	savedSignInKeychain: () => ({ readKey: native.readKey, addKey: native.addKey }),
}));

const mainFrame = { url: "http://127.0.0.1:49152/?windowType=onboarding" };
const event = { senderFrame: mainFrame, sender: { mainFrame } };
const invoke = (name: string, ...args: unknown[]) =>
	native.handlers.get(`auth-storage:${name}`)!(event, ...args);

beforeEach(async () => {
	native.handlers.clear();
	native.isPackaged = false;
	native.key = null;
	native.readKey.mockReset().mockImplementation(() => native.key && Buffer.from(native.key));
	native.addKey.mockReset().mockImplementation((key: Buffer) => {
		if (native.key) return false;
		native.key = Buffer.from(key);
		return true;
	});
	native.directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-auth-storage-"));
	await restartAuthStorage();
});
async function restartAuthStorage() {
	vi.resetModules();
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers();
}

function usePackagedMac() {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	native.isPackaged = true;
	onTestFinished(() => Object.defineProperty(process, "platform", platform));
}
afterEach(async () => {
	vi.unstubAllEnvs();
	await fs.rm(native.directory, { recursive: true, force: true });
});

it.each([
	false,
	true,
])("recovers alias sign-ins and pending flows without restoring them after logout (canonical: %s)", async (canonical) => {
	usePackagedMac();
	const alias = "sb-recordly-auth-token";
	const project = "sb-kgmqmaivltdolfzjrjjs-auth-token";
	const flow = "-flow-0123456789abcdef-code-verifier";
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test");
	await invoke("set", alias, "legacy");
	await invoke("set", alias + "-user", "legacy user");
	await invoke("set", alias + flow, "pending");
	await invoke("set", alias + "-code-verifier", "single verifier");
	if (canonical) await invoke("set", project, "current");
	await restartAuthStorage();
	vi.stubEnv("VITE_SUPABASE_URL", "https://recordly.supabase.co/");
	expect(await invoke("get", project)).toBe(canonical ? "current" : "legacy");
	expect(await invoke("get", project + "-user")).toBe(canonical ? null : "legacy user");
	expect(await invoke("get", project + flow)).toBe("pending");
	expect(await invoke("get", project + "-flows-code-verifier")).toBe('["0123456789abcdef"]');
	expect(await invoke("get", project + "-code-verifier")).toBe("single verifier");
	await invoke("remove", project);
	await restartAuthStorage();
	expect(await invoke("get", project)).toBeNull();
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test");
	expect(await invoke("get", alias)).toBeNull();
	expect(await invoke("get", project + flow)).toBe("pending");
});

it("does not check Keychain on macOS until there are credentials to store", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	const checkEncryption = vi.spyOn(safeStorage, "isEncryptionAvailable");
	onTestFinished(() => {
		checkEncryption.mockRestore();
		Object.defineProperty(process, "platform", platform);
	});
	const key = "sb-recordlytest-auth-token";
	expect(await invoke("available")).toBe(true);
	await invoke("migrate", {});
	expect(await invoke("get", key)).toBeNull();
	await invoke("remove", key);
	expect(checkEncryption).not.toHaveBeenCalled();
	checkEncryption.mockReturnValue(false);
	expect(await invoke("set", key, "session")).toBe(false);
	await expect(
		fs.stat(path.join(native.directory, "private-auth", "session.enc")),
	).rejects.toMatchObject({ code: "ENOENT" });
	checkEncryption.mockReturnValue(true);
	await invoke("set", key, "session");
	expect(await invoke("get", key)).toBe("session");
});

it("reports denied Keychain access without replacing the saved sign-in", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	const checkEncryption = vi.spyOn(safeStorage, "isEncryptionAvailable");
	onTestFinished(() => {
		checkEncryption.mockRestore();
		Object.defineProperty(process, "platform", platform);
	});

	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "saved session");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const snapshot = await fs.readFile(file);
	checkEncryption.mockClear().mockReturnValue(false);
	expect(await invoke("available")).toBe(true);
	expect(checkEncryption).not.toHaveBeenCalled();
	await expect(invoke("get", key)).rejects.toThrow("Could not unlock saved authentication");
	await expect(invoke("set", key, "another session")).rejects.toThrow("Could not unlock");
	expect(await fs.readFile(file)).toEqual(snapshot);

	checkEncryption.mockReturnValue(true);
	expect(await invoke("get", key)).toBe("saved session");
});

it("migrates the full store and signs out without restoring legacy data on restart", async () => {
	const key = "sb-recordlytest-auth-token";
	const verifier = `${key}-code-verifier`;
	await invoke("set", key, "saved account token");
	await invoke("set", verifier, "pending code verifier");
	usePackagedMac();
	expect(await invoke("get", key)).toBe("saved account token");
	expect(await invoke("get", verifier)).toBe("pending code verifier");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const migrated = await fs.readFile(file);
	expect(migrated.includes(Buffer.from("saved account token"))).toBe(false);
	expect(native.addKey).toHaveBeenCalledOnce();

	const legacy = vi.spyOn(safeStorage, "isEncryptionAvailable").mockReturnValue(false);
	onTestFinished(() => legacy.mockRestore());
	await restartAuthStorage();
	expect(await invoke("get", key)).toBe("saved account token");
	expect(await invoke("get", verifier)).toBe("pending code verifier");
	await invoke("remove", key);
	await restartAuthStorage();
	expect(await invoke("get", key)).toBeNull();
	expect(legacy).not.toHaveBeenCalled();
});

it("keeps the old generation usable if verification through the new key fails", async () => {
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "original session");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const original = await fs.readFile(file);
	usePackagedMac();
	native.readKey
		.mockReturnValueOnce(null)
		.mockImplementationOnce(() => Buffer.from(native.key!))
		.mockReturnValueOnce(Buffer.alloc(32, 37));
	expect(await invoke("get", key)).toBe("original session");
	expect(await fs.readFile(file)).toEqual(original);
	await invoke("set", key, "refreshed session");
	expect(JSON.parse(await fs.readFile(file, "utf8")).entries[key]).toBe("refreshed session");
	await restartAuthStorage();
	expect(await invoke("get", key)).toBe("refreshed session");
	expect((await fs.readFile(file)).includes(Buffer.from("refreshed session"))).toBe(false);
});

it("never creates a new item to overwrite an existing store that Keychain cannot unlock", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	expect(await invoke("get", key)).toBeNull();
	expect(native.readKey).not.toHaveBeenCalled();
	expect(native.addKey).not.toHaveBeenCalled();
	await invoke("set", key, "saved session");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const original = await fs.readFile(file);
	native.key = null;
	native.addKey.mockClear();
	await restartAuthStorage();
	await expect(invoke("get", key)).rejects.toThrow("Could not unlock");
	await expect(invoke("set", key, "another session")).rejects.toThrow("Could not unlock");
	expect(native.addKey).not.toHaveBeenCalled();
	expect(await fs.readFile(file)).toEqual(original);
});

it("does not start a migration until the existing Keychain item unlocks", async () => {
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "old session");
	usePackagedMac();
	const legacy = vi.spyOn(safeStorage, "isEncryptionAvailable").mockReturnValue(false);
	onTestFinished(() => legacy.mockRestore());
	await expect(invoke("get", key)).rejects.toThrow("Could not unlock");
	expect(native.readKey).not.toHaveBeenCalled();
	expect(native.addKey).not.toHaveBeenCalled();
	legacy.mockReturnValue(true);
	expect(await invoke("get", key)).toBe("old session");
	expect(native.addKey).toHaveBeenCalledOnce();
});

it("freshly reads another process's generation before reading, writing or migrating", async () => {
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "old-session");
	const file = path.join(native.directory, "private-auth", "session.enc");
	await fs.writeFile(
		file,
		JSON.stringify({
			version: 1,
			entries: {
				[key]: "other-session",
				[`${key}-user`]: "other-user",
			},
		}),
	);
	expect(await invoke("get", key)).toBe("other-session");
	await invoke("migrate", { [key]: "stale-browser-session" });
	await invoke("set", `${key}-flow-worker000-code-verifier`, "new-verifier");
	expect(JSON.parse(await fs.readFile(file, "utf8")).entries).toEqual({
		[key]: "other-session",
		[`${key}-user`]: "other-user",
		[`${key}-flow-worker000-code-verifier`]: "new-verifier",
	});
	await fs.writeFile(file, "unreadable external generation");
	await expect(invoke("set", key, "must-not-replace")).rejects.toThrow("Could not unlock");
	expect(await fs.readFile(file, "utf8")).toBe("unreadable external generation");
});

it("keeps overlapping module instances and reads from replacing an in-flight writer's generation", async () => {
	const firstHandlers = new Map(native.handlers);
	const key = "sb-recordlytest-auth-token";
	const first = (name: string, ...args: unknown[]) =>
		firstHandlers.get(`auth-storage:${name}`)!(event, ...args);
	await first("set", key, "session");
	vi.resetModules();
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers();
	await invoke("get", key);
	let release!: () => void;
	let reached!: () => void;
	const held = new Promise<void>((resolve) => {
		reached = resolve;
	});
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	const originalRename = fs.rename.bind(fs);
	let paused = false;
	const rename = vi.spyOn(fs, "rename").mockImplementation(async (oldPath, newPath) => {
		if (!paused && newPath === path.join(native.directory, "private-auth", "session.enc")) {
			paused = true;
			reached();
			await blocked;
		}
		return originalRename(oldPath, newPath);
	});
	try {
		const writing = first("set", `${key}-user`, "first-user");
		await held;
		const reading = invoke("get", `${key}-user`);
		const secondWrite = invoke("set", `${key}-flow-worker000-code-verifier`, "verifier");
		release();
		await writing;
		expect(await reading).toBe("first-user");
		await secondWrite;
		expect(await first("get", `${key}-flow-worker000-code-verifier`)).toBe("verifier");
		expect(await first("get", `${key}-user`)).toBe("first-user");
	} finally {
		release();
		rename.mockRestore();
	}
});

it("persists the installed Supabase SDK's concurrent OAuth verifiers across a main-process restart", async () => {
	const storageKey = "sb-recordlytest-auth-token";
	const client = createClient("https://recordlytest.supabase.co", "test-publishable-key", {
		auth: {
			storageKey,
			persistSession: true,
			autoRefreshToken: false,
			detectSessionInUrl: false,
			flowType: "pkce",
			storage: {
				getItem: async (key) => (await invoke("get", key)) as string | null,
				setItem: async (key, value) => {
					await invoke("set", key, value);
				},
				removeItem: async (key) => {
					await invoke("remove", key);
				},
			},
		},
	});
	for (let i = 0; i < 7; i++) {
		const result = await client.auth.signInWithOAuth({
			provider: "google",
			options: { redirectTo: "recordly://auth/callback", skipBrowserRedirect: true },
		});
		expect(result.error).toBeNull();
		expect(result.data.url).toContain("code_challenge=");
	}
	await invoke("set", storageKey, "session-fixture");
	await invoke("set", `${storageKey}-user`, "user-fixture");
	await invoke("set", `${storageKey}-completed-callback`, "a".repeat(64));
	for (const letter of ["a", "b", "c", "d", "e"])
		await invoke("set", `${storageKey}-signup-consent-${letter.repeat(43)}`, "{}");
	const nextFlow = await client.auth.signInWithOAuth({
		provider: "apple",
		options: { redirectTo: "recordly://auth/callback", skipBrowserRedirect: true },
	});
	expect(nextFlow.error).toBeNull();
	expect(await invoke("get", storageKey)).toBe("session-fixture");
	expect(await invoke("get", `${storageKey}-user`)).toBe("user-fixture");
	const indexKey = `${storageKey}-flows-code-verifier`;
	const flows = JSON.parse((await invoke("get", indexKey)) as string) as string[];
	expect(flows).toHaveLength(5);
	const key = `${storageKey}-flow-${flows[0]}-code-verifier`;
	const verifier = await invoke("get", key);
	expect(verifier).toBeTruthy();
	vi.resetModules();
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers();
	expect(await invoke("get", key)).toBe(verifier);
	await invoke("remove", key);
	expect(await invoke("get", key)).toBeNull();
});

it("binds the installed SDK's actual redirect flow ID to its trusted initiating storage sender", async () => {
	const prepared = vi.fn(async (_event: unknown, _key: string) => undefined);
	const removed = vi.fn(async () => undefined);
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers({ prepareSet: prepared, didRemove: removed });
	const storageKey = "sb-recordlytest-auth-token";
	const client = createClient("https://recordlytest.supabase.co", "public-fixture", {
		auth: {
			storageKey,
			flowType: "pkce",
			persistSession: true,
			autoRefreshToken: false,
			detectSessionInUrl: false,
			experimental: { appendPkceFlowIdToRedirects: true },
			storage: {
				getItem: async (key) => (await invoke("get", key)) as string | null,
				setItem: async (key, value) => {
					await invoke("set", key, value);
				},
				removeItem: async (key) => {
					await invoke("remove", key);
				},
			},
		},
	});
	const result = await client.auth.signInWithOAuth({
		provider: "apple",
		options: {
			redirectTo: "recordly://auth/callback",
			skipBrowserRedirect: true,
		},
	});
	expect(result.error).toBeNull();
	const redirect = new URL(new URL(result.data.url!).searchParams.get("redirect_to")!);
	const flowId = redirect.searchParams.get("sb_flow_id");
	expect(flowId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
	expect(prepared).toHaveBeenCalledWith(
		event,
		`${storageKey}-flow-${flowId}-code-verifier`,
		expect.any(Array),
	);
	expect(await invoke("get", `${storageKey}-flow-${flowId}-code-verifier`)).toBeTruthy();
	await invoke("remove", `${storageKey}-flow-${flowId}-code-verifier`);
	expect(removed).toHaveBeenCalledWith(event, `${storageKey}-flow-${flowId}-code-verifier`);
});

it("rolls back new return-route registration after failed writes and tolerates cleanup failure after verifier removal", async () => {
	const rollback = vi.fn(async () => undefined);
	const prepare = vi.fn(async () => rollback);
	const removed = vi.fn(async () => {
		throw new Error("Optional route cleanup busy");
	});
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers({ prepareSet: prepare, didRemove: removed });
	const key = "sb-recordlytest-auth-token-flow-worker000-code-verifier";
	const encrypt = vi.spyOn(safeStorage, "encryptString").mockImplementationOnce(() => {
		throw new Error("Save failed");
	});
	try {
		await expect(invoke("set", key, '"verifier"')).rejects.toThrow("Save failed");
		expect(rollback).toHaveBeenCalledOnce();
		expect(await invoke("get", key)).toBeNull();
		await invoke("set", key, '"verifier"');
		await expect(invoke("remove", key)).resolves.toBeUndefined();
		expect(await invoke("get", key)).toBeNull();
	} finally {
		encrypt.mockRestore();
	}
});

it.each([
	"unrelated-key",
	"sb-recordlytest-auth-token-flow-short-code-verifier",
	`sb-recordlytest-auth-token-flow-${"x".repeat(65)}-code-verifier`,
	"sb-recordlytest-auth-token-flow-../../secret-code-verifier",
])("rejects unsupported authentication keys: %s", (key) => {
	expect(() => invoke("set", key, "value")).toThrow("Invalid authentication storage key");
});

it("continues rejecting a child frame even for a valid PKCE key", () => {
	expect(() =>
		native.handlers.get("auth-storage:set")!(
			{
				senderFrame: { url: mainFrame.url },
				sender: { mainFrame },
			},
			"sb-recordlytest-auth-token-flows-code-verifier",
			"[]",
		),
	).toThrow("main frame");
});

it("bounds pending acknowledgement records without evicting sessions or PKCE verifiers", async () => {
	const storageKey = "sb-recordlytest-auth-token";
	const verifierKey = `${storageKey}-flow-0123456789abcdef-code-verifier`;
	await invoke("set", storageKey, "session-fixture");
	await invoke("set", verifierKey, '"verifier-fixture"');
	for (const letter of ["a", "b", "c", "d", "e", "f"]) {
		await invoke(
			"set",
			`${storageKey}-signup-consent-${letter.repeat(43)}`,
			JSON.stringify({ legal_accepted: true }),
		);
	}
	expect(await invoke("get", `${storageKey}-signup-consent-${"a".repeat(43)}`)).toBeNull();
	for (const letter of ["b", "c", "d", "e", "f"])
		expect(
			await invoke("get", `${storageKey}-signup-consent-${letter.repeat(43)}`),
		).toBeTruthy();
	expect(await invoke("get", storageKey)).toBe("session-fixture");
	expect(await invoke("get", verifierKey)).toBe('"verifier-fixture"');
});

it.each([
	"sb-recordlytest-auth-token-signup-consent-short",
	`sb-recordlytest-auth-token-signup-consent-${"a".repeat(44)}`,
	"sb-recordlytest-auth-token-signup-consent-../../private-file",
])("rejects malformed pending acknowledgement key %s", (key) => {
	expect(() => invoke("set", key, "value")).toThrow("Invalid authentication storage key");
});

it("rejects oversized acknowledgement metadata without replacing authentication entries", async () => {
	const key = `sb-recordlytest-auth-token-signup-consent-${"a".repeat(43)}`;
	expect(() => invoke("set", key, "x".repeat(8193))).toThrow("acknowledgement is too large");
	expect(await invoke("get", key)).toBeNull();
});

it.each([
	"raw-code",
	"recordly://auth/callback?code=private",
	"a".repeat(63),
	"a".repeat(65),
])("rejects non-fingerprint callback bookkeeping: %s", (value) => {
	expect(() => invoke("set", "sb-recordlytest-auth-token-completed-callback", value)).toThrow(
		"Invalid completed callback fingerprint",
	);
});

it("keeps one completion marker in memory when optional persistence fails", async () => {
	const key = "sb-recordlytest-auth-token-completed-callback";
	await invoke("set", "sb-recordlytest-auth-token", "session-fixture");
	const encrypt = vi.spyOn(safeStorage, "encryptString").mockImplementationOnce(() => {
		throw new Error("Temporary storage failure");
	});
	try {
		await expect(invoke("set", key, "b".repeat(64))).rejects.toThrow(
			"Temporary storage failure",
		);
		expect(await invoke("get", key)).toBe("b".repeat(64));
		expect(await invoke("get", "sb-recordlytest-auth-token")).toBe("session-fixture");
	} finally {
		encrypt.mockRestore();
	}
});

it("keeps only the latest project completion marker without evicting credentials", async () => {
	const first = "sb-first-auth-token-completed-callback";
	const second = "sb-second-auth-token-completed-callback";
	await invoke("set", "sb-first-auth-token", "session-fixture");
	await invoke("set", first, "a".repeat(64));
	await invoke("set", second, "b".repeat(64));
	expect(await invoke("get", first)).toBeNull();
	expect(await invoke("get", second)).toBe("b".repeat(64));
	expect(await invoke("get", "sb-first-auth-token")).toBe("session-fixture");
});

it("stores a bounded encrypted consent retry receipt independently of per-flow acknowledgements", async () => {
	const key = "sb-recordlytest-auth-token-signup-consent-retry:account-a";
	const receipt = JSON.stringify([{ userId: "account-a", metadata: { legal_accepted: true } }]);
	await invoke("set", key, receipt);
	expect(await invoke("get", key)).toBe(receipt);
	expect(() => invoke("set", key, "x".repeat(8193))).toThrow("acknowledgement is too large");
	expect(await invoke("get", key)).toBe(receipt);
	await invoke("remove", key);
	expect(await invoke("get", key)).toBeNull();
});

it("bounds per-account consent retries without evicting sessions, verifiers, or flow acknowledgements", async () => {
	const prefix = "sb-recordlytest-auth-token";
	const entries = new Map<string, string>([
		[prefix, "session"],
		[`${prefix}-user`, "user"],
		[`${prefix}-code-verifier`, "legacy-verifier"],
		[`${prefix}-flows-code-verifier`, "flow-index"],
		[`${prefix}-completed-callback`, "a".repeat(64)],
	]);
	for (let n = 0; n < 5; n++) {
		entries.set(`${prefix}-flow-pending0${n}-code-verifier`, `verifier-${n}`);
		entries.set(
			`${prefix}-signup-consent-${String.fromCharCode(97 + n).repeat(43)}`,
			`consent-${n}`,
		);
	}
	for (const [key, value] of entries) await invoke("set", key, value);
	for (let n = 0; n < 6; n++)
		await invoke("set", `${prefix}-signup-consent-retry:account-${n}`, `retry-${n}`);
	expect(await invoke("get", `${prefix}-signup-consent-retry:account-0`)).toBeNull();
	for (let n = 1; n < 6; n++)
		expect(await invoke("get", `${prefix}-signup-consent-retry:account-${n}`)).toBe(
			`retry-${n}`,
		);
	for (const [key, value] of entries) {
		if (key === `${prefix}-flows-code-verifier`)
			expect(JSON.parse((await invoke("get", key)) as string)).toEqual([
				"pending00",
				"pending01",
				"pending02",
				"pending03",
				"pending04",
			]);
		else expect(await invoke("get", key)).toBe(value);
	}
	// Repair is read-only: the original bookkeeping value was not replaced.
	expect(
		JSON.parse(
			await fs.readFile(path.join(native.directory, "private-auth/session.enc"), "utf8"),
		).entries[`${prefix}-flows-code-verifier`],
	).toBe("flow-index");
});

it.each([
	"sb-recordlytest-auth-token-signup-consent-retry:",
	"sb-recordlytest-auth-token-signup-consent-retry:../other",
	`sb-recordlytest-auth-token-signup-consent-retry:${"a".repeat(129)}`,
	"sb-recordlytest-auth-token-signup-consent-retry",
])("rejects an unbounded or unscoped consent retry key %s", (key) => {
	expect(() => invoke("set", key, "value")).toThrow("Invalid authentication storage key");
});

it("fails closed on an externally corrupted retry count without replacing the encrypted store", async () => {
	const prefix = "sb-recordlytest-auth-token";
	await invoke("set", prefix, "saved-session");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const corrupt = JSON.stringify({
		version: 1,
		entries: {
			[prefix]: "saved-session",
			...Object.fromEntries(
				Array.from({ length: 6 }, (_, n) => [
					`${prefix}-signup-consent-retry:account-${n}`,
					"receipt",
				]),
			),
		},
	});
	await fs.writeFile(file, corrupt);
	await expect(invoke("set", prefix, "must-not-replace")).rejects.toThrow("Could not unlock");
	expect(await fs.readFile(file, "utf8")).toBe(corrupt);
});

it("repairs a lost flow-index update from exact persisted slots without deleting active verifiers", async () => {
	const prefix = "sb-recordlytest-auth-token";
	const first = `${prefix}-flow-flow_alice-code-verifier`;
	const second = `${prefix}-flow-flow_bob00-code-verifier`;
	const other = "sb-other-auth-token-flow-flow_other-code-verifier";
	await invoke("set", first, '"alice-verifier"');
	await invoke("set", second, '"bob-verifier"');
	await invoke("set", other, '"other-verifier"');
	await invoke(
		"set",
		`${prefix}-flows-code-verifier`,
		JSON.stringify(["flow_bob00", "flow_absent", "flow_bob00"]),
	);
	expect(JSON.parse((await invoke("get", `${prefix}-flows-code-verifier`)) as string)).toEqual([
		"flow_bob00",
		"flow_alice",
	]);
	expect(await invoke("get", first)).toBe('"alice-verifier"');
	expect(await invoke("get", second)).toBe('"bob-verifier"');
	expect(await invoke("get", other)).toBe('"other-verifier"');
	await invoke("set", `${prefix}-flows-code-verifier`, "invalid JSON");
	expect(JSON.parse((await invoke("get", `${prefix}-flows-code-verifier`)) as string)).toEqual([
		"flow_alice",
		"flow_bob00",
	]);
});

it("keeps nested project namespaces out of another project's repaired flow index", async () => {
	const prefix = "sb-a-auth-token";
	const nestedPrefix = `${prefix}-flow-nested-auth-token`;
	const ownKey = `${prefix}-flow-current0-code-verifier`;
	const nestedKey = `${nestedPrefix}-flow-abcdefgh-code-verifier`;
	await invoke("set", ownKey, '"own-verifier"');
	await invoke("set", nestedKey, '"nested-project-verifier"');
	// The broad flow-ID grammar could treat this whole suffix as one ID. Use
	// the same full greedy project-prefix parser as native route ownership.
	await invoke(
		"set",
		`${prefix}-flows-code-verifier`,
		JSON.stringify(["current0", "nested-auth-token-flow-abcdefgh"]),
	);
	expect(JSON.parse((await invoke("get", `${prefix}-flows-code-verifier`)) as string)).toEqual([
		"current0",
	]);
	expect(
		JSON.parse((await invoke("get", `${nestedPrefix}-flows-code-verifier`)) as string),
	).toEqual(["abcdefgh"]);
	expect(await invoke("get", nestedKey)).toBe('"nested-project-verifier"');
	expect(await invoke("get", ownKey)).toBe('"own-verifier"');
});

it("does not register against an empty snapshot when saved auth cannot be read", async () => {
	const prepare = vi.fn(async () => undefined);
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers({ prepareSet: prepare, didRemove: async () => undefined });
	const prefix = "sb-recordlytest-auth-token";
	await invoke("set", prefix, "session");
	prepare.mockClear();
	const file = path.join(native.directory, "private-auth/session.enc");
	await fs.writeFile(file, "corrupt saved credentials");
	await expect(
		invoke("set", `${prefix}-flow-flow_alice-code-verifier`, '"verifier"'),
	).rejects.toThrow("Could not unlock");
	expect(prepare).not.toHaveBeenCalled();
	expect(await fs.readFile(file, "utf8")).toBe("corrupt saved credentials");
});

it("holds the local registration queue through verifier commit before providing the next snapshot", async () => {
	const prepare = vi.fn(
		async (_event: unknown, _key: string, _keys?: readonly string[]) => undefined,
	);
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers({ prepareSet: prepare, didRemove: async () => undefined });
	const firstKey = "sb-recordlytest-auth-token-flow-flow_alice-code-verifier";
	const secondKey = "sb-recordlytest-auth-token-flow-flow_bob00-code-verifier";
	let release!: () => void;
	let entered!: () => void;
	const committing = new Promise<void>((resolve) => {
		entered = resolve;
	});
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const rename = fs.rename.bind(fs);
	let paused = false;
	vi.spyOn(fs, "rename").mockImplementation(async (...args) => {
		if (
			!paused &&
			String(args[1]) === path.join(native.directory, "private-auth/session.enc")
		) {
			paused = true;
			entered();
			await held;
		}
		return rename(...args);
	});
	const first = invoke("set", firstKey, '"alice-verifier"');
	await committing;
	const second = invoke("set", secondKey, '"bob-verifier"');
	try {
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(prepare).toHaveBeenCalledOnce();
		expect(prepare.mock.calls[0][2]).toEqual([]);
		release();
		await Promise.all([first, second]);
		expect(prepare.mock.calls[1][2]).toContain(firstKey);
		expect(await invoke("get", firstKey)).toBe('"alice-verifier"');
	} finally {
		release();
		await Promise.allSettled([first, second]);
	}
});

it.each([
	"same-client",
	"two-renderers",
])("keeps actual SDK concurrent starts in the native effective index (%s)", async (mode) => {
	const prefix = "sb-recordlytest-auth-token",
		indexKey = `${prefix}-flows-code-verifier`;
	let held = false,
		reads = 0,
		release!: () => void,
		gate: Promise<void>;
	const makeClient = () =>
		createClient("https://recordlytest.supabase.co", "public-fixture", {
			auth: {
				storageKey: prefix,
				flowType: "pkce",
				persistSession: true,
				autoRefreshToken: false,
				detectSessionInUrl: false,
				experimental: { appendPkceFlowIdToRedirects: true },
				storage: {
					getItem: async (key) => {
						const snapshot = (await invoke("get", key)) as string | null;
						if (held && key === indexKey) {
							if (++reads === 2) {
								held = false;
								release();
							}
							await gate;
						}
						return snapshot;
					},
					setItem: async (key, value) => {
						await invoke("set", key, value);
					},
					removeItem: async (key) => {
						await invoke("remove", key);
					},
				},
			},
		});
	const a = makeClient(),
		b = mode === "same-client" ? a : makeClient();
	await Promise.all([a.auth.initialize(), b.auth.initialize()]);
	for (let pair = 0; pair < 5; pair++) {
		reads = 0;
		gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		held = true;
		const results = await Promise.all(
			[a, b].map((client) =>
				client.auth.signInWithOAuth({
					provider: "apple",
					options: { redirectTo: "recordly://auth/callback", skipBrowserRedirect: true },
				}),
			),
		);
		expect(results.every((result) => result.error === null)).toBe(true);
		const entries = JSON.parse(
			await fs.readFile(path.join(native.directory, "private-auth/session.enc"), "utf8"),
		).entries;
		const slots = Object.keys(entries).filter((key) => key.startsWith(`${prefix}-flow-`));
		const index = JSON.parse((await invoke("get", indexKey)) as string);
		expect(index).toHaveLength(slots.length);
		expect(index.length).toBeLessThanOrEqual(5);
		for (const key of slots)
			expect(index).toContain(key.slice(`${prefix}-flow-`.length, -"-code-verifier".length));
	}
});

async function registerWithRecovery(allowed: boolean) {
	vi.resetModules();
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers(undefined, { canRecoverUnreadableStore: () => allowed });
}

it("moves a store that can never decrypt aside so a new sign-in can be saved", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "win32" });
	onTestFinished(() => Object.defineProperty(process, "platform", platform));
	await registerWithRecovery(true);
	const key = "sb-recordlytest-auth-token";
	const directory = path.join(native.directory, "private-auth");
	await fs.mkdir(directory, { recursive: true });
	await fs.writeFile(path.join(directory, "session.enc"), "written with an old profile key");
	const decrypt = vi.spyOn(safeStorage, "decryptString");
	decrypt.mockImplementation((value: Buffer) => {
		if (value.toString() === "written with an old profile key")
			throw new Error("Error while decrypting the ciphertext");
		return value.toString();
	});
	onTestFinished(() => decrypt.mockRestore());

	// Reads and sign-out treat it as signed out so the sign-in form can appear.
	expect(await invoke("get", key)).toBeNull();
	await invoke("remove", key);
	expect(await fs.readdir(directory)).not.toContainEqual(expect.stringMatching(/unreadable/));

	await invoke("set", key, "new session");

	expect(await invoke("get", key)).toBe("new session");
	const files = await fs.readdir(directory);
	const backup = files.find((name) => /^session.enc.unreadable-.+-[0-9a-f-]{36}.bak$/.test(name));
	expect(backup).toBeDefined();
	expect(await fs.readFile(path.join(directory, backup!), "utf8")).toBe(
		"written with an old profile key",
	);
});

it("keeps an unreadable store when this instance does not own the profile key", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "win32" });
	onTestFinished(() => Object.defineProperty(process, "platform", platform));
	await registerWithRecovery(false);
	const file = path.join(native.directory, "private-auth", "session.enc");
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, "primary instance session");
	await expect(invoke("get", "sb-recordlytest-auth-token")).rejects.toThrow("Could not unlock");

	await expect(invoke("set", "sb-recordlytest-auth-token", "x")).rejects.toThrow(
		"Could not unlock",
	);
	expect(await fs.readFile(file, "utf8")).toBe("primary instance session");
	expect(await fs.readdir(path.dirname(file))).not.toContainEqual(
		expect.stringMatching(/unreadable/),
	);
});

it("never moves a macOS store aside after a Keychain denial", async () => {
	native.isPackaged = true;
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	onTestFinished(() => Object.defineProperty(process, "platform", platform));
	await registerWithRecovery(true);
	const file = path.join(native.directory, "private-auth", "session.enc");
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, "keychain protected session");
	const decrypt = vi.spyOn(safeStorage, "decryptString").mockImplementationOnce(() => {
		throw new Error("Keychain access denied");
	});
	onTestFinished(() => decrypt.mockRestore());

	await expect(invoke("set", "sb-recordlytest-auth-token", "x")).rejects.toThrow(
		"Could not unlock",
	);
	expect(await fs.readFile(file, "utf8")).toBe("keychain protected session");
});

it("does not move aside a store that decrypts but fails validation", async () => {
	await registerWithRecovery(true);
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "saved");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const unsupported = JSON.stringify({ version: 2, entries: {} });
	await fs.writeFile(file, unsupported);
	await expect(invoke("set", key, "x")).rejects.toThrow("Could not unlock");
	expect(await fs.readFile(file, "utf8")).toBe(unsupported);
});

it("recovers a dev Mac session through async safeStorage when sync decryption fails", async () => {
	usePackagedMac();
	native.isPackaged = false;
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "existing");
	const decrypt = vi.spyOn(safeStorage, "decryptString").mockImplementation(() => {
		throw new Error("sync decryption failed");
	});
	onTestFinished(() => decrypt.mockRestore());
	expect(await invoke("get", key)).toBe("existing");
	await invoke("set", key + "-code-verifier", "new verifier");
	decrypt.mockRestore();
	await restartAuthStorage();
	expect(await invoke("get", key)).toBe("existing");
	expect(await invoke("get", key + "-code-verifier")).toBe("new verifier");
});

it("preserves the encrypted dev store if neither Mac encryptor can unlock it", async () => {
	usePackagedMac();
	native.isPackaged = false;
	await registerWithRecovery(true);
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "existing");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const before = await fs.readFile(file);
	const syncRead = vi.spyOn(safeStorage, "decryptString").mockImplementation(() => {
		throw new Error("locked");
	});
	const asyncRead = vi
		.spyOn(safeStorage, "decryptStringAsync")
		.mockRejectedValue(Object.assign(new Error("Keychain item missing"), { code: "ENOENT" }));
	onTestFinished(() => {
		syncRead.mockRestore();
		asyncRead.mockRestore();
	});
	await expect(invoke("set", key + "-code-verifier", "pending")).rejects.toThrow(
		"[auth-store:decrypt] Could not unlock saved authentication",
	);
	expect(await fs.readFile(file)).toEqual(before);
});

it("recovers a packaged Mac session after a stale Keychain read without restarting", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "original");
	await restartAuthStorage();
	native.readKey.mockReturnValueOnce(Buffer.alloc(32, 19));
	await expect(invoke("get", key)).rejects.toThrow("Could not unlock");
	expect(await invoke("get", key)).toBe("original");
	await invoke("set", key + "-code-verifier", "next");
	await restartAuthStorage();
	expect(await invoke("get", key + "-code-verifier")).toBe("next");
});

it("can sign out with the authenticated cached key when Keychain locks", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "original");
	await invoke("set", key + "-code-verifier", "pending");
	const saved = native.key;
	native.key = null;
	await invoke("remove", key);
	native.key = saved;
	await restartAuthStorage();
	expect(await invoke("get", key)).toBeNull();
	expect(await invoke("get", key + "-code-verifier")).toBe("pending");
});

it("retains a rotated session across a temporary Keychain denial without accepting another login", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	const session = (sub: string, id: string, refresh: string) => {
		const claims = Buffer.from(JSON.stringify({ sub, session_id: id })).toString("base64url");
		return JSON.stringify({
			access_token: `header.${claims}.signature`,
			refresh_token: refresh,
		});
	};
	await invoke("set", key, session("user", "same", "old"));
	const saved = native.key;
	native.key = null;
	const rotated = session("user", "same", "new");
	await invoke("set", key, rotated);
	for (const other of [
		session("user", "different", "new"),
		session("other", "same", "new"),
		"invalid",
	]) {
		await expect(invoke("set", key, other)).rejects.toThrow("Could not unlock");
	}
	native.key = saved;
	await restartAuthStorage();
	expect(await invoke("get", key)).toBe(rotated);
});

it("never commits a packaged Mac session with a key that Keychain can no longer supply", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "original");
	const file = path.join(native.directory, "private-auth", "session.enc");
	const original = await fs.readFile(file);
	const savedKey = native.key;
	native.key = null;
	await expect(invoke("set", key + "-code-verifier", "next")).rejects.toThrow("Could not unlock");
	expect(await fs.readFile(file)).toEqual(original);
	native.key = savedKey;
	expect(await invoke("get", key)).toBe("original");
});

it.each([
	"missing",
	"replaced",
])("protects a packaged Mac session when its executable is %s", async (change) => {
	usePackagedMac();
	const originalPath = process.execPath;
	const binary = path.join(native.directory, "Recordly");
	await fs.writeFile(binary, "running");
	process.execPath = binary;
	try {
		await restartAuthStorage();
		const key = "sb-recordlytest-auth-token";
		await invoke("set", key, "saved");
		const file = path.join(native.directory, "private-auth", "session.enc");
		const original = await fs.readFile(file);
		await fs.rename(binary, binary + ".old");
		if (change === "replaced") await fs.writeFile(binary, "new");
		native.readKey.mockClear();
		await expect(invoke("get", key)).rejects.toThrow("[auth-store:runtime-replaced]");
		await expect(invoke("set", key, "updated")).rejects.toThrow(
			"[auth-store:runtime-replaced]",
		);
		expect(native.readKey).not.toHaveBeenCalled();
		expect(await fs.readFile(file)).toEqual(original);
		if (change === "replaced") {
			await restartAuthStorage();
			expect(await invoke("get", key)).toBe("saved");
		}
	} finally {
		process.execPath = originalPath;
	}
});

it("requires a fresh Keychain read before a packaged sign-in consumes a code", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	await invoke("set", key, "original");
	const saved = native.key;
	native.key = null;
	expect(await invoke("get", key)).toBe("original");
	await expect(invoke("get", key, true)).rejects.toThrow("Could not unlock");
	native.key = saved;
	expect(await invoke("get", key, true)).toBe("original");
});

it("allows a temporary first sign-in only without secure flow routing", async () => {
	usePackagedMac();
	const key = "sb-recordlytest-auth-token";
	native.readKey.mockImplementation(() => {
		throw new Error("denied");
	});
	expect(await invoke("get", key, true)).toBeNull();
	expect(await invoke("set", key, "temporary")).toBe(false);
	expect(await invoke("get", key)).toBeNull();
});

it("checks first sign-in key access without writing an empty session for routed flows", async () => {
	usePackagedMac();
	const { registerAuthStorageHandlers } = await import("./authStorage");
	registerAuthStorageHandlers({ prepareSet: vi.fn(), didRemove: vi.fn() });
	native.readKey.mockImplementationOnce(() => {
		throw new Error("denied");
	});
	await expect(invoke("get", "sb-recordlytest-auth-token", true)).rejects.toThrow(
		"Could not unlock",
	);
	await expect(
		fs.stat(path.join(native.directory, "private-auth", "session.enc")),
	).rejects.toMatchObject({ code: "ENOENT" });
});
