import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { RECORDINGS_SETTINGS_FILE } from "../constants";
import { parseJsonWithByteOrderMark } from "../utils";

export interface RecordingPreferencesPatch {
	microphoneEnabled?: boolean;
	microphoneDeviceId?: string;
	systemAudioEnabled?: boolean;
	webcamBackgroundBlur?: { enabled: boolean; amount: number };
	webcamEnabled?: boolean;
	webcamDeviceId?: string;
	floatingWebcamPreviewVisible?: boolean;
}

type RecordingSettingsPatch = RecordingPreferencesPatch & { recordingsDir?: string };

export function createRecordingPreferencesStore(filePath: string) {
	let operationQueue: Promise<void> = Promise.resolve();

	const readFile = async (recoverCorruption = false): Promise<Record<string, unknown>> => {
		let content: Buffer;
		try {
			content = await fs.readFile(filePath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw error;
		}
		try {
			if (!isUtf8(content)) throw new SyntaxError("Invalid recording preferences encoding");
			const parsed = parseJsonWithByteOrderMark<unknown>(content.toString("utf8"));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
				throw new SyntaxError("Invalid recording preferences");
			return parsed as Record<string, unknown>;
		} catch (error) {
			if (!recoverCorruption || !(error instanceof SyntaxError)) throw error;
			// Never replace unreadable settings. Archive the exact bytes we parsed before
			// recovering malformed JSON, including when a previous backup already exists.
			const backup = `${filePath}.${randomUUID()}.corrupt`;
			await fs.writeFile(backup, content, { flag: "wx", mode: 0o600 });
			console.warn("Backed up invalid recording preferences before saving new settings.");
			return {};
		}
	};

	return {
		async read(): Promise<Record<string, unknown>> {
			await operationQueue;
			return readFile();
		},
		async update(patch: RecordingSettingsPatch): Promise<void> {
			const operation = operationQueue.then(async () => {
				const existing = await readFile(true);
				const temporary = `${filePath}.${randomUUID()}.tmp`;
				try {
					await fs.writeFile(
						temporary,
						JSON.stringify({ ...existing, ...patch }, null, 2),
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
