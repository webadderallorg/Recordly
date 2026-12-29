import { translate } from "@/i18n/runtime";
import { type CloudBillingResult, parseCloudBillingStatus } from "@/types/cloudBilling";
import { invalidateCloudBillingReads, readCloudBilling } from "./cloudBillingReads";
import { isSelfHostedShareEndpoint } from "./endpoint";

const LEGACY_RECORDING_LIMIT = 5;
export function capacityMessage(
	t: typeof translate,
	limit: number | undefined,
	selfHosted: boolean,
) {
	if (limit === undefined)
		return t(
			"editor.cloud.storageFull",
			"Your cloud storage allowance is full. Delete a recording from Shared before sharing another.",
		);
	if (limit === 0)
		return t("editor.cloud.noCloudRecordings", "Your current plan allows no cloud recordings.");
	if (selfHosted)
		return t(
			"editor.cloud.selfHostedRecordingLimit",
			"Delete recordings from Shared until you have fewer than {{limit}} cloud recordings.",
			{ limit },
		);
	return t(
		"editor.cloud.recordingLimit",
		"Delete recordings from Shared until you have fewer than {{limit}} cloud recordings. Daily upload limits still apply.",
		{ limit },
	);
}

export interface ShareCapacity {
	available: boolean;
	canUpgrade?: true;
	reachedRecordingLimit?: number;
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

function capacityError(result: { error?: string; httpStatus?: number }): Error {
	if (requiresSignIn(result)) return new ShareSignInRequiredError();
	if (/confirm your email/i.test(result.error ?? ""))
		return new ShareEmailVerificationRequiredError();
	return new Error(
		result.error ||
			translate(
				"editor.cloud.checkStorageFailed",
				"Could not check cloud storage. Try again.",
			),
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
	const selfHosted = isSelfHostedShareEndpoint(endpoint);
	let result: CloudBillingResult;
	try {
		result =
			selfHosted && typeof window.electronAPI.cloudBilling !== "function"
				? { success: false, httpStatus: 404 }
				: await readCloudBilling(endpoint, "status", token, fresh);
	} catch (error) {
		if (
			!selfHosted ||
			!(error instanceof Error) ||
			!/No handler registered for ['"]cloud-billing['"]$/.test(error.message)
		)
			throw error;
		result = { success: false, httpStatus: 404 };
	}
	if (!result.success) {
		if (
			!selfHosted ||
			requiresSignIn(result) ||
			/confirm your email/i.test(result.error ?? "") ||
			![404, 405, 501].includes(result.httpStatus ?? 0)
		)
			throw capacityError(result);
		// The self-hosted worker has no billing route. Keep its original list-based cap.
		const library = await window.electronAPI.cloudShareManage({
			endpoint,
			token,
			action: "list",
		});
		if (!library.success || !Array.isArray(library.videos)) throw capacityError(library);
		return library.videos.length < LEGACY_RECORDING_LIMIT
			? { available: true }
			: { available: false, reachedRecordingLimit: LEGACY_RECORDING_LIMIT };
	}
	const { usage } = parseCloudBillingStatus(result);
	// The service counts pending uploads and enforces the limit when reserving a slot.
	if (usage.recordingLimit !== null && usage.recordings >= usage.recordingLimit)
		return { available: false, reachedRecordingLimit: usage.recordingLimit, canUpgrade: true };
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
