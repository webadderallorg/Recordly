import { translate } from "@/i18n/runtime";

export function getErrorMessage(error: unknown) {
	if (error instanceof Error && error.message) {
		return error.message;
	}

	if (typeof error === "string" && error.trim().length > 0) {
		return error;
	}

	if (typeof error === "object" && error !== null) {
		try {
			const serialized = JSON.stringify(error);
			if (serialized && serialized !== "{}") {
				return serialized;
			}
		} catch {
			// Ignore stringify failures and fall through to a generic message.
		}

		if (typeof (error as { toString?: () => string }).toString === "function") {
			const stringified = (error as { toString: () => string }).toString();
			if (stringified && stringified !== "[object Object]") {
				return stringified;
			}
		}
	}

	return translate("notifications.unexpectedError", "An unexpected error occurred");
}

const DISK_FULL_TEXT = /no space left on device|disk quota exceeded|not enough space on the disk/i;

/** The storage code for a write that failed because the disk or quota is full. */
export function diskFullErrorCode(message: string): "ENOSPC" | "EDQUOT" | undefined {
	const code = message.match(/\b(ENOSPC|EDQUOT)\b/)?.[1];
	if (code === "ENOSPC" || code === "EDQUOT") return code;
	return DISK_FULL_TEXT.test(message) ? "ENOSPC" : undefined;
}

/** Explain a failed recording write; a full disk keeps its code for error reports. */
export function recordingWriteFailureMessage(message: string) {
	const code = diskFullErrorCode(message);
	if (!code) return message;
	return `${translate(
		"notifications.recordingDiskFullDescription",
		"Recording stopped because the disk is full. Free up space before the next take.",
	)} (${code})`;
}
