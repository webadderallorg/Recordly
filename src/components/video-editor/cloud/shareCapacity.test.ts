import { afterEach, expect, it, vi } from "vitest";
import { translateForLocale } from "@/i18n/messages";
import { invalidateCloudBillingReads } from "./cloudBillingReads";
import { PUBLIC_BILLING_ENDPOINT } from "./endpoint";
import { capacityMessage, checkShareCapacity } from "./shareCapacity";

afterEach(() => {
	invalidateCloudBillingReads();
	vi.unstubAllGlobals();
});
it("shows the actual recording cap and avoids deletion advice for a zero allowance", () => {
	const translate = translateForLocale.bind(null, "en");
	expect(capacityMessage(translate, 5, true)).toBe(
		"Delete recordings from Shared until you have fewer than 5 cloud recordings.",
	);
	expect(capacityMessage(translate, 5, false)).toContain("Daily upload limits still apply.");
	expect(capacityMessage(translate, 3, false)).toContain("fewer than 3 cloud recordings");
	expect(capacityMessage(translate, 0, false)).toBe(
		"Your current plan allows no cloud recordings.",
	);
});

function mockList(result: unknown) {
	const manage = vi.fn().mockResolvedValue(result);
	vi.stubGlobal("window", { electronAPI: { cloudShareManage: manage } });
	return manage;
}
it.each([
	[0, 5, { available: true }],
	[4, 5, { available: true }],
	[5, 5, { available: false, reachedRecordingLimit: 5, canUpgrade: true }],
	[6, 5, { available: false, reachedRecordingLimit: 5, canUpgrade: true }],
	[3, 3, { available: false, reachedRecordingLimit: 3, canUpgrade: true }],
	[0, 0, { available: false, reachedRecordingLimit: 0, canUpgrade: true }],
])("checks %i recordings against a hosted limit of %i", async (recordings, recordingLimit, expected) => {
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({
		success: true,
		billing: {
			plan: "free",
			subscriptionStatus: null,
			currentPeriodEnd: null,
			cancelAtPeriodEnd: false,
			checkoutAvailable: false,
			checkoutIntervals: [],
			portalAvailable: false,
			prices: [],
		},
		usage: {
			recordings,
			recordingLimit,
			maxRecordingBytes: 1e9,
			storageBytes: 0,
			storageLimitBytes: 1e11,
		},
	});
	expect(await checkShareCapacity(PUBLIC_BILLING_ENDPOINT, "token")).toEqual(expected);
	expect(manage).not.toHaveBeenCalled();
});

it.each([
	404, 405, 501,
])("uses the existing self-hosted recording cap without billing (%s)", async (httpStatus) => {
	const endpoint = "https://self-hosted.example.test/api/upload";
	const manage = mockList({ success: true, videos: Array(4).fill({ ready: true }) });
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({ success: false, httpStatus });
	expect(await checkShareCapacity(endpoint, "token")).toEqual({ available: true });
	expect(manage).toHaveBeenCalledWith({ endpoint, token: "token", action: "list" });
	manage.mockResolvedValue({ success: true, videos: Array(5).fill({ ready: true }) });
	expect(await checkShareCapacity(endpoint, "token", undefined, true)).toEqual({
		available: false,
		reachedRecordingLimit: 5,
	});
});

it("uses the refreshed token when the self-hosted list rejects authentication", async () => {
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi
		.fn()
		.mockResolvedValue({ success: false, httpStatus: 404 });
	manage.mockResolvedValueOnce({ success: false, httpStatus: 401 });
	const refresh = vi.fn().mockResolvedValue("refreshed");
	const endpoint = "https://self-hosted.example.test/api/upload";
	expect(await checkShareCapacity(endpoint, "expired", refresh)).toEqual({ available: true });
	expect(manage).toHaveBeenLastCalledWith({ endpoint, token: "refreshed", action: "list" });
	expect(refresh).toHaveBeenCalledOnce();
});

it("recovers a rejected session once and verifies the refreshed token", async () => {
	const billing = vi
		.fn()
		.mockResolvedValueOnce({ success: false, httpStatus: 401 })
		.mockResolvedValue({ success: false, httpStatus: 404, error: "Not found" });
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = billing;
	const refresh = vi.fn().mockResolvedValue("refreshed");
	await expect(checkShareCapacity(PUBLIC_BILLING_ENDPOINT, "expired", refresh)).rejects.toThrow(
		"Not found",
	);
	expect(refresh).toHaveBeenCalledTimes(1);
	expect(billing).toHaveBeenLastCalledWith({
		endpoint: PUBLIC_BILLING_ENDPOINT,
		token: "refreshed",
		action: "status",
	});
	expect(manage).not.toHaveBeenCalled();
});

it("stops after one rejected recovery without falling back around authentication", async () => {
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi
		.fn()
		.mockResolvedValue({ success: false, httpStatus: 401 });
	const refresh = vi.fn().mockResolvedValue("rejected");
	await expect(
		checkShareCapacity("https://example.test/api/upload", "expired", refresh),
	).rejects.toThrow("Sign in again to share");
	expect(refresh).toHaveBeenCalledTimes(1);
	expect(manage).not.toHaveBeenCalled();
});

it("does not turn an offline refresh into a sign-in rejection", async () => {
	mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi
		.fn()
		.mockResolvedValue({ success: false, httpStatus: 401 });
	await expect(
		checkShareCapacity("https://example.test/api/upload", "expired", async () => {
			throw new Error("Check your connection and try again.");
		}),
	).rejects.toThrow("Check your connection");
});

it("asks for email confirmation without trying to refresh a valid session", async () => {
	mockList({
		success: false,
		error: "Confirm your email using a new Recordly sign-in link, then try sharing again.",
	});
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({
		success: false,
		httpStatus: 403,
		error: "Confirm your email before sharing.",
	});
	const refresh = vi.fn();
	await expect(
		checkShareCapacity("https://example.test/api/upload", "valid", refresh),
	).rejects.toThrow("Confirm your email");
	expect(refresh).not.toHaveBeenCalled();
});

it.each([404, 405, 501])("fails closed when billing is unsupported (%s)", async (httpStatus) => {
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({ success: false, httpStatus });
	await expect(checkShareCapacity(PUBLIC_BILLING_ENDPOINT, "token")).rejects.toThrow(
		"Could not check cloud storage",
	);
	expect(manage).not.toHaveBeenCalled();
});

it.each([
	403,
	429,
	500,
	503,
	undefined,
])("keeps billing failures separate from a free recording limit (%s)", async (httpStatus) => {
	const manage = mockList({ success: true, videos: Array(6).fill({ ready: true }) });
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({
		success: false,
		httpStatus,
		error: "Billing temporarily unavailable",
	});
	const refresh = vi.fn();
	await expect(
		checkShareCapacity("https://example.test/api/upload", "paid-token", refresh),
	).rejects.toThrow("Billing temporarily unavailable");
	expect(manage).not.toHaveBeenCalled();
	expect(refresh).not.toHaveBeenCalled();
});

it.each([
	"transport",
	"malformed",
])("does not substitute legacy Free capacity for %s billing failures", async (kind) => {
	const manage = mockList({ success: true, videos: Array(6).fill({ ready: true }) });
	window.electronAPI.cloudBilling =
		kind === "transport"
			? vi.fn().mockRejectedValue(new Error("Network unavailable"))
			: vi.fn().mockResolvedValue({ success: true });
	await expect(
		checkShareCapacity("https://example.test/api/upload", "paid-token"),
	).rejects.toThrow();
	expect(manage).not.toHaveBeenCalled();
});

it.each(["pro", "free"])("only verified Plus can have unlimited storage (%s)", async (plan) => {
	mockList({ success: true, videos: Array(5).fill({ ready: true }) });
	window.electronAPI.cloudBilling = vi.fn().mockResolvedValue({
		success: true,
		billing: {
			plan,
			subscriptionStatus: plan === "pro" ? "active" : null,
			currentPeriodEnd: null,
			cancelAtPeriodEnd: false,
			checkoutAvailable: false,
			checkoutIntervals: [],
			portalAvailable: false,
			prices: [],
		},
		usage: {
			recordings: 200,
			recordingLimit: plan === "pro" ? null : 5,
			maxRecordingBytes: 1e10,
			storageBytes: 500_000_000_000,
			storageLimitBytes: null,
		},
	});
	if (plan === "pro")
		expect(await checkShareCapacity("https://example.test/api/upload", "token")).toEqual({
			available: true,
		});
	else
		await expect(
			checkShareCapacity("https://example.test/api/upload", "token"),
		).rejects.toThrow("Could not verify your billing plan");
});

it("applies the hosted account check on the primary domain", async () => {
	const manage = mockList({ success: true, videos: [] });
	window.electronAPI.cloudBilling = vi
		.fn()
		.mockResolvedValue({ success: false, httpStatus: 404, error: "unavailable" });
	await expect(checkShareCapacity("https://recordly.dev/api/upload", "token")).rejects.toThrow();
	expect(window.electronAPI.cloudBilling).toHaveBeenCalled();
	expect(manage).not.toHaveBeenCalled();
});
