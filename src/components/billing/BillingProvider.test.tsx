import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRecordlyAuth } from "@/components/auth/useRecordlyAuth";
import { BillingSessionProvider } from "./BillingProvider";

const state = vi.hoisted(() => ({
	slots: [] as { value?: unknown; deps?: readonly unknown[]; cleanup?: () => void }[],
	index: 0,
	effects: [] as (() => void)[],
	auth: { user: { id: "alice" }, accessToken: "token-1", loading: false } as {
		user: { id: string } | null;
		accessToken: string | null;
		loading: boolean;
	},
	read: vi.fn(),
}));
const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
	a !== undefined &&
	b !== undefined &&
	a.length === b.length &&
	a.every((v, i) => Object.is(v, b[i]));
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useState: (initial: unknown) => {
		const i = state.index++;
		state.slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
		return [
			state.slots[i].value,
			(next: unknown) => {
				state.slots[i].value =
					typeof next === "function" ? next(state.slots[i].value) : next;
			},
		];
	},
	useRef: (initial: unknown) => {
		const i = state.index++;
		state.slots[i] ??= { value: { current: initial } };
		return state.slots[i].value;
	},
	useMemo: (factory: () => unknown, deps: readonly unknown[]) => {
		const i = state.index++;
		if (!same(state.slots[i]?.deps, deps)) state.slots[i] = { value: factory(), deps };
		return state.slots[i].value;
	},
	useCallback: (callback: unknown, deps: readonly unknown[]) => {
		const i = state.index++;
		if (!same(state.slots[i]?.deps, deps)) state.slots[i] = { value: callback, deps };
		return state.slots[i].value;
	},
	useLayoutEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
		const i = state.index++;
		if (same(state.slots[i]?.deps, deps)) return;
		const cleanup = state.slots[i]?.cleanup;
		state.slots[i] = { deps };
		state.effects.push(() => {
			cleanup?.();
			const next = effect();
			if (typeof next === "function") state.slots[i].cleanup = next;
		});
	},
	useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
		const i = state.index++;
		if (same(state.slots[i]?.deps, deps)) return;
		const cleanup = state.slots[i]?.cleanup;
		state.slots[i] = { deps };
		state.effects.push(() => {
			cleanup?.();
			const next = effect();
			if (typeof next === "function") state.slots[i].cleanup = next;
		});
	},
}));
vi.mock("@/components/auth/useRecordlyAuth", () => ({ useRecordlyAuth: () => state.auth }));
vi.mock("@/contexts/I18nContext", () => ({
	translate: (_key: string, fallback: string) => fallback,
}));
vi.mock("@/components/video-editor/cloud/endpoint", () => ({
	CLOUD_SHARE_ENDPOINT: "https://cloud.test",
}));
vi.mock("@/components/video-editor/cloud/cloudBillingReads", () => ({
	getFreshCloudBillingRead: () => undefined,
	readCloudBilling: (...args: unknown[]) => state.read(...args),
	invalidateCloudBillingReads: vi.fn(),
}));
vi.mock("@/components/video-editor/cloud/shareCapacity", () => ({
	subscribeShareCapacityChanges: () => () => undefined,
}));
vi.mock("./usageCache", () => ({ readUsageCache: () => null, writeUsageCache: vi.fn() }));
vi.mock("@/lib/auth/recoverBillingSession", () => ({ recoverBillingSession: vi.fn() }));

const price = { interval: "monthly", currency: "usd", unitAmount: 900 };
const catalog = {
	success: true,
	prices: [price],
	limits: {
		freeRecordingLimit: 5,
		freeMaxRecordingBytes: 1e9,
		plusMaxRecordingBytes: 1e10,
		storageLimitBytes: null,
	},
};
const status = (plan = "pro") => ({
	success: true,
	billing: {
		plan,
		subscriptionStatus: plan === "pro" ? "active" : null,
		currentPeriodEnd: null,
		cancelAtPeriodEnd: false,
		checkoutAvailable: true,
		checkoutIntervals: ["monthly"],
		portalAvailable: false,
		prices: [price],
	},
	usage: {
		recordings: 1,
		recordingLimit: plan === "pro" ? null : 5,
		maxRecordingBytes: 1e9,
		storageBytes: 100,
		storageLimitBytes: plan === "pro" ? null : 1e11,
	},
});
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
const flush = async () => {
	for (let i = 0; i < 12; i++) await Promise.resolve();
};
function renderProvider() {
	state.index = 0;
	const result = BillingSessionProvider({ auth: useRecordlyAuth(), children: null });
	for (const effect of state.effects.splice(0)) effect();
	return result.props;
}
function render() {
	return renderProvider().value;
}

beforeEach(() => {
	state.slots = [];
	state.index = 0;
	state.effects = [];
	state.auth = { user: { id: "alice" }, accessToken: "token-1", loading: false };
	state.read
		.mockReset()
		.mockImplementation(async (_endpoint, action) =>
			action === "catalog" ? catalog : status(),
		);
	vi.useFakeTimers();
	vi.stubGlobal("window", {
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		electronAPI: { cloudBilling: vi.fn(), cloudBillingCancel: vi.fn(async () => undefined) },
	});
	vi.stubGlobal("document", {
		visibilityState: "visible",
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	});
});
afterEach(() => {
	for (const slot of state.slots) slot.cleanup?.();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("starts the public catalog before session restore and keeps the pending read across sign-in", async () => {
	const pendingCatalog = deferred<typeof catalog>();
	state.read.mockImplementation((_endpoint, action) =>
		action === "catalog" ? pendingCatalog.promise : Promise.resolve(status("free")),
	);
	state.auth = { user: null, accessToken: null, loading: true };
	render();
	expect(state.read).toHaveBeenCalledExactlyOnceWith(
		"https://cloud.test",
		"catalog",
		undefined,
		false,
	);

	state.auth = { user: { id: "alice" }, accessToken: "token-1", loading: false };
	render();
	expect(state.read.mock.calls.filter(([, action]) => action === "catalog")).toHaveLength(1);
	pendingCatalog.resolve(catalog);
	await flush();
	expect(render().catalog.prices).toEqual(catalog.prices);
});

it("retains a verified plan immediately and during a same-account token refresh", async () => {
	render();
	await flush();
	expect(render().status.billing.plan).toBe("pro");
	const newer = deferred<ReturnType<typeof status>>();
	state.read.mockImplementation((_endpoint, action) =>
		action === "catalog" ? Promise.resolve(catalog) : newer.promise,
	);
	state.auth = { ...state.auth, accessToken: "token-2" };
	expect(render().status.billing.plan).toBe("pro");
	expect(render().status.billing.plan).toBe("pro");
	newer.resolve(status());
	await flush();
	expect(render().status.billing.plan).toBe("pro");
});

it.each([
	false,
	true,
])("waits for the first sync after an inactive or failed read (failed: %s)", async (failed) => {
	const grant = { state: "active", installation: "12345678" };
	const initialRead = Promise.withResolvers<{ state: "inactive" }>();
	const initialSync = deferred<typeof grant>();
	const desktopLicense = vi
		.fn()
		.mockReturnValueOnce(initialRead.promise)
		.mockReturnValueOnce(initialSync.promise);
	Object.assign(window.electronAPI, { desktopLicense });
	Object.assign(window, { setInterval, clearInterval });
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);

	render();
	await flush();
	const pending = render();
	expect(pending.loading).toBe(false);
	expect(pending.status.billing.plan).toBe("free");
	expect(pending.desktopLicense.loading).toBe(true);

	if (failed) initialRead.reject(new Error("Desktop bridge read failed"));
	else initialRead.resolve({ state: "inactive" });
	await flush();
	expect(desktopLicense).toHaveBeenLastCalledWith(expect.objectContaining({ action: "sync" }));
	expect(render().desktopLicense.loading).toBe(true);

	initialSync.resolve(grant);
	await flush();
	expect(render().desktopLicense).toMatchObject({ loading: false, result: grant });
});

it("retries an initial sync superseded by an unsuccessful restore without showing Upgrade", async () => {
	const grant = { state: "active", installation: "12345678" };
	const initialSync = deferred<typeof grant>();
	const restore = Promise.withResolvers<never>();
	const retry = deferred<typeof grant>();
	const desktopLicense = vi
		.fn()
		.mockResolvedValueOnce({ state: "inactive", error: "unavailable" })
		.mockReturnValueOnce(initialSync.promise)
		.mockReturnValueOnce(restore.promise)
		.mockReturnValueOnce(retry.promise);
	Object.assign(window.electronAPI, { desktopLicense });
	Object.assign(window, { setInterval, clearInterval });

	render();
	await flush();
	expect(desktopLicense).toHaveBeenCalledTimes(2);
	const pending = render().desktopLicense.run("sync");
	initialSync.resolve(grant);
	await flush();
	expect(render().desktopLicense).toMatchObject({ loading: true, busy: true });

	restore.reject(new Error("Desktop restore failed"));
	await pending;
	await flush();
	expect(desktopLicense).toHaveBeenCalledTimes(4);
	expect(render().desktopLicense).toMatchObject({ loading: true, busy: false });

	retry.resolve(grant);
	await flush();
	expect(render().desktopLicense).toMatchObject({ loading: false, result: grant });
});

it("tracks an opened checkout after token rotation without reusing the expired token", async () => {
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);
	render();
	await flush();
	const billing = render();
	const checkout = deferred<{ success: boolean }>();
	vi.mocked(window.electronAPI.cloudBilling).mockReturnValue(checkout.promise);
	const pending = billing.startBilling("checkout");
	state.auth = { ...state.auth, accessToken: "token-2" };
	render();
	await flush();
	render();
	const oldReads = state.read.mock.calls.filter(
		(args) => args[1] === "status" && args[2] === "token-1",
	).length;
	checkout.resolve({ success: true });
	await pending;
	expect(render().awaitingCheckout).toBe(true);
	expect(render().pendingCheckoutInterval).toBe("monthly");
	await vi.advanceTimersByTimeAsync(2000);
	await flush();
	expect(
		state.read.mock.calls.filter((args) => args[1] === "status" && args[2] === "token-1"),
	).toHaveLength(oldReads);
	expect(
		state.read.mock.calls.some(
			(args) => args[1] === "status" && args[2] === "token-2" && args[3] === true,
		),
	).toBe(true);
});

it("hides the prior account immediately and rejects a stale status response", async () => {
	const old = deferred<ReturnType<typeof status>>();
	state.read.mockImplementation((_endpoint, action, token) =>
		action === "catalog"
			? Promise.resolve(catalog)
			: token === "token-1"
				? old.promise
				: Promise.resolve(status("free")),
	);
	render();
	state.auth = { user: { id: "bob" }, accessToken: "bob-token", loading: false };
	expect(render().status).toBeNull();
	await flush();
	expect(render().status.billing.plan).toBe("free");
	old.resolve(status());
	await flush();
	expect(render().status.billing.plan).toBe("free");
});

it("does not apply checkout completion after leaving and returning to the same account", async () => {
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);
	render();
	await flush();
	const checkout = deferred<{ success: boolean }>();
	vi.mocked(window.electronAPI.cloudBilling).mockReturnValue(checkout.promise);
	const pending = render().startBilling("checkout");
	state.auth = { user: { id: "bob" }, accessToken: "bob-token", loading: false };
	render();
	await flush();
	render();
	state.auth = { user: { id: "alice" }, accessToken: "token-1", loading: false };
	render();
	await flush();
	render();
	checkout.resolve({ success: true });
	await pending;
	expect(render().awaitingCheckout).toBe(false);
});

it("isolates busy checkout operations and does not let an old account clear the new account's operation", async () => {
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);
	render();
	await flush();
	const first = deferred<{ success: boolean }>();
	const second = deferred<{ success: boolean }>();
	vi.mocked(window.electronAPI.cloudBilling)
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(second.promise);
	const old = render().startBilling("checkout");
	state.auth = { user: { id: "bob" }, accessToken: "bob-token", loading: false };
	expect(render().busy).toBeNull();
	await flush();
	const current = render().startBilling("checkout");
	expect(render().busy).toBe("checkout");
	first.resolve({ success: true });
	await old;
	expect(render().busy).toBe("checkout");
	second.resolve({ success: true });
	await current;
	expect(render().busy).toBeNull();
	expect(render().awaitingCheckout).toBe(true);
});

it.each([
	"sync",
	"transfer",
])("keeps %s pending through focus and token refresh", async (action) => {
	const events = new EventTarget();
	const desktopLicense = vi.fn().mockResolvedValue({ state: "inactive" });
	Object.assign(window, {
		addEventListener: events.addEventListener.bind(events),
		removeEventListener: events.removeEventListener.bind(events),
		setInterval,
		clearInterval,
	});
	Object.assign(window.electronAPI, { desktopLicense });
	render();
	await flush();
	const grant = deferred<{ state: string }>();
	desktopLicense.mockClear().mockReturnValueOnce(grant.promise);
	const job = render().desktopLicense.run(action);
	state.auth.accessToken = "rotated";
	expect(render().desktopLicense.busy).toBe(true);
	events.dispatchEvent(new Event("focus"));
	events.dispatchEvent(new Event("online"));
	await render().desktopLicense.run("sync");
	expect(desktopLicense).toHaveBeenCalledTimes(1);
	grant.resolve({ state: "active" });
	await job;
	expect(render().desktopLicense).toMatchObject({ busy: false, result: { state: "active" } });
	await render().desktopLicense.run("sync");
	expect(desktopLicense).toHaveBeenLastCalledWith(expect.objectContaining({ token: "rotated" }));
});

it("starts a new polling window for a second desktop checkout on the same account", async () => {
	const desktopLicense = vi.fn().mockResolvedValue({ state: "inactive", checkoutReady: true });
	const cloudBilling = vi.fn().mockResolvedValue({ success: true });
	Object.assign(window, { setTimeout, clearTimeout, setInterval, clearInterval });
	Object.assign(window.electronAPI, {
		desktopLicense,
		cloudBilling,
		isOfficialRelease: async () => true,
	});
	const free = status("free");
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog"
			? catalog
			: { ...free, billing: { ...free.billing, desktopOffer: "usd69-v1" } },
	);
	render();
	await flush();
	await render().startBilling("desktop", undefined, 1);
	render();
	await vi.advanceTimersByTimeAsync(110_000);
	await render().startBilling("desktop", undefined, 3);
	render();
	expect(cloudBilling).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(15_000);
	desktopLicense.mockClear();
	await vi.advanceTimersByTimeAsync(5_000);
	expect(desktopLicense).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ action: "sync", account: "alice" }),
	);
});

it("rechecks eligibility after a checkout conflict without repeating the purchase", async () => {
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);
	render();
	await flush();
	vi.mocked(window.electronAPI.cloudBilling).mockResolvedValueOnce({
		success: false,
		httpStatus: 409,
		error: "Already in progress",
	});
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("pro"),
	);
	await render().startBilling("checkout");
	expect(render().status.billing.plan).toBe("pro");
	expect(window.electronAPI.cloudBilling).toHaveBeenCalledOnce();
	expect(render().awaitingCheckout).toBe(false);
});

it("rechecks a conflicted checkout after a pre-conflict usage read finishes", async () => {
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("free"),
	);
	render();
	await flush();
	const stale = deferred<ReturnType<typeof status>>();
	state.read.mockImplementation((_endpoint, action) =>
		action === "catalog" ? Promise.resolve(catalog) : stale.promise,
	);
	const billing = render();
	const pending = billing.refresh();
	vi.mocked(window.electronAPI.cloudBilling).mockResolvedValueOnce({
		success: false,
		httpStatus: 409,
		error: "Already in progress",
	});
	const checkout = billing.startBilling("checkout");
	await flush();
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog" ? catalog : status("pro"),
	);
	stale.resolve(status("free"));
	await Promise.all([pending, checkout]);
	expect(render().status.billing.plan).toBe("pro");
	expect(window.electronAPI.cloudBilling).toHaveBeenCalledOnce();
});

it("uses the signed-in price for checkout and clears it on account switch", async () => {
	const desktopLicense = vi.fn().mockResolvedValue({ state: "inactive", checkoutReady: true });
	const cloudBilling = vi.fn().mockResolvedValue({ success: true });
	Object.assign(window, { setTimeout, clearTimeout, setInterval, clearInterval });
	Object.assign(window.electronAPI, {
		desktopLicense,
		cloudBilling,
		isOfficialRelease: async () => true,
	});
	const free = status("free");
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog"
			? { ...catalog, desktopPricingTest: "price-v3" }
			: {
					...free,
					billing: {
						...free.billing,
						desktopOffer: "usd79-v2",
						desktopVariant: "usd79-v2",
					},
				},
	);
	render();
	await flush();
	await render().startBilling("desktop", undefined, 1);
	expect(cloudBilling).toHaveBeenCalledWith(
		expect.objectContaining({ account: "alice", total: 7900 }),
	);
	state.auth.user = { id: "bob" };
	state.auth.accessToken = "token-2";
	expect(render().status).toBeNull();
	await render().startBilling("desktop", undefined, 1);
	expect(cloudBilling).toHaveBeenCalledTimes(1);
});

it.each([
	1, 3,
])("waits for the specific paid order before displaying allocation for %i devices", async (devices) => {
	const storage = new Map<string, unknown>();
	vi.stubGlobal("electronAPI", window.electronAPI);
	Object.assign(window.electronAPI, {
		getAppSetting: (key: string) => storage.get(key),
		setAppSetting: (key: string, value: unknown, expected?: { value: unknown }) => {
			if (expected) expect(storage.get(key)).toEqual(expected.value);
			storage.set(key, value);
			return true;
		},
	});
	vi.stubGlobal("localStorage", undefined);
	const order = "a".repeat(32);
	const purchase = { id: order, devices, created: 1797470000, remaining: devices - 1 };
	const desktopLicense = vi.fn().mockResolvedValue({ state: "active", installation: "12345678" });
	const cloudBilling = vi
		.fn()
		.mockResolvedValueOnce({ success: true, order })
		.mockResolvedValueOnce({ success: true, purchase: null })
		.mockResolvedValueOnce({ success: true, purchase });
	Object.assign(window, { setTimeout, clearTimeout, setInterval, clearInterval });
	Object.assign(window.electronAPI, {
		desktopLicense,
		cloudBilling,
		isOfficialRelease: async () => true,
	});
	const active = status("pro");
	state.read.mockImplementation(async (_endpoint, action) =>
		action === "catalog"
			? catalog
			: {
					...active,
					billing: {
						...active.billing,
						desktopVariant: "usd79-v2",
						desktopOffer: "usd79-v2",
					},
				},
	);
	render();
	await flush();
	await render().startBilling("desktop", undefined, devices);
	expect(cloudBilling).toHaveBeenCalledWith(
		expect.objectContaining({ action: "desktop", total: devices === 1 ? 7900 : 17700 }),
	);
	render();
	await vi.advanceTimersByTimeAsync(5000);
	expect(cloudBilling).toHaveBeenLastCalledWith(
		expect.objectContaining({ action: "purchase", order, account: "alice" }),
	);
	expect(renderProvider().children[1]).toBeFalsy();
	expect(storage.size).toBe(1);
	// Reopen the app with the same account while the payment is processing.
	for (const slot of state.slots) slot.cleanup?.();
	state.slots = [];
	render();
	await flush();
	render().manageDevices();
	const manage = renderProvider().children[1];
	await vi.advanceTimersByTimeAsync(5000);
	manage.props.close();
	expect([...storage.values()]).toEqual([null]);
	desktopLicense.mockClear().mockResolvedValueOnce({ state: "inactive", error: "unavailable" });
	const dialog = renderProvider().children[1];
	if (devices === 1) expect(dialog).toBeFalsy();
	else expect(dialog.props.purchase).toEqual(purchase);
	await vi.advanceTimersByTimeAsync(4999);
	expect(desktopLicense).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(desktopLicense).toHaveBeenCalledTimes(2);
	render();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(desktopLicense).toHaveBeenCalledTimes(2);
	expect(cloudBilling).toHaveBeenCalledTimes(3);
	state.auth.user = { id: "bob" };
	expect(renderProvider().children[1]).toBeFalsy();
});
