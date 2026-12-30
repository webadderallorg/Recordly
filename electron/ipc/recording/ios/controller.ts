import { randomUUID } from "node:crypto";
import {
	type CommittedIOSRecording,
	IOS_CAPTURE_ERROR_CODES,
	type IOSCaptureEvent,
	type IOSCaptureSnapshot,
	type IOSRecordingOptions,
	type NativeCaptureResult,
} from "../../../../src/shared/iosCapture";
import {
	acquireRecordingLease,
	type RecordingLease,
	releaseRecordingLease,
} from "../recordingLease";
import type { IOSHelperTransport } from "./helperProcess";
import type { IOSPreviewFrame } from "./preview";
import type { IOSCaptureJournal, IOSSessionStorage } from "./storage";

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: Error) => void;
}
function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	void promise.catch(() => {
		/* Failure is retained by the authoritative controller. */
	});
	return { promise, resolve, reject };
}

export interface IOSControllerDependencies {
	enabled: boolean;
	createHelper: () => Promise<IOSHelperTransport>;
	allocate: (sessionId: string) => Promise<IOSSessionStorage>;
	permissions: (options: IOSRecordingOptions) => Promise<void>;
	finalize: (
		storage: IOSSessionStorage,
		result: NativeCaptureResult,
		signal?: AbortSignal,
	) => Promise<CommittedIOSRecording>;
	releaseUnused: (storage: IOSSessionStorage) => Promise<void>;
	discard: (storage: IOSSessionStorage) => Promise<void>;
	onCommitted: (recording: CommittedIOSRecording) => void | Promise<void>;
	journal?: (storage: IOSSessionStorage, patch: Partial<IOSCaptureJournal>) => Promise<void>;
	checkSpace?: (storage: IOSSessionStorage, elapsedMs: number) => Promise<boolean>;
	setCapturing?: (capturing: boolean) => void;
	shutdownGraceMs?: number;
}

export function initialIOSCaptureSnapshot(enabled: boolean): IOSCaptureSnapshot {
	return {
		sequence: 0,
		generation: 0,
		sessionId: null,
		phase: enabled ? "idle" : "unavailable",
		devices: [],
		microphones: [],
		source: null,
		options: null,
		format: null,
		mode: null,
		elapsedMs: 0,
		acceptedVideoSamples: 0,
		warningCodes: [],
		error: null,
	};
}

/** The sole owner of capture state, terminal work, and renderer-independent handoff. */
export class IOSCaptureController {
	private state: IOSCaptureSnapshot;
	private listeners = new Set<(state: IOSCaptureSnapshot) => void>();
	private previewListeners = new Set<(frame: IOSPreviewFrame) => void>();
	private helper?: IOSHelperTransport;
	private helperPromise?: Promise<IOSHelperTransport>;
	private helperEpoch = 0;
	private preparationRevision = 0;
	private closingHelper?: Promise<void>;
	private releasing = false;
	private cleanupHelper: Array<() => void> = [];
	private lastEvent = -1;
	private lease?: RecordingLease;
	private storage?: IOSSessionStorage;
	private inventoryWait?: Deferred<IOSCaptureSnapshot>;
	private inventoryTimer?: ReturnType<typeof setTimeout>;
	private prepareWait?: Deferred<IOSCaptureSnapshot>;
	private startWait?: Deferred<IOSCaptureSnapshot>;
	private terminal?: Deferred<CommittedIOSRecording>;
	// A native helper can exit before media assembly finishes and another take starts.
	private readonly savingSessions = new Set<string>();
	private finalization?: Promise<void>;
	private finalizationAbort?: AbortController;
	private timer?: ReturnType<typeof setTimeout>;
	private stopSent = false;
	private stopReason = "user-stop";
	private discardRequested = false;
	private webcamOwnerId?: number;
	private previewSequence = -1;
	private checkingSpace = false;
	private committed?: CommittedIOSRecording;

	constructor(private readonly deps: IOSControllerDependencies) {
		this.state = initialIOSCaptureSnapshot(deps.enabled);
	}
	getSnapshot(): IOSCaptureSnapshot {
		return structuredClone(this.state);
	}
	getSavingSessions(): ReadonlySet<string> {
		return this.savingSessions;
	}
	getCommitted(): CommittedIOSRecording | undefined {
		return this.committed;
	}
	subscribe(listener: (state: IOSCaptureSnapshot) => void) {
		this.listeners.add(listener);
		listener(this.getSnapshot());
		return () => {
			this.listeners.delete(listener);
		};
	}
	onPreview(listener: (frame: IOSPreviewFrame) => void) {
		this.previewListeners.add(listener);
		return () => {
			this.previewListeners.delete(listener);
		};
	}
	private update(patch: Partial<IOSCaptureSnapshot>) {
		this.state = { ...this.state, ...patch, sequence: this.state.sequence + 1 };
		for (const listener of this.listeners) listener(this.getSnapshot());
	}
	private assertEnabled() {
		if (!this.deps.enabled) throw new Error("UNSUPPORTED_PLATFORM");
	}
	private assertSession(id: string) {
		if (!id || id !== this.state.sessionId) throw new Error("INVALID_REQUEST");
	}
	private clearTimer() {
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
	}
	private settleInventory(error?: Error) {
		if (this.inventoryTimer) clearTimeout(this.inventoryTimer);
		this.inventoryTimer = undefined;
		const waiting = this.inventoryWait;
		this.inventoryWait = undefined;
		if (error) waiting?.reject(error);
		else waiting?.resolve(this.getSnapshot());
	}
	private assertCanDiscover() {
		if (
			["preparing", "starting", "recording", "stopping", "finalising"].includes(
				this.state.phase,
			)
		)
			throw new Error("RECORDING_BUSY");
	}
	private releaseLease() {
		if (!this.lease) return;
		releaseRecordingLease(this.lease);
		this.lease = undefined;
		this.deps.setCapturing?.(false);
	}
	private armTimeout(code: string) {
		this.clearTimer();
		this.timer = setTimeout(() => {
			this.fail(new Error(code));
			void this.closeHelper();
		}, 10_000);
	}
	// A preparation never owns media. Detach its storage before awaiting teardown so
	// delayed cleanup cannot affect a replacement session or a take that has started.
	private detachPreparation() {
		if (this.state.phase !== "preparing" && this.state.phase !== "ready") return;
		const storage = this.storage;
		this.storage = undefined;
		return storage;
	}
	private isSavingCurrentTake() {
		return !!this.state.sessionId && this.savingSessions.has(this.state.sessionId);
	}
	private fail(error: Error) {
		const unused = this.detachPreparation();
		// Once the helper supplies a complete result, the finalizer owns the stop
		// promise independently of the helper's lifetime. Quit can still abort it.
		if (!this.isSavingCurrentTake() || this.finalizationAbort?.signal.aborted) {
			this.finalizationAbort = undefined;
			this.terminal?.reject(error);
		}
		this.preparationRevision++;
		this.clearTimer();
		this.prepareWait?.reject(error);
		this.prepareWait = undefined;
		this.startWait?.reject(error);
		this.startWait = undefined;
		this.settleInventory(error);
		const code =
			IOS_CAPTURE_ERROR_CODES.find((candidate) => candidate === error.message) ??
			"HELPER_EXITED";
		this.update({
			phase: this.state.acceptedVideoSamples ? "recoveryAvailable" : "failed",
			error: { code, recoverable: !!this.storage },
		});
		void this.closeHelper().finally(() => {
			this.releaseLease();
			if (unused) return this.deps.releaseUnused(unused);
		});
		if (this.storage)
			void this.deps.journal?.(this.storage, { state: "interrupted" }).catch(() => {
				/* Failure is retained by the authoritative controller. */
			});
	}
	private async ensureHelper(): Promise<IOSHelperTransport> {
		if (this.closingHelper) await this.closingHelper;
		if (this.helperPromise) return this.helperPromise;
		const epoch = this.helperEpoch;
		this.helperPromise = (async () => {
			const helper = await this.deps.createHelper();
			if (epoch !== this.helperEpoch) {
				await helper.shutdown();
				throw new Error("HELPER_UNAVAILABLE");
			}
			this.helper = helper;
			this.lastEvent = -1;
			this.cleanupHelper = [
				helper.onEvent((event) => this.receive(event)),
				helper.onExit((error) => {
					this.fail(error);
					void this.closeHelper();
				}),
				helper.onPreview((frame) => {
					if (
						frame.generation !== this.state.generation ||
						frame.sequence <= this.previewSequence
					)
						return;
					this.previewSequence = frame.sequence;
					for (const listener of this.previewListeners) listener(frame);
				}),
				helper.onWarning?.((code) =>
					this.update({
						warningCodes: [...new Set([...this.state.warningCodes, code])].slice(-32),
					}),
				) ?? (() => undefined),
			];
			await helper.request({ command: "hello" });
			return helper;
		})();
		return this.helperPromise;
	}
	private async closeHelper() {
		this.settleInventory(new Error("HELPER_UNAVAILABLE"));
		if (this.closingHelper) return this.closingHelper;
		this.helperEpoch++;
		const helper = this.helper;
		const pending = this.helperPromise;
		this.helper = undefined;
		this.helperPromise = undefined;
		for (const cleanup of this.cleanupHelper.splice(0)) cleanup();
		this.update({
			devices: [],
			microphones: [],
			phase: this.state.phase === "discovering" ? "idle" : this.state.phase,
		});
		this.closingHelper = helper
			? helper.shutdown()
			: pending
				? pending.then(
						() => undefined,
						() => undefined,
					)
				: Promise.resolve();
		try {
			await this.closingHelper;
		} finally {
			this.closingHelper = undefined;
		}
	}
	async discover(): Promise<IOSCaptureSnapshot> {
		this.assertEnabled();
		this.assertCanDiscover();
		if (this.inventoryWait) return this.inventoryWait.promise;
		this.inventoryWait = deferred();
		const waiting = this.inventoryWait;
		if (["idle", "failed", "unavailable", "completed", "cancelled"].includes(this.state.phase))
			this.update({ phase: "discovering", error: null });
		// Bound the observation window without stopping native discovery or its later updates.
		this.inventoryTimer = setTimeout(() => {
			if (this.inventoryWait !== waiting) return;
			this.update({ phase: this.state.phase === "discovering" ? "idle" : this.state.phase });
			this.settleInventory();
		}, 5_000);
		const helperEpoch = this.helperEpoch;
		void (async () => {
			try {
				const helper = await this.ensureHelper();
				if (helper !== this.helper) return;
				// A recording may have started while helper startup or its hello was pending.
				this.assertCanDiscover();
				await helper.request({ command: "discover" });
			} catch (error) {
				// Observation may have timed out while this same helper was still starting.
				if (helperEpoch !== this.helperEpoch) return;
				if ((error as Error).message === "RECORDING_BUSY") {
					if (this.inventoryWait === waiting) this.settleInventory(error as Error);
				} else this.fail(error as Error);
			}
		})();
		return waiting.promise;
	}
	async prepare(input: {
		deviceToken: string;
		generation: number;
		options: IOSRecordingOptions;
	}): Promise<IOSCaptureSnapshot> {
		this.assertEnabled();
		if (
			this.releasing ||
			this.closingHelper ||
			["preparing", "starting", "recording", "stopping", "finalising"].includes(
				this.state.phase,
			)
		)
			throw new Error("RECORDING_BUSY");
		const source = this.state.devices.find(
			(device) =>
				device.deviceToken === input.deviceToken && device.generation === input.generation,
		);
		if (!source) throw new Error("DEVICE_NOT_FOUND");
		if (
			input.options.microphoneToken &&
			!this.state.microphones.some((mic) => mic.token === input.options.microphoneToken)
		)
			throw new Error("DEVICE_NOT_FOUND");
		const unused = this.detachPreparation();
		const previousSessionId = this.state.phase === "ready" ? this.state.sessionId : null;
		if (!previousSessionId) this.lease = acquireRecordingLease("ios-device");
		const revision = ++this.preparationRevision;
		const assertPreparing = () => {
			if (revision !== this.preparationRevision || this.state.phase !== "preparing")
				throw new Error("INVALID_REQUEST");
		};
		this.stopSent = false;
		this.stopReason = "user-stop";
		this.discardRequested = false;
		this.finalization = undefined;
		this.finalizationAbort = undefined;
		this.committed = undefined;
		this.terminal = deferred();
		this.prepareWait = deferred();
		const waiting = this.prepareWait;
		this.previewSequence = -1;
		const sessionId = randomUUID();
		this.storage = undefined;
		this.update({
			phase: "preparing",
			discarding: false,
			generation: this.state.generation + 1,
			sessionId,
			source,
			options: input.options,
			format: null,
			mode: null,
			acceptedVideoSamples: 0,
			elapsedMs: 0,
			warningCodes: [],
			error: null,
		});
		try {
			if (previousSessionId) {
				// Retain the helper and lease across input release so inventory tokens stay valid.
				try {
					await this.helper?.request({
						command: "release",
						sessionId: previousSessionId,
					});
				} finally {
					if (unused) await this.deps.releaseUnused(unused);
				}
				assertPreparing();
			}
			await this.deps.permissions(input.options);
			assertPreparing();
			const storage = await this.deps.allocate(sessionId);
			if (revision !== this.preparationRevision) {
				await this.deps.releaseUnused(storage);
				throw new Error("INVALID_REQUEST");
			}
			assertPreparing();
			this.storage = storage;
			const helper = await this.ensureHelper();
			assertPreparing();
			this.armTimeout("NO_VIDEO_SAMPLES");
			await helper.request({
				command: "prepare",
				sessionId,
				generation: this.state.generation,
				payload: {
					deviceToken: input.deviceToken,
					inventoryGeneration: input.generation,
					options: input.options,
				},
				storage: {
					sessionRoot: this.storage.directory,
					allowedRelativeNames: [
						"source-video.mov",
						"device-audio.mov",
						"microphone.mov",
						"native-timing.json",
					],
				},
			});
			return await waiting.promise;
		} catch (error) {
			if (revision === this.preparationRevision) {
				this.fail(error as Error);
				await this.closeHelper();
			}
			throw error;
		}
	}
	async setPreviewEnabled(enabled: boolean): Promise<void> {
		if (!this.state.sessionId || !this.helper || this.state.phase === "preparing") return;
		await this.helper.request({
			command: "setPreviewEnabled",
			sessionId: this.state.sessionId,
			generation: this.state.generation,
			payload: { enabled },
		});
	}
	claimWebcamStorage(fileName: string, ownerId: number): IOSSessionStorage {
		if (
			this.webcamOwnerId !== ownerId ||
			this.discardRequested ||
			!this.storage ||
			this.state.sessionId !== this.storage.sessionId ||
			!["recording", "stopping", "finalising", "completed", "interrupted"].includes(
				this.state.phase,
			) ||
			fileName !== `ios-${this.storage.sessionId}-webcam.webm`
		)
			throw new Error("INVALID_REQUEST");
		// One stream per take, even after remuxing removes the original WebM.
		this.webcamOwnerId = undefined;
		return this.storage;
	}
	start(sessionId: string, ownerId?: number): Promise<IOSCaptureSnapshot> {
		this.assertSession(sessionId);
		if (this.releasing) return Promise.reject(new Error("RECORDING_BUSY"));
		if (this.state.phase !== "ready" || !this.helper || !this.storage)
			return Promise.reject(new Error("INVALID_REQUEST"));
		this.webcamOwnerId = ownerId;
		this.startWait = deferred();
		const waiting = this.startWait;
		this.update({ phase: "starting", acceptedVideoSamples: 0 });
		this.armTimeout("NO_VIDEO_SAMPLES");
		void (async () => {
			try {
				await this.deps.journal?.(this.storage!, { state: "starting" });
				if (this.state.phase !== "starting" || this.state.sessionId !== sessionId) return;
				await this.helper!.request({ command: "start", sessionId });
			} catch (error) {
				if (this.state.sessionId === sessionId) this.fail(error as Error);
			}
		})();
		return waiting.promise;
	}
	stop(sessionId: string, reason = "user-stop"): Promise<CommittedIOSRecording> {
		this.assertSession(sessionId);
		if (this.stopReason === "user-stop") this.stopReason = reason;
		if (this.committed) return Promise.resolve(this.committed);
		if (this.terminal && this.isSavingCurrentTake()) return this.terminal.promise;
		if (
			!this.terminal ||
			!["starting", "recording", "stopping", "finalising"].includes(this.state.phase)
		)
			return Promise.reject(new Error("INVALID_REQUEST"));
		if (!this.stopSent && !this.finalization) {
			this.stopSent = true;
			this.clearTimer();
			this.startWait?.reject(new Error("NO_VIDEO_SAMPLES"));
			this.startWait = undefined;
			this.update({ phase: "stopping", discarding: this.discardRequested });
			this.armTimeout("FINALIZATION_FAILED");
			void this.helper
				?.request({ command: "stop", sessionId })
				.catch((error) => this.fail(error));
		}
		return this.terminal.promise;
	}
	async cancel(sessionId: string, discardAcceptedMedia: boolean): Promise<void> {
		this.assertSession(sessionId);
		// A discard dialog can outlive the take. Its ID stays current through editor handoff.
		if (!["preparing", "ready", "starting", "recording"].includes(this.state.phase))
			throw new Error("INVALID_REQUEST");
		if (this.state.phase === "starting" || this.state.phase === "recording") {
			if (!discardAcceptedMedia && this.state.acceptedVideoSamples > 0)
				throw new Error("INVALID_REQUEST");
			this.discardRequested = discardAcceptedMedia;
			try {
				await this.stop(sessionId);
			} catch (error) {
				if ((error as Error).message !== "NO_VIDEO_SAMPLES") throw error;
			}
			return;
		}
		await this.release(sessionId);
		// Release allows discovery and a new preparation while cleanup is pending.
		if (this.state.phase === "idle" && !this.state.sessionId)
			this.update({ phase: "cancelled" });
	}
	async release(sessionId: string): Promise<void> {
		this.assertSession(sessionId);
		if (
			this.releasing ||
			["starting", "recording", "stopping", "finalising"].includes(this.state.phase)
		)
			throw new Error("RECORDING_BUSY");
		this.releasing = true;
		const unused = this.detachPreparation();
		this.startWait?.reject(new Error("INVALID_REQUEST"));
		this.startWait = undefined;
		this.preparationRevision++;
		this.prepareWait?.reject(new Error("INVALID_REQUEST"));
		this.prepareWait = undefined;
		this.clearTimer();
		try {
			if (this.helper) await this.helper.request({ command: "release", sessionId });
		} finally {
			try {
				await this.closeHelper();
			} finally {
				this.releasing = false;
				this.releaseLease();
				this.clearSource();
				if (unused) await this.deps.releaseUnused(unused);
			}
		}
	}
	private clearSource() {
		this.update({
			phase: "idle",
			sessionId: null,
			source: null,
			options: null,
			format: null,
			mode: null,
			devices: [],
			microphones: [],
		});
	}
	private journalCurrent(patch: Partial<IOSCaptureJournal>) {
		if (!this.storage) return;
		const revision = this.preparationRevision;
		void this.deps.journal?.(this.storage, patch).catch((error) => {
			if (revision === this.preparationRevision) this.fail(error);
		});
	}
	private receive(event: IOSCaptureEvent) {
		if (event.sequence <= this.lastEvent) return;
		this.lastEvent = event.sequence;
		if (event.event === "inventoryChanged") {
			const hasDevices = event.payload.devices.length > 0;
			this.update({
				devices: event.payload.devices,
				microphones: event.payload.microphones,
				phase: this.state.phase === "discovering" && hasDevices ? "idle" : this.state.phase,
			});
			if (hasDevices) this.settleInventory();
			return;
		}
		if (event.event === "accepted" || (event.event === "error" && event.requestId)) return;
		if (
			(event.sessionId && event.sessionId !== this.state.sessionId) ||
			(event.generation !== undefined && event.generation !== this.state.generation)
		)
			return;
		switch (event.event) {
			case "prepared":
				if (
					this.state.phase !== "preparing" ||
					event.payload.source.deviceToken !== this.state.source?.deviceToken
				)
					return;
				this.clearTimer();
				this.update({
					phase: "ready",
					format: event.payload.format,
					mode: event.payload.mode,
				});
				this.journalCurrent({ format: event.payload.format, mode: event.payload.mode });
				this.prepareWait?.resolve(this.getSnapshot());
				this.prepareWait = undefined;
				break;
			case "recordingStarted":
				if (!["starting", "stopping"].includes(this.state.phase)) return;
				if (!this.stopSent) this.clearTimer();
				this.update({
					phase: this.stopSent ? "stopping" : "recording",
					acceptedVideoSamples: event.payload.acceptedVideoSamples,
				});
				this.deps.setCapturing?.(true);
				this.startWait?.resolve(this.getSnapshot());
				this.startWait = undefined;
				this.journalCurrent({ state: "recording" });
				break;
			case "progress":
				if (!["recording", "stopping"].includes(this.state.phase)) return;
				this.update({
					elapsedMs: event.payload.elapsedMs,
					acceptedVideoSamples: event.payload.acceptedVideoSamples,
				});
				if (this.storage && this.deps.checkSpace && !this.checkingSpace) {
					this.checkingSpace = true;
					const sessionId = this.state.sessionId;
					void this.deps
						.checkSpace(this.storage, this.state.elapsedMs)
						.then((enough) => {
							if (
								!enough &&
								sessionId === this.state.sessionId &&
								this.state.phase === "recording"
							) {
								this.update({
									warningCodes: [...this.state.warningCodes, "DISK_SPACE_LOW"],
								});
								void this.stop(sessionId!, "DISK_SPACE_LOW").catch(() => {
									/* Failure is retained by the authoritative controller. */
								});
							}
						})
						.catch(() => {
							if (sessionId && sessionId === this.state.sessionId)
								void this.stop(sessionId).catch(() => {
									/* Failure is retained by the authoritative controller. */
								});
						})
						.finally(() => {
							this.checkingSpace = false;
						});
				}
				break;
			case "warning":
				this.update({
					warningCodes: [
						...new Set([...this.state.warningCodes, event.payload.code]),
					].slice(-32),
				});
				break;
			case "nativeFinalized":
				this.finish(event.payload.result);
				break;
			case "error":
				this.fail(new Error(event.payload.code));
				break;
		}
	}
	private finish(result: NativeCaptureResult) {
		if (
			this.finalization ||
			!this.storage ||
			result.sessionId !== this.state.sessionId ||
			!["starting", "recording", "stopping"].includes(this.state.phase) ||
			result.video.sampleCount < 1
		)
			return;
		this.clearTimer();
		if (["user-stop", "stopped"].includes(result.stopReason)) {
			const reason =
				this.stopReason !== "user-stop"
					? this.stopReason
					: this.state.warningCodes.includes("AUDIO_INTERRUPTED")
						? "AUDIO_INTERRUPTED"
						: result.stopReason;
			result = { ...result, stopReason: reason };
		}
		const storage = this.storage;
		const terminal = this.terminal;
		const abort = new AbortController();
		this.finalizationAbort = abort;
		// A helper failure can release the lease while muxing continues. Only the
		// owning finalizer may change the controller, even if the old movie saves.
		const ownsSession = () =>
			this.finalizationAbort === abort &&
			this.storage === storage &&
			this.state.sessionId === storage.sessionId;
		this.savingSessions.add(storage.sessionId);
		this.finalization = (async () => {
			try {
				// A first-sample checkpoint failure can finalize valid video before
				// recordingStarted. Return its actual state without claiming a live take.
				this.update({
					phase: "finalising",
					acceptedVideoSamples: result.video.sampleCount,
				});
				this.startWait?.resolve(this.getSnapshot());
				this.startWait = undefined;
				if (this.discardRequested) {
					await this.closeHelper();
					await this.deps.discard(storage);
					terminal?.reject(new Error("NO_VIDEO_SAMPLES"));
					if (!ownsSession()) return;
					this.releaseLease();
					this.update({ phase: "cancelled" });
					return;
				}
				const recording = await this.deps.finalize(storage, result, abort.signal);
				if (ownsSession() && this.state.phase === "finalising") await this.closeHelper();
				if (abort.signal.aborted) throw new Error("FINALIZATION_FAILED");
				await this.deps.onCommitted(recording);
				terminal?.resolve(recording);
				if (!ownsSession()) return;
				this.committed = recording;
				this.releaseLease();
				this.update({
					error: null,
					phase: recording.captureMetadata.interrupted ? "interrupted" : "completed",
				});
			} catch (error) {
				terminal?.reject(error as Error);
				if (ownsSession() && this.state.phase === "finalising") this.fail(error as Error);
			} finally {
				this.savingSessions.delete(storage.sessionId);
			}
		})();
	}
	async shutdown(): Promise<void> {
		const unused = this.detachPreparation();
		this.preparationRevision++;
		this.prepareWait?.reject(new Error("INVALID_REQUEST"));
		this.prepareWait = undefined;
		if (
			this.state.sessionId &&
			(this.isSavingCurrentTake() ||
				["starting", "recording", "stopping", "finalising"].includes(this.state.phase))
		) {
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const finished = await Promise.race([
				this.stop(this.state.sessionId, "app-quit").then(
					() => true,
					() => true,
				),
				new Promise<false>((resolve) => {
					timeout = setTimeout(() => resolve(false), this.deps.shutdownGraceMs ?? 10_000);
				}),
			]);
			if (timeout) clearTimeout(timeout);
			if (!finished) {
				this.finalizationAbort?.abort();
				this.fail(new Error("FINALIZATION_FAILED"));
			}
		}
		this.clearTimer();
		await this.closeHelper();
		this.releaseLease();
		// The editor can cancel quit after the helper and device lease are gone.
		if (this.state.phase === "preparing" || this.state.phase === "ready") this.clearSource();
		if (unused) await this.deps.releaseUnused(unused);
	}
}
