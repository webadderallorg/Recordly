import { translate } from "@/i18n/runtime";
import { type CloudBillingResult, parseCloudBillingStatus } from "@/types/cloudBilling";
import { invalidateCloudBillingReads, readCloudBilling } from "./cloudBillingReads";

export const PLUS_REQUIRED_MESSAGE = "Recordly Plus is required to create cloud shares.";
export const STORAGE_FULL_MESSAGE =
	"Your cloud storage allowance is full. Delete a recording from Shared before sharing another.";

export interface ShareCapacity {
	available: boolean;
	requiresPlus?: true;
}

export class ShareSignInRequiredError extends Error {
	constructor() {
		super(
			translate(
				"editor.cloud.sessionRejected",
				"Your cloud session could not be verified. Sign in again to share.",
			),
		);
	}
}

export class ShareEmailVerificationRequiredError extends Error {
	constructor() {
		super(translate("ui.confirmEmailBeforeSharing"));
	}
}

function requiresSignIn(result: { error?: string; httpStatus?: number }): boolean {
	return (
		result.httpStatus === 401 ||
		/verified sign-in required|sign in again/i.test(result.error ?? "")
	);
}

export async function checkShareCapacity(
	endpoint: string,
	token: string,
	refreshToken?: () => Promise<string | undefined>,
	fresh = false,
): Promise<ShareCapacity> {
	try {
		return await readShareCapacity(endpoint, token, fresh);
	} catch (error) {
		if (!(error instanceof ShareSignInRequiredError) || !refreshToken) throw error;
		// One automatic recovery attempt; never weaken the server's sign-in or quota checks.
		const refreshed = await refreshToken();
		if (!refreshed) throw error;
		return readShareCapacity(endpoint, refreshed, fresh);
	}
}

async function readShareCapacity(
	endpoint: string,
	token: string,
	fresh: boolean,
): Promise<ShareCapacity> {
	const result: CloudBillingResult = await readCloudBilling(endpoint, "status", token, fresh);
	if (!result.success) {
		if (requiresSignIn(result)) throw new ShareSignInRequiredError();
		if (/confirm your email/i.test(result.error ?? ""))
			throw new ShareEmailVerificationRequiredError();
		throw new Error(
			result.error ||
				translate(
					"editor.cloud.checkStorageFailed",
					"Could not check cloud storage. Try again.",
				),
		);
	}
	const { billing, usage } = parseCloudBillingStatus(result);
	if (billing.plan !== "pro") return { available: false, requiresPlus: true };
	return {
		available: usage.storageLimitBytes === null || usage.storageBytes < usage.storageLimitBytes,
	};
}

const capacityListeners = new Set<() => void>();

/** Refresh active quota checks after a successful library mutation in this renderer. */
export function subscribeShareCapacityChanges(listener: () => void): () => void {
	capacityListeners.add(listener);
	return () => {
		capacityListeners.delete(listener);
	};
}

export function notifyShareCapacityChanged(): void {
	invalidateCloudBillingReads("status");
	for (const listener of capacityListeners) listener();
}
