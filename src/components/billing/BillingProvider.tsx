import type { User } from "@supabase/supabase-js";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useRecordlyAuth } from "@/components/auth/useRecordlyAuth";
import {
	getFreshCloudBillingRead,
	invalidateCloudBillingReads,
	readCloudBilling,
} from "@/components/video-editor/cloud/cloudBillingReads";
import {
	CLOUD_SHARE_ENDPOINT,
	PUBLIC_BILLING_ENDPOINT,
} from "@/components/video-editor/cloud/endpoint";
import { readPublicPrices } from "@/components/video-editor/cloud/publicPricingCache";
import { subscribeShareCapacityChanges } from "@/components/video-editor/cloud/shareCapacity";
import { translate } from "@/contexts/I18nContext";
import { hasElectronAppSettings, loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { recoverBillingSession } from "@/lib/auth/recoverBillingSession";
import {
	type CloudBillingInterval,
	type DesktopVariant,
	parseCloudBillingCatalog,
	parseCloudBillingStatus,
	verifiedDesktopPrice,
} from "@/types/cloudBilling";
import { type DesktopPurchase, type DeviceRequest, isOrder } from "@/types/desktopDevices";
import { DeviceDialog } from "./DeviceDialog";
import { canBuyDesktop, desktopQuote, hasVerifiedCheckoutPrice } from "./pricingOffer";
import { type CachedCloudUsage, readUsageCache, writeUsageCache } from "./usageCache";
import { useDesktopLicense } from "./useDesktopLicense";

type Status = ReturnType<typeof parseCloudBillingStatus>;
type Catalog = ReturnType<typeof parseCloudBillingCatalog>;
type AccountOwner = { userId: string | undefined };
const usePublicPreviewCatalog =
	import.meta.env.DEV && !import.meta.env.VITE_CLOUD_SHARE_ENDPOINT?.trim();

type LegacyUsage = { recordings: number; storageBytes: number };

/** What the user was doing when Cloud was offered; the modal leads with it. */
export type UpgradeReason = "share" | "commercial" | "redact" | "general";
const UPGRADE_REASONS = new Set<UpgradeReason>(["share", "commercial", "redact", "general"]);

interface BillingContextValue {
	manageDevices?: () => void;
	recordPricingView: (variant: DesktopVariant) => void;
	desktopLicense?: ReturnType<typeof useDesktopLicense>;
	officialRelease: boolean;
	isMac: boolean;
	status: Status | null;
	catalog: Catalog | null;
	previewCatalog: Catalog | null;
	initialPrices?: Catalog | null;
	catalogLoading: boolean;
	fallbackUsage: LegacyUsage | null;
	usagePreview: CachedCloudUsage | null;
	loading: boolean;
	error: string | null;
	needsSignIn: boolean;
	user: User | null;
	refresh: () => Promise<void>;
	refreshAfterSignIn: () => void;
	openPricing: (reason?: UpgradeReason) => void;
	pricingOpen: boolean;
	pricingReason: UpgradeReason;
	setPricingOpen: (open: boolean) => void;
	/** Plan length picked in the upgrade modal; checkout still re-verifies it. */
	billingInterval: CloudBillingInterval;
	setBillingInterval: (interval: CloudBillingInterval) => void;
	busy: "checkout" | "portal" | "desktop" | null;
	startBilling: (
		action: "checkout" | "portal" | "desktop",
		interval?: CloudBillingInterval,
		devices?: number,
	) => Promise<void>;
	awaitingCheckout: boolean;
	pendingCheckoutInterval: CloudBillingInterval | null;
}

export const BillingContext = createContext<BillingContextValue | null>(null);
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function readLegacyUsage(token: string): Promise<LegacyUsage> {
	const videos = new Map<string, number>();
	const cursors = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < 100; page++) {
		const result = await window.electronAPI.cloudShareManage({
			endpoint: CLOUD_SHARE_ENDPOINT,
			token,
			action: "list",
			cursor,
		});
		if (!result.success || !Array.isArray(result.videos))
			throw new Error(
				result.error || translate("billing.usageLoadError", "Could not load cloud usage."),
			);
		for (const video of result.videos) {
			if (
				typeof video.code !== "string" ||
				!Number.isSafeInteger(video.size) ||
				video.size < 0
			)
				throw new Error(
					translate("billing.usageVerifyError", "Could not verify cloud usage."),
				);
			videos.set(video.code, video.size);
		}
		if (!result.nextCursor)
			return {
				recordings: videos.size,
				storageBytes: [...videos.values()].reduce((sum, size) => sum + size, 0),
			};
		if (cursors.has(result.nextCursor))
			throw new Error(
				translate("billing.recordingsLoadError", "Could not load all cloud recordings."),
			);
		cursors.add(result.nextCursor);
		cursor = result.nextCursor;
	}
	throw new Error(
		translate("billing.recordingsLoadError", "Could not load all cloud recordings."),
	);
}

/** The server owns entitlement; checkout return and local storage never grant Cloud. */
export function BillingProvider({ children }: { children: ReactNode }) {
	const auth = useRecordlyAuth();
	return <BillingSessionProvider auth={auth}>{children}</BillingSessionProvider>;
}

export function BillingSessionProvider({
	auth,
	children,
}: {
	auth: Pick<ReturnType<typeof useRecordlyAuth>, "user" | "accessToken" | "loading">;
	children: ReactNode;
}) {
	const [status, setStatus] = useState<Status | null>(null);
	const [officialRelease, setOfficialRelease] = useState(false);
	const [isMac, setIsMac] = useState(false);
	const [statusOwner, setStatusOwner] = useState<AccountOwner | null>(null);
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [previewCatalog, setPreviewCatalog] = useState<Catalog | null>(null);
	const [initialPrices, setInitialPrices] = useState(() =>
		readPublicPrices(CLOUD_SHARE_ENDPOINT),
	);
	const [catalogLoading, setCatalogLoading] = useState(false);
	const [fallbackUsage, setFallbackUsage] = useState<LegacyUsage | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [needsSignIn, setNeedsSignIn] = useState(false);
	const [catalogError, setCatalogError] = useState<string | null>(null);
	const [pricingOpen, setPricingOpen] = useState(false);
	const [pricingReason, setPricingReason] = useState<UpgradeReason>("general");
	const [billingInterval, setBillingInterval] = useState<CloudBillingInterval>("yearly");
	const [busy, setBusy] = useState<{
		owner: AccountOwner;
		action: "checkout" | "portal" | "desktop";
	} | null>(null);
	const [checkoutInterval, setCheckoutInterval] = useState<CloudBillingInterval | null>(null);
	const [deviceDialog, setDeviceDialog] = useState<{
		owner: AccountOwner;
		purchase?: DesktopPurchase;
	} | null>(null);
	const [desktopCheckout, setDesktopCheckout] = useState<{
		owner: AccountOwner;
		until: number;
		order?: string;
	} | null>(null);
	const [pollUntil, setPollUntil] = useState(0);
	useEffect(() => {
		let cancelled = false;
		void window.electronAPI
			?.isOfficialRelease?.()
			.then((official) => {
				if (!cancelled) setOfficialRelease(official);
			})
			.catch((error) => console.error("Could not read the packaged release profile:", error));
		void window.electronAPI
			?.getPlatform?.()
			.then((platform) => {
				if (!cancelled) setIsMac(platform === "darwin");
			})
			.catch((error) =>
				console.warn("Unable to determine platform for pricing benefits:", error),
			);
		return () => {
			cancelled = true;
		};
	}, []);
	const request = useRef(0);
	const usageRequest = useRef<{
		key: string;
		owner: AccountOwner;
		promise: Promise<void>;
	} | null>(null);
	const catalogRequest = useRef<symbol | null>(null);
	const mounted = useRef(true);
	const userId = auth.user?.id;
	const desktopLicense = useDesktopLicense(userId, auth.accessToken);
	// Token rotation refreshes requests, but does not change who owns a verified
	// plan or an open checkout. A new account lifetime also guards A → B → A.
	const accountKey = useMemo<AccountOwner>(() => ({ userId }), [userId]);
	const currentAccountKey = useRef(accountKey);
	const storedUsage = useMemo(
		() => (userId ? readUsageCache(CLOUD_SHARE_ENDPOINT, userId) : null),
		[userId],
	);
	const [recentUsage, setRecentUsage] = useState<{
		owner: string;
		snapshot: CachedCloudUsage;
	} | null>(null);
	const usagePreview = auth.user
		? recentUsage && recentUsage.owner === userId
			? recentUsage.snapshot
			: storedUsage
		: null;
	const authKey = `${userId ?? ""}:${auth.accessToken ?? ""}`;
	const currentAuthKey = useRef(authKey);
	useLayoutEffect(() => {
		currentAccountKey.current = accountKey;
		currentAuthKey.current = authKey;
	}, [accountKey, authKey]);
	const busyRef = useRef<{ owner: AccountOwner } | null>(null);
	const sessionRecoveryAttempted = useRef(false);
	const previousUserId = useRef(auth.user?.id);
	const verifiedStatus = statusOwner === accountKey ? status : null;
	const verifiedFallbackUsage = statusOwner === accountKey ? fallbackUsage : null;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			request.current++;
			usageRequest.current = null;
			catalogRequest.current = null;
		};
	}, []);

	const refreshPublicCatalog = useCallback((fresh: boolean) => {
		if (
			!mounted.current ||
			catalogRequest.current ||
			!CLOUD_SHARE_ENDPOINT ||
			typeof window.electronAPI.cloudBilling !== "function"
		)
			return;
		const pending = Symbol();
		catalogRequest.current = pending;
		const isCurrent = () => catalogRequest.current === pending;
		setCatalogLoading(true);
		void (async () => {
			try {
				const result = parseCloudBillingCatalog(
					await readCloudBilling(CLOUD_SHARE_ENDPOINT, "catalog", undefined, fresh),
				);
				if (!isCurrent()) return;
				setCatalog(result);
				setPreviewCatalog(null);
				setCatalogError(null);
			} catch (failure) {
				if (!isCurrent()) return;
				setCatalog(null);
				setCatalogError(errorMessage(failure));
				if (usePublicPreviewCatalog) {
					// Development can display the public offer but not use it to authorize checkout.
					try {
						const preview = parseCloudBillingCatalog(
							await readCloudBilling(PUBLIC_BILLING_ENDPOINT, "catalog"),
						);
						if (isCurrent()) setPreviewCatalog(preview);
					} catch {
						if (isCurrent()) setPreviewCatalog(null);
					}
				}
			} finally {
				if (isCurrent()) {
					catalogRequest.current = null;
					setInitialPrices(null);
					setCatalogLoading(false);
				}
			}
		})();
	}, []);

	const refresh = useCallback(
		(fresh = false, includeCatalog = true): Promise<void> => {
			if (includeCatalog) refreshPublicCatalog(fresh);
			if (!mounted.current || auth.loading) return Promise.resolve();
			const key = authKey;
			if (currentAuthKey.current !== key || currentAccountKey.current !== accountKey)
				return Promise.resolve();
			// Focus and visibility often fire together. Share the pending usage read
			// instead of invalidating its result and starting another provider request.
			if (usageRequest.current?.key === key && usageRequest.current.owner === accountKey)
				return usageRequest.current.promise;
			const id = ++request.current;
			const current = () =>
				mounted.current &&
				request.current === id &&
				currentAuthKey.current === key &&
				currentAccountKey.current === accountKey;
			const rememberUsage = (
				plan: CachedCloudUsage["plan"],
				usage: CachedCloudUsage["usage"],
			) => {
				if (!userId || !current()) return;
				const snapshot: CachedCloudUsage = {
					version: 1,
					updatedAt: Date.now(),
					plan,
					usage,
				};
				writeUsageCache(CLOUD_SHARE_ENDPOINT, userId, snapshot);
				setRecentUsage({ owner: userId, snapshot });
			};
			const rememberLegacyUsage = (usage: LegacyUsage) =>
				rememberUsage("free", {
					...usage,
					recordingLimit: 5,
					storageLimitBytes: null,
				});
			const billingAvailable =
				CLOUD_SHARE_ENDPOINT && typeof window.electronAPI.cloudBilling === "function";
			const token = auth.accessToken;
			const cachedStatus =
				!fresh && billingAvailable && userId && token
					? getFreshCloudBillingRead(CLOUD_SHARE_ENDPOINT, "status", token)
					: undefined;
			if (!cachedStatus) setLoading(true);
			const pending = { key, owner: accountKey, promise: Promise.resolve() };
			usageRequest.current = pending;
			pending.promise = (async () => {
				try {
					if (!billingAvailable) {
						setCatalog(null);
						setCatalogError(null);
						const legacy =
							CLOUD_SHARE_ENDPOINT && auth.accessToken
								? await readLegacyUsage(auth.accessToken)
								: null;
						if (!current()) return;
						setStatus(null);
						setFallbackUsage(legacy);
						if (legacy) rememberLegacyUsage(legacy);
						setError(
							CLOUD_SHARE_ENDPOINT
								? translate(
										"billing.restartForBilling",
										"Restart Recordly to connect plan management.",
									)
								: translate(
										"billing.cloudNotConfigured",
										"Cloud sharing is not configured in this build.",
									),
						);
						return;
					}
					let result =
						userId && token
							? await (cachedStatus ??
									readCloudBilling(CLOUD_SHARE_ENDPOINT, "status", token, fresh))
							: null;
					if (!current()) return;
					if (
						result?.httpStatus === 401 &&
						auth.accessToken &&
						!sessionRecoveryAttempted.current
					) {
						sessionRecoveryAttempted.current = true;
						let token: string | undefined;
						try {
							token = await recoverBillingSession(auth.accessToken, userId!);
						} catch (failure) {
							// A connection failure can be retried. An obsolete account's
							// failure must not reset the current account's recovery gate.
							if (current()) sessionRecoveryAttempted.current = false;
							throw failure;
						}
						if (!current()) return;
						if (token)
							result = await readCloudBilling(
								CLOUD_SHARE_ENDPOINT,
								"status",
								token,
								true,
							);
					}
					if (!current()) return;
					setNeedsSignIn(result?.httpStatus === 401);
					if (result?.httpStatus === 404)
						throw new Error(
							translate(
								"billing.billingUnavailable",
								"Cloud billing is not available (404).",
							),
						);
					const next = result ? parseCloudBillingStatus(result) : null;
					if (next) sessionRecoveryAttempted.current = false;
					setStatus(next);
					if (next)
						rememberUsage(next.billing.plan, {
							recordings: next.usage.recordings,
							storageBytes: next.usage.storageBytes,
							recordingLimit: next.usage.recordingLimit,
							storageLimitBytes: next.usage.storageLimitBytes,
						});
					setFallbackUsage(null);
					setError(null);
					if (next?.billing.plan === "pro") {
						setCheckoutInterval(null);
						setPollUntil(0);
					}
				} catch (failure) {
					if (!current()) return;
					setStatus(null);
					setFallbackUsage(null);
					let message = errorMessage(failure);
					if (
						auth.accessToken &&
						/\b404\b|not found|billing.*not supported|no handler registered.*cloud-billing|cloudBilling.*not a function/i.test(
							message,
						)
					) {
						try {
							const legacy = await readLegacyUsage(auth.accessToken);
							if (!current()) return;
							setFallbackUsage(legacy);
							rememberLegacyUsage(legacy);
						} catch (legacyError) {
							if (!current()) return;
							message += ` ${errorMessage(legacyError)}`;
						}
					}
					setError(message);
				} finally {
					if (current()) {
						setStatusOwner(accountKey);
						setLoading(false);
					}
					if (usageRequest.current === pending) usageRequest.current = null;
				}
			})();
			return pending.promise;
		},
		[auth.loading, userId, auth.accessToken, authKey, accountKey, refreshPublicCatalog],
	);

	useEffect(() => {
		if (previousUserId.current === auth.user?.id) return;
		previousUserId.current = auth.user?.id;
		sessionRecoveryAttempted.current = false;
		invalidateCloudBillingReads("status");
		setStatus(null);
		setStatusOwner(null);
		setFallbackUsage(null);
		setError(null);
		setNeedsSignIn(false);
		setCheckoutInterval(null);
		setPollUntil(0);
		if (typeof window.electronAPI.cloudBillingCancel === "function")
			void window.electronAPI.cloudBillingCancel().catch(() => undefined);
	}, [auth.user?.id]);
	useEffect(() => {
		void refresh();
	}, [refresh]);

	const refreshAfterSignIn = useCallback(() => {
		// Reauthentication can keep the same token. Do not reuse a pending
		// status read from before it completed or reload the public price.
		void (usageRequest.current?.promise ?? Promise.resolve()).then(() => refresh(true, false));
	}, [refresh]);

	useEffect(() => {
		let active = true;
		const onFocus = () => {
			if (document.visibilityState === "visible") void refresh();
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);
		const unsubscribe = subscribeShareCapacityChanges(() => {
			const pending = usageRequest.current;
			// A mutation can finish after an in-flight read took its snapshot.
			// Follow that read with a fresh one instead of coalescing the change away.
			if (pending?.key === authKey) {
				void pending.promise.then(() => {
					if (active) void refresh();
				});
			} else void refresh();
		});
		return () => {
			active = false;
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
			unsubscribe();
		};
	}, [refresh, authKey]);

	useEffect(() => {
		if (!pollUntil) return;
		let canceled = false;
		let timer: ReturnType<typeof setTimeout>;
		let attempts = 0;
		const poll = async () => {
			if (canceled) return;
			if (Date.now() >= pollUntil) {
				setPollUntil(0);
				return;
			}
			await refresh(true);
			if (!canceled)
				timer = setTimeout(() => void poll(), Math.min(20_000, 2000 * 2 ** attempts++));
		};
		timer = setTimeout(() => void poll(), 2000);
		return () => {
			canceled = true;
			clearTimeout(timer);
		};
	}, [pollUntil, refresh]);

	// Checkout opening grants nothing. Allow a delayed webhook to catch up after the browser returns.
	const syncDesktop = desktopLicense.run;
	// Persist only an opaque order reference. A restored window must still verify
	// payment against the authenticated account before showing the dialog.
	const pendingKey = userId
		? "recordly:desktop-checkout:" + CLOUD_SHARE_ENDPOINT + ":" + userId
		: null;
	useEffect(() => {
		if (!pendingKey) return;
		try {
			const record = hasElectronAppSettings()
				? loadAppSetting<{ order: string; until: number }>(pendingKey)
				: JSON.parse(localStorage.getItem(pendingKey) ?? "null");
			if (
				isOrder(record?.order) &&
				Number.isSafeInteger(record.until) &&
				record.until <= Date.now() + 120_000 &&
				record.until + 86400000 > Date.now()
			) {
				setDesktopCheckout({ owner: accountKey, order: record.order, until: record.until });
			}
		} catch {
			/* Storage may be unavailable. Manage devices remains available. */
		}
	}, [accountKey, pendingKey]);
	const deviceRequest = useCallback(
		async (input: DeviceRequest) => {
			if (!auth.accessToken || !userId) throw Error();
			const result = await window.electronAPI.cloudBilling({
				...input,
				endpoint: CLOUD_SHARE_ENDPOINT,
				account: userId,
				token: auth.accessToken,
			});
			if (!result.success || currentAccountKey.current !== accountKey) throw Error();
			return result;
		},
		[auth.accessToken, userId, accountKey],
	);
	useEffect(() => {
		if (!desktopCheckout) return;
		if (desktopCheckout.owner !== accountKey) return;
		let cancelled = false;
		let timer: number;
		const end = desktopCheckout.until;
		const poll = async () => {
			if (desktopCheckout.order) {
				const { order } = desktopCheckout;
				const response = await deviceRequest({ action: "purchase", order }).catch(
					() => null,
				);
				if (cancelled) return;
				if (response?.purchase) {
					try {
						if (pendingKey && hasElectronAppSettings()) {
							// A different window may already have started another checkout.
							window.electronAPI.setAppSetting(pendingKey, null, {
								found: true,
								value: { order, until: end },
							});
						} else if (
							pendingKey &&
							JSON.parse(localStorage.getItem(pendingKey) ?? "null")?.order === order
						) {
							localStorage.removeItem(pendingKey);
						}
					} catch {
						/* Nothing in storage authorizes a purchase. */
					}
					// Poll only the license after confirmation, even if the webhook
					// arrived after the initial checkout deadline.
					setDesktopCheckout({ owner: accountKey, until: Date.now() + 120_000 });
					if (response.purchase.remaining > 0) {
						setPricingOpen(false);
						setDeviceDialog({ owner: accountKey, purchase: response.purchase });
					}
					return;
				}
				if (Date.now() >= end + 3600000) {
					setDesktopCheckout(null);
					return;
				}
				timer = window.setTimeout(poll, Date.now() < end ? 5000 : 60000);
				return;
			}
			const result = await syncDesktop("sync", undefined, false);
			if (cancelled) return;
			if ((result?.state === "active" && !result.error) || Date.now() >= end) {
				setDesktopCheckout(null);
				return;
			}
			timer = window.setTimeout(poll, 5000);
		};
		if (desktopCheckout.order) timer = window.setTimeout(poll, 5000);
		else void poll();
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [desktopCheckout, accountKey, syncDesktop, deviceRequest, pendingKey]);
	const startBilling = async (
		action: "checkout" | "portal" | "desktop",
		interval: CloudBillingInterval = "monthly",
		devices?: number,
	) => {
		if (busyRef.current?.owner === accountKey) return;
		if (!auth.user || !auth.accessToken) {
			setPricingOpen(true);
			return;
		}
		if (
			action === "checkout" &&
			(verifiedStatus?.billing.plan === "pro" ||
				!verifiedStatus?.billing.checkoutAvailable ||
				!verifiedStatus.billing.checkoutIntervals.includes(interval) ||
				!hasVerifiedCheckoutPrice(catalog, verifiedStatus?.billing, interval))
		) {
			setError(
				translate(
					"billing.checkoutNotVerified",
					"Checkout is not available until Recordly verifies the plan and its price.",
				),
			);
			return;
		}
		const desktopCents = verifiedDesktopPrice(verifiedStatus?.billing);
		if (
			action === "desktop" &&
			(!officialRelease ||
				!desktopCents ||
				!canBuyDesktop(
					verifiedStatus?.billing,
					desktopLicense.result,
					verifiedStatus?.billing.desktopVariant
						? desktopCents
						: catalog?.licensePreviewUsdCents,
				) ||
				!devices ||
				!Number.isInteger(devices) ||
				devices < 1 ||
				devices > 10)
		)
			return;
		if (action === "portal" && !verifiedStatus?.billing.portalAvailable) {
			setError(
				translate(
					"billing.portalUnavailable",
					"Subscription management is not available yet. Try refreshing your plan.",
				),
			);
			return;
		}
		const operation = { owner: accountKey };
		busyRef.current = operation;
		setBusy({ owner: accountKey, action });
		setError(null);
		const key = accountKey;
		try {
			const result = await window.electronAPI.cloudBilling({
				endpoint: CLOUD_SHARE_ENDPOINT,
				token: auth.accessToken,
				action,
				...(action === "desktop" && devices && desktopCents
					? {
							account: userId,
							devices,
							total: desktopQuote(desktopCents, devices).totalCents,
							experiment: verifiedStatus?.billing.desktopExperiment,
						}
					: action === "checkout"
						? { interval }
						: {}),
			});
			if (!mounted.current || currentAccountKey.current !== key) return;
			// A checkout in another window may have changed the plan. Refresh
			// eligibility without issuing a second billing mutation.
			if (!result.success && result.httpStatus === 409) {
				const pending = usageRequest.current;
				if (pending?.owner === key) await pending.promise;
				if (!mounted.current || currentAccountKey.current !== key) return;
				await refresh(true);
				if (!mounted.current || currentAccountKey.current !== key) return;
			}
			if (!result.success)
				throw new Error(
					result.error ||
						translate(
							"billing.openBillingFailed",
							"Could not open secure billing. Try again.",
						),
				);
			if (action === "desktop") {
				setDeviceDialog(null);
				const pending = { order: result.order, until: Date.now() + 120_000 };
				setDesktopCheckout({ owner: accountKey, ...pending });
				try {
					if (pendingKey && pending.order) {
						if (hasElectronAppSettings()) saveAppSetting(pendingKey, pending);
						else localStorage.setItem(pendingKey, JSON.stringify(pending));
					}
				} catch {
					/* Continue polling in memory. */
				}
				setPricingOpen(false);
			}
			if (action === "checkout") {
				setCheckoutInterval(interval);
				setPollUntil(Date.now() + 120_000);
			}
			await refresh(true);
		} catch (failure) {
			if (mounted.current && currentAccountKey.current === key)
				setError(errorMessage(failure));
		} finally {
			if (busyRef.current === operation) {
				busyRef.current = null;
				if (mounted.current) setBusy(null);
			}
		}
	};

	const experiment = verifiedStatus?.billing.desktopExperiment;
	const recordPricingView = useCallback(
		(variant: DesktopVariant) => {
			if (
				!auth.accessToken ||
				!CLOUD_SHARE_ENDPOINT ||
				currentAccountKey.current !== accountKey
			)
				return;
			// Exposure failures must never block checkout. The service deduplicates across devices.
			void window.electronAPI
				.cloudBilling({
					endpoint: CLOUD_SHARE_ENDPOINT,
					token: auth.accessToken,
					action: "pricing-view",
					experiment,
					variant,
					surface: officialRelease ? "checkout" : "preview",
				})
				.then(
					(result) => {
						if (!result.success) console.warn("Could not record pricing view.");
					},
					() => console.warn("Could not record pricing view."),
				);
		},
		[auth.accessToken, accountKey, officialRelease, experiment],
	);
	const pendingCheckoutInterval = statusOwner === accountKey ? checkoutInterval : null;
	return (
		<BillingContext.Provider
			value={{
				desktopLicense,
				manageDevices: () => {
					setDeviceDialog({ owner: accountKey });
					void refresh();
				},
				officialRelease,
				isMac,
				recordPricingView,
				status: verifiedStatus,
				catalog,
				initialPrices: catalogLoading ? initialPrices : null,
				previewCatalog,
				catalogLoading,
				fallbackUsage: verifiedFallbackUsage,
				usagePreview,
				loading: loading || auth.loading || statusOwner !== accountKey,
				error: statusOwner === accountKey ? error || catalogError : null,
				needsSignIn: statusOwner === accountKey && needsSignIn,
				user: auth.user,
				refresh: () => refresh(true),
				refreshAfterSignIn,
				openPricing: (reason) => {
					// Press handlers may pass an event; anything unrecognised is a general upgrade.
					setPricingReason(
						typeof reason === "string" && UPGRADE_REASONS.has(reason)
							? reason
							: "general",
					);
					setPricingOpen(true);
					void refresh();
				},
				pricingOpen,
				pricingReason,
				setPricingOpen,
				billingInterval,
				setBillingInterval,
				busy: busy?.owner === accountKey ? busy.action : null,
				startBilling,
				awaitingCheckout: pendingCheckoutInterval !== null,
				pendingCheckoutInterval,
			}}
		>
			{children}
			{deviceDialog?.owner === accountKey && auth.accessToken && (
				<DeviceDialog
					key={deviceDialog.purchase?.id ?? "manage"}
					purchase={deviceDialog.purchase}
					request={deviceRequest}
					close={() =>
						setDeviceDialog((current) => (current === deviceDialog ? null : current))
					}
				/>
			)}
		</BillingContext.Provider>
	);
}

export function useOptionalBilling(): BillingContextValue | null {
	return useContext(BillingContext);
}

export function useBilling(): BillingContextValue {
	const context = useOptionalBilling();
	if (!context) throw new Error("useBilling requires BillingProvider.");
	return context;
}
