import { afterEach, expect, it, vi } from "vitest";

let cleanup: (() => void) | undefined;
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useCallback: (fn: unknown) => fn,
	useRef: (current: unknown) => ({ current }),
	useState: (value: unknown) => [value, () => {}],
	useEffect: (effect: () => () => void) => {
		cleanup = effect();
	},
}));

afterEach(() => {
	cleanup?.();
	vi.useRealTimers();
	vi.resetModules();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

async function mountWithExpiredSession({ lifetime = 3600, clockAhead = 0, dev = false } = {}) {
	vi.useFakeTimers({
		toFake: [
			"performance",
			"Date",
			"setInterval",
			"clearInterval",
			"setTimeout",
			"clearTimeout",
		],
	});
	vi.stubEnv("DEV", dev);
	vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.test");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture");
	const session = (n: number) => ({
		user: { id: "alice" },
		access_token: `access-${n}`,
		refresh_token: `refresh-${n}`,
		expires_in: lifetime,
		expires_at: Math.floor(Date.now() / 1000) + (n === 0 ? -60 : lifetime - clockAhead),
		token_type: "bearer",
	});
	const storage = new Map([["sb-auth-auth-token", JSON.stringify(session(0))]]);
	vi.stubGlobal("window", {
		electronAPI: {
			authStorageAvailable: async () => true,
			authStorageMigrate: async () => {},
			authStorageGetItem: async (key: string) => storage.get(key) ?? null,
			authStorageSetItem: async (key: string, value: string) => {
				storage.set(key, value);
			},
			authStorageRemoveItem: async (key: string) => storage.delete(key),
			onAuthCallbackUrl: () => () => {},
			getPendingAuthCallbackUrl: async () => undefined,
		},
	});
	let rotations = 0;
	vi.stubGlobal("fetch", async (url: string) => {
		expect(url).toContain("/auth/v1/token?grant_type=refresh_token");
		// Bound a regression without relying on timers or contacting Supabase.
		if (++rotations > 8) return Response.json({ message: "stop" }, { status: 400 });
		return Response.json(session(rotations));
	});
	const { useRecordlyAuth } = await import("./useRecordlyAuth");
	useRecordlyAuth();
	await vi.advanceTimersByTimeAsync(1);
	return () => rotations;
}

it("does not recursively renew a session from auth event listeners", async () => {
	const rotations = await mountWithExpiredSession({ lifetime: 60, clockAhead: 120, dev: true });
	expect(rotations()).toBeGreaterThan(0);
	expect(rotations()).toBeLessThanOrEqual(2);
});

it("renews once per lifetime even when the device clock is over an hour fast", async () => {
	const rotations = await mountWithExpiredSession({ clockAhead: 3660 });
	await vi.advanceTimersByTimeAsync(50 * 60_000);
	expect(rotations()).toBe(1);
	await vi.advanceTimersByTimeAsync(10 * 60_000);
	expect(rotations()).toBe(2);
});

it("preserves the server deadline for a normal session with minor clock drift", async () => {
	const rotations = await mountWithExpiredSession({ clockAhead: 60 });
	await vi.advanceTimersByTimeAsync(56 * 60_000);
	expect(rotations()).toBe(1);
	await vi.advanceTimersByTimeAsync(90_000);
	expect(rotations()).toBe(2);
});

it.each([
	3_480_000, 1_800_000,
])("rotates a translated deadline after a %i ms clock correction late in a session", async (correction) => {
	const rotations = await mountWithExpiredSession({ clockAhead: 3480 });
	await vi.advanceTimersByTimeAsync(57 * 60_000);
	expect(rotations()).toBe(1);
	vi.setSystemTime(Date.now() - correction);
	const { recordlyAuth } = await import("../../lib/auth/recordlyAuth");
	await recordlyAuth!.auth.getSession();
	expect(rotations()).toBe(2);
	await recordlyAuth!.auth.getSession();
	expect(rotations()).toBe(2);
});
