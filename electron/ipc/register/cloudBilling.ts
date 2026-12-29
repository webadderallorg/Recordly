import { ipcMain, net, shell } from "electron";
import { desktopQuote } from "../../../src/components/billing/pricingOffer";
import {
	type CloudBillingResult,
	desktopPrices,
	isDesktopExperiment,
	isDesktopVariant,
	parseCloudBillingCatalog,
	parseCloudBillingStatus,
	verifiedDesktopPrice,
} from "../../../src/types/cloudBilling";
import {
	isOrder,
	parseDevices,
	parsePurchase,
	validDeviceRequest,
} from "../../../src/types/desktopDevices";
import { productionDesktopOrigin } from "../../desktopLicenseEnvironment";
import { isTrustedRenderer } from "../../trustedRenderer";
import { cloudInstallationHeaders } from "../cloudInstallation";
import { normalizeCloudEndpoint } from "../cloudShareContract";

const MAX_RESPONSE_BYTES = 32 * 1024;
const pendingActions = new Set<number>();
const accountRequestsByOwner = new Map<number, Set<AbortController>>();
const latestTokens = new WeakMap<object, string>();

/** Messages written here, never copied from a provider, so they are safe to show and report. */
class BillingFailure extends Error {}

function safeParse<T>(parse: () => T): T {
	try {
		return parse();
	} catch {
		throw new BillingFailure(
			"Recordly could not read the billing response. Refresh your plan or update Recordly.",
		);
	}
}

/** Name the failing step without reflecting raw network errors, which may include credentials. */
function billingFailureMessage(failure: unknown): string {
	if (failure instanceof BillingFailure) return failure.message;
	const name = failure instanceof Error ? failure.name : "";
	if (name === "TimeoutError")
		return "Cloud billing took too long to respond. Check your connection and try again.";
	if (name === "AbortError") return "Billing window is closed.";
	if (name === "TypeError")
		return "Could not reach cloud billing. Check your connection and try again.";
	return "Could not manage your billing plan. Refresh and try again.";
}

function hasWhitespaceOrControl(value: string): boolean {
	return Array.from(value).some((character) => {
		const code = character.charCodeAt(0);
		return code <= 32 || code === 127;
	});
}

/** Billing pages must come from Stripe itself, never a service-supplied redirect. */
export function parseStripeBillingUrl(value: unknown, action: "checkout" | "portal"): string {
	if (typeof value !== "string" || value.length > 4096 || hasWhitespaceOrControl(value))
		throw new Error("Invalid billing link.");
	const url = new URL(value);
	const origin =
		action === "checkout" ? "https://checkout.stripe.com" : "https://billing.stripe.com";
	// Stripe currently returns both checkout URL formats.
	const prefixes = action === "checkout" ? ["/c/pay/", "/g/pay/"] : ["/p/session/"];
	const sessionPath =
		prefixes.some((prefix) => url.pathname.startsWith(prefix)) ||
		(action === "portal" &&
			url.pathname === "/p/session" &&
			Boolean(url.searchParams.get("secret")));
	if (url.origin !== origin || url.username || url.password || !sessionPath)
		throw new Error("Invalid billing link.");
	return url.href;
}

async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new BillingFailure("Cloud billing returned an empty response. Try again.");
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > MAX_RESPONSE_BYTES) {
				await reader.cancel();
				throw new BillingFailure(
					"Cloud billing returned an unexpected response. Try again.",
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return safeParse(() => JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

function billingError(status: number): string {
	switch (status) {
		case 401:
			return "Sign in again to manage your billing plan.";
		case 403:
			return "This billing action is unavailable for your account.";
		case 409:
			return "A billing action is already in progress. Refresh your plan or try again shortly.";
		case 429:
			return "Too many billing requests. Try again shortly.";
		case 503:
			return "Cloud billing is not available right now. Try again later.";
		default:
			return `Could not manage your billing plan (HTTP ${status}). Refresh and try again.`;
	}
}

async function fetchBilling(url: URL, init: RequestInit): Promise<Response> {
	try {
		return await fetch(url, init);
	} catch (error) {
		// Chromium uses the system proxy on networks where Node cannot connect
		// directly. Never replay a checkout or portal request after a lost response.
		if (!(error instanceof TypeError) || init.method !== "GET" || init.signal?.aborted)
			throw error;
		try {
			return await net.fetch(url.href, { ...init, credentials: "omit", cache: "no-store" });
		} catch {
			throw init.signal?.reason ?? error;
		}
	}
}

export function registerCloudBillingHandlers(
	verifyDesktopCheckout: (
		account: string,
		token: string,
		signal: AbortSignal,
	) => Promise<boolean>,
) {
	ipcMain.handle("cloud-billing-cancel", (event) => {
		if (!isTrustedRenderer(event)) return { success: false };
		for (const request of accountRequestsByOwner.get(event.sender.id) ?? []) request.abort();
		return { success: true };
	});
	ipcMain.handle("cloud-billing", async (event, input: unknown): Promise<CloudBillingResult> => {
		if (!isTrustedRenderer(event))
			return { success: false, error: "Untrusted billing request." };
		let ownsAction = false;
		const owner = event.sender;
		const controller = new AbortController();
		const abandon = () => controller.abort();
		try {
			if (!input || typeof input !== "object" || Array.isArray(input))
				return { success: false, error: "Invalid billing request." };
			const request = input as Record<string, unknown>;
			const endpoint = normalizeCloudEndpoint(request.endpoint);
			const action = request.action;
			const devicesAction =
				action === "devices" || action === "purchase" || action === "allocate";
			if (
				devicesAction &&
				(new URL(endpoint).origin !== productionDesktopOrigin() ||
					typeof request.account !== "string" ||
					!/^[\w-]{1,128}$/.test(request.account) ||
					!validDeviceRequest(request))
			)
				return { success: false, error: "Invalid device request." };
			if (
				action !== "catalog" &&
				(typeof request.token !== "string" ||
					!request.token ||
					Buffer.byteLength(request.token) > 8192 ||
					hasWhitespaceOrControl(request.token))
			)
				return { success: false, error: "Sign in to manage your billing plan." };
			if (
				action !== "catalog" &&
				action !== "status" &&
				action !== "checkout" &&
				action !== "pricing-view" &&
				action !== "desktop" &&
				!devicesAction &&
				action !== "portal"
			)
				return { success: false, error: "Invalid billing action." };
			if (
				action === "checkout" &&
				request.interval !== "monthly" &&
				request.interval !== "yearly"
			)
				return { success: false, error: "Choose a monthly or yearly plan." };
			if (
				action === "desktop" &&
				(new URL(endpoint).origin !== productionDesktopOrigin() ||
					typeof request.account !== "string" ||
					!/^[\w-]{1,128}$/.test(request.account) ||
					typeof request.devices !== "number" ||
					!Number.isInteger(request.devices) ||
					request.devices < 1 ||
					request.devices > 10 ||
					(request.experiment !== undefined
						? !isDesktopExperiment(request.experiment) ||
							!Number.isSafeInteger(request.total) ||
							(request.total as number) <= 0
						: !Object.values(desktopPrices).some(
								(cents) =>
									desktopQuote(cents, request.devices as number).totalCents ===
									request.total,
							)))
			)
				return { success: false, error: "Invalid desktop offer." };
			if (
				action === "pricing-view" &&
				(!isDesktopVariant(request.variant) ||
					(request.experiment !== undefined &&
						!isDesktopExperiment(request.experiment)) ||
					(request.surface !== "preview" && request.surface !== "checkout"))
			)
				return { success: false, error: "Invalid pricing view." };
			if (owner.isDestroyed()) return { success: false, error: "Billing window is closed." };
			if (action !== "catalog") latestTokens.set(owner, request.token as string);
			if (
				action !== "devices" &&
				action !== "purchase" &&
				action !== "pricing-view" &&
				action !== "status" &&
				action !== "catalog"
			) {
				if (pendingActions.has(owner.id))
					return { success: false, error: "A billing action is already in progress." };
				pendingActions.add(owner.id);
				ownsAction = true;
			}
			owner.once("destroyed", abandon);
			if (action !== "catalog") {
				const requests = accountRequestsByOwner.get(owner.id) ?? new Set<AbortController>();
				requests.add(controller);
				accountRequestsByOwner.set(owner.id, requests);
			}
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
			if (action === "desktop") {
				const token = request.token as string;
				const current = () =>
					!signal.aborted && !owner.isDestroyed() && latestTokens.get(owner) === token;
				const status = await fetchBilling(new URL("/api/billing", endpoint), {
					method: "GET",
					headers: {
						authorization: "Bearer " + token,
						...cloudInstallationHeaders(endpoint),
					},
					redirect: "error",
					signal,
					cache: "no-store",
				});
				if (!status.ok)
					return {
						success: false,
						httpStatus: status.status,
						error: billingError(status.status),
					};
				const data = await boundedJson(status);
				const billing = safeParse(() =>
					parseCloudBillingStatus({ ...(data as object), success: true }),
				).billing;
				const cents = verifiedDesktopPrice(billing);
				if (billing.desktopExperiment !== request.experiment)
					return { success: false, httpStatus: 409, error: billingError(409) };
				if (
					!cents ||
					desktopQuote(cents, request.devices as number).totalCents !== request.total ||
					!current() ||
					!(await verifyDesktopCheckout(request.account as string, token, signal)) ||
					!current()
				)
					return {
						success: false,
						error: "Desktop checkout could not be verified. Refresh your plan and try again.",
					};
			}
			const response = await fetchBilling(
				new URL(
					devicesAction
						? "/api/billing/desktop/license"
						: action === "desktop"
							? "/api/billing/desktop/checkout"
							: action === "status"
								? "/api/billing"
								: `/api/billing/${action}`,
					endpoint,
				),
				{
					method: action === "status" || action === "catalog" ? "GET" : "POST",
					headers: {
						...(action === "catalog"
							? {}
							: {
									authorization: `Bearer ${request.token}`,
									...cloudInstallationHeaders(endpoint),
								}),
						"content-type": "application/json",
					},
					...(action === "status" || action === "catalog"
						? {}
						: {
								body: JSON.stringify(
									devicesAction
										? {
												action,
												expectedAccount: request.account,
												order: request.order,
												keep: request.keep,
												remaining: request.remaining,
											}
										: action === "desktop"
											? {
													devices: request.devices,
													total: request.total,
													experiment: request.experiment,
												}
											: action === "pricing-view"
												? {
														variant: request.variant,
														experiment: request.experiment,
														surface: request.surface,
													}
												: action === "checkout"
													? { interval: request.interval }
													: {},
								),
							}),
					redirect: "error",
					signal,
				},
			);
			// Never reflect provider diagnostics, payment URLs or credentials from an error body.
			if (!response.ok)
				return {
					success: false,
					httpStatus: response.status,
					error: billingError(response.status),
				};
			const body = await boundedJson(response);
			if (
				controller.signal.aborted ||
				owner.isDestroyed() ||
				(action !== "catalog" && latestTokens.get(owner) !== request.token)
			)
				return { success: false, error: "Billing window is closed." };
			if (action === "purchase")
				return {
					success: true,
					purchase: safeParse(() =>
						parsePurchase((body as { purchase: unknown }).purchase, request.order),
					),
				};
			if (action === "devices" || action === "allocate")
				return { success: true, inventory: safeParse(() => parseDevices(body)) };
			if (action === "pricing-view") return { success: true };
			if (action === "catalog")
				return {
					success: true,
					...safeParse(() =>
						parseCloudBillingCatalog({ ...(body as object), success: true }),
					),
				};
			if (action === "status") {
				return {
					success: true,
					...safeParse(() => {
						if (!body || typeof body !== "object" || Array.isArray(body))
							throw new Error("Invalid billing response.");
						return parseCloudBillingStatus({ ...body, success: true });
					}),
				};
			}
			const url = safeParse(() =>
				parseStripeBillingUrl(
					(body as { url?: unknown } | null)?.url,
					action === "desktop" ? "checkout" : action,
				),
			);
			await shell.openExternal(url);
			const order = (body as { order?: unknown }).order;
			if (action === "desktop" && isOrder(order)) return { success: true, order };
			return { success: true };
		} catch (failure) {
			return { success: false, error: billingFailureMessage(failure) };
		} finally {
			owner.removeListener("destroyed", abandon);
			const requests = accountRequestsByOwner.get(owner.id);
			requests?.delete(controller);
			if (requests?.size === 0) accountRequestsByOwner.delete(owner.id);
			if (ownsAction) pendingActions.delete(owner.id);
		}
	});
}
