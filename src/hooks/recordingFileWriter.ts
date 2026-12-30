import { diskFullErrorCode, recordingWriteFailureMessage } from "./recordingError";

type Result = { success: boolean; path?: string; error?: string; message?: string };
type Api = Pick<
	Window["electronAPI"],
	| "openRecordingFileStream"
	| "appendRecordingFileStream"
	| "closeRecordingFileStream"
	| "discardRecordingFileStream"
>;

/** Serial chunk writes with a bounded backlog. A storage failure never falls back to an unbounded Blob. */
export class RecordingFileWriter {
	private queue = Promise.resolve();
	private streamId: string | undefined;
	private pendingBytes = 0;
	private oversizedChunkBytes = 0;
	private failure: string | undefined;
	private cancelled = false;
	private path: string | undefined;
	constructor(
		private api: Api,
		private fileName: string,
		private mimeType: string,
		private onFailure: (message: string) => void = () => undefined,
	) {}
	private fail(error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		if (this.failure) {
			// A write still in flight or a final flush can reveal why the queue stalled.
			if (diskFullErrorCode(message) && !diskFullErrorCode(this.failure))
				this.failure = `${this.failure} ${recordingWriteFailureMessage(message)}`;
			return;
		}
		this.failure = recordingWriteFailureMessage(message);
		this.onFailure(this.failure);
	}
	private async open(timeOffsetMs?: number) {
		if (!this.streamId) {
			const opened =
				timeOffsetMs === undefined
					? await this.api.openRecordingFileStream(this.fileName, this.mimeType)
					: await this.api.openRecordingFileStream(
							this.fileName,
							this.mimeType,
							timeOffsetMs,
						);
			if (!opened.success || !opened.streamId)
				throw new Error(opened.error || "Could not open the recording file.");
			this.streamId = opened.streamId;
			this.path = opened.path;
		}
	}
	async prepare(timeOffsetMs?: number) {
		this.queue = this.queue
			.then(async () => {
				if (!this.cancelled && !this.failure) await this.open(timeOffsetMs);
			})
			.catch((error) => this.fail(error));
		await this.queue;
		return this.streamId;
	}
	write(chunk: Blob) {
		if (this.cancelled || this.failure || !chunk.size) return;
		const isOversizedChunk = this.pendingBytes === 0 && chunk.size > 32 * 1024 * 1024;
		// One delayed Blob may drain in slices alongside up to 32 MiB of later data.
		if (
			!isOversizedChunk &&
			this.pendingBytes - this.oversizedChunkBytes + chunk.size > 32 * 1024 * 1024
		) {
			this.fail(
				new Error(
					"Recording storage cannot keep up. The partial recording will be preserved.",
				),
			);
			return;
		}
		if (isOversizedChunk) this.oversizedChunkBytes = chunk.size;
		this.pendingBytes += chunk.size;
		this.queue = this.queue
			.then(async () => {
				if (this.cancelled || this.failure) return;
				await this.open();
				if (!this.streamId) return;
				// Limit individual IPC payloads even when Chromium produces a large chunk after a stall.
				for (
					let offset = 0;
					offset < chunk.size && !this.cancelled && !this.failure;
					offset += 4 * 1024 * 1024
				) {
					const result = await this.api.appendRecordingFileStream(
						this.streamId,
						await chunk.slice(offset, offset + 4 * 1024 * 1024).arrayBuffer(),
					);
					if (!result.success)
						throw new Error(result.error || "Could not write the recording file.");
				}
			})
			.catch((error) => this.fail(error))
			.finally(() => {
				this.pendingBytes -= chunk.size;
				if (isOversizedChunk) this.oversizedChunkBytes = 0;
			});
	}
	cancel() {
		this.cancelled = true;
	}
	get failureMessage() {
		return this.failure;
	}
	get isCancelled() {
		return this.cancelled;
	}
	async finish(durationMs?: number): Promise<Result> {
		await this.queue;
		if (this.cancelled) {
			try {
				await this.discard();
			} catch (error) {
				return {
					success: false,
					path: this.path,
					message: error instanceof Error ? error.message : String(error),
				};
			}
			return { success: false, message: "Recording cancelled." };
		}
		if (!this.streamId)
			return { success: false, message: this.failure || "No video frames were captured." };
		const result = await this.api.closeRecordingFileStream(this.streamId, durationMs);
		this.streamId = undefined;
		// The final flush can hit a full disk after every append succeeded.
		const closeError = result.success ? "" : `${result.error ?? ""} ${result.message ?? ""}`;
		if (diskFullErrorCode(closeError)) this.fail(closeError);
		if (this.failure || !result.success)
			return {
				success: false,
				path: result.path || this.path,
				message: `${this.failure || result.message || result.error || "Could not save the complete recording."}${result.path || this.path ? ` Partial recording: ${result.path || this.path}` : ""}`,
			};
		return result;
	}
	async discard() {
		this.cancelled = true;
		await this.queue;
		if (this.streamId) {
			const id = this.streamId;
			const result = await this.api.discardRecordingFileStream(id);
			if (!result.success)
				throw new Error(
					`${result.error || "Could not discard the recording."}${this.path ? ` Partial recording: ${this.path}` : ""}`,
				);
			this.streamId = undefined;
		}
	}
}
