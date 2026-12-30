import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { RECORDINGS_SETTINGS_FILE } from "../constants";
import { parseJsonWithByteOrderMark } from "../utils";

export interface RecordingPreferencesPatch {
	microphoneEnabled?: boolean;
	microphoneDeviceId?: string;
	microphoneDeviceLabel?: string;
	systemAudioEnabled?: boolean;
	webcamEnabled?: boolean;
	webcamDeviceId?: string;
	webcamDeviceLabel?: string;
	floatingWebcamPreviewVisible?: boolean;
}

type RecordingSettingsPatch = RecordingPreferencesPatch & { recordingsDir?: string };

const deviceLabelKeys = {
	microphoneDeviceId: "microphoneDeviceLabel",
	webcamDeviceId: "webcamDeviceLabel",
} as const;

/**
 * A label identifies the device it was saved with. A patch that selects a
 * device without one therefore drops the stored label, so an older device's
 * label can never be read as if it described the current selection.
 */
export function withCurrentDeviceLabels(patch: RecordingSettingsPatch): RecordingSettingsPatch {
	const result: Record<string, unknown> = { ...patch };
	for (const [deviceIdKey, labelKey] of Object.entries(deviceLabelKeys)) {
		if (deviceIdKey in patch && !(labelKey in patch)) result[labelKey] = undefined;
	}
	return result as RecordingSettingsPatch;
}

export function createRecordingPreferencesStore(filePath: string) {
	let operationQueue: Promise<void> = Promise.resolve();

	const readFile = async (): Promise<Record<string, unknown>> => {
		try {
			const content = await fs.readFile(filePath, "utf-8");
			const parsed = parseJsonWithByteOrderMark<unknown>(content);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as Record<string, unknown>)
				: {};
		} catch {
			return {};
		}
	};

	return {
		async read(): Promise<Record<string, unknown>> {
			await operationQueue;
			return readFile();
		},
		async update(patch: RecordingSettingsPatch): Promise<void> {
			const changes = withCurrentDeviceLabels(patch);
			const operation = operationQueue.then(async () => {
				const existing = await readFile();
				const temporary = `${filePath}.${randomUUID()}.tmp`;
				try {
					await fs.writeFile(
						temporary,
						JSON.stringify({ ...existing, ...changes }, null, 2),
						{
							encoding: "utf-8",
							flag: "wx",
							mode: 0o600,
						},
					);
					await fs.rename(temporary, filePath);
				} finally {
					await fs.rm(temporary, { force: true }).catch(() => undefined);
				}
			});
			operationQueue = operation.catch(() => undefined);
			await operation;
		},
	};
}

export const recordingPreferencesStore = createRecordingPreferencesStore(RECORDINGS_SETTINGS_FILE);
