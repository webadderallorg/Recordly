import type { CloudBillingResult } from "@/types/cloudBilling";

export function fixturePlusStatus(
	recordings = 0,
	storageLimitBytes: number | null = null,
	storageBytes = 0,
) {
	return {
		success: true,
		billing: {
			plan: "pro",
			subscriptionStatus: "active",
			currentPeriodEnd: null,
			cancelAtPeriodEnd: false,
			checkoutAvailable: false,
			checkoutIntervals: [],
			portalAvailable: false,
			prices: [],
		},
		usage: {
			recordings,
			recordingLimit: null,
			maxRecordingBytes: 1e10,
			storageBytes,
			storageLimitBytes,
		},
	} satisfies CloudBillingResult;
}
