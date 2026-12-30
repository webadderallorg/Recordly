import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
	IOS_CAPTURE_CAPABILITIES,
	type IOSCaptureSnapshot,
	type IOSDeviceSource,
	type IOSRecordingOptions,
} from "@/shared/iosCapture";
import type { IOSCaptureAPI } from "@/shared/iosCaptureAPI";
import { type IOSWebcam, prepareIOSWebcam } from "./iosWebcam";

export const EMPTY_IOS_SNAPSHOT: IOSCaptureSnapshot = {
	sequence: 0,
	generation: 0,
	sessionId: null,
	phase: "unavailable",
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

/** View adapter only. Session lifetime and editor handoff belong to main. */
export function createIOSRecorderAdapter(
	api: IOSCaptureAPI | undefined,
	getCamera?: () => IOSWebcam | undefined,
) {
	let camera: ReturnType<typeof prepareIOSWebcam> | undefined;
	let closingCamera: Promise<string | null> | undefined;
	function closeCamera(discard = false) {
		if (!camera) return;
		closingCamera = camera.close(discard);
		camera = undefined;
	}
	let snapshot = EMPTY_IOS_SNAPSHOT;
	let preparationEpoch = 0;
	const listeners = new Set<() => void>();
	const pending = new Map<string, Promise<unknown>>();
	const accept = (next: IOSCaptureSnapshot) => {
		if (next.sequence < snapshot.sequence) return;
		// A cancelled quit can release the session before a permission prompt settles.
		if (snapshot.sessionId && !next.sessionId) preparationEpoch++;
		snapshot = next;
		if (camera) {
			if (next.sessionId !== camera.sessionId) closeCamera();
			else if (next.discarding) closeCamera(true);
			else if (next.phase === "recording") camera.begin(next.elapsedMs);
			else if (["stopping", "finalising", "completed", "interrupted"].includes(next.phase)) {
				// A native interruption or tray action can finish the take without a HUD click.
				void stop(camera.sessionId).catch(() => {
					// Main reports cancellation or failure through the authoritative snapshot.
				});
				closeCamera();
			} else if (["cancelled", "failed", "recoveryAvailable"].includes(next.phase))
				closeCamera();
		}
		listeners.forEach((listener) => listener());
	};
	const requireAPI = () => {
		if (!api) throw new Error("HELPER_UNAVAILABLE");
		return api;
	};
	const session = () => {
		if (!snapshot.sessionId) throw new Error("INVALID_REQUEST");
		return snapshot.sessionId;
	};
	const once = <T>(key: string, action: () => Promise<T>): Promise<T> => {
		const existing = pending.get(key);
		if (existing) return existing as Promise<T>;
		const promise = Promise.resolve()
			.then(action)
			.finally(() => pending.delete(key));
		pending.set(key, promise);
		return promise;
	};
	function stop(id: string) {
		const companion = camera?.sessionId === id ? camera : undefined;
		return once(`stop:${id}`, async () => {
			const committed = await requireAPI().stop(id);
			if (companion) {
				if (camera === companion) closeCamera();
				await companion.attach(committed);
			}
			return committed;
		});
	}
	return {
		accept,
		closeCamera,
		getSnapshot: () => snapshot,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		refresh: async () => {
			accept(await requireAPI().getSnapshot());
		},
		prepare: (source: IOSDeviceSource, options: IOSRecordingOptions) =>
			once(
				`prepare:${preparationEpoch}:${source.deviceToken}:${source.generation}:${JSON.stringify(options)}`,
				async () => {
					const next = await requireAPI().prepare({
						deviceToken: source.deviceToken,
						generation: source.generation,
						options,
					});
					accept(next);
					return next;
				},
			),
		startPrepared: (expectedSessionId = snapshot.sessionId, isCancelled?: () => boolean) =>
			once("start", async () => {
				const next = await requireAPI().getSnapshot();
				accept(next);
				if (isCancelled?.()) return;
				if (next.sessionId !== expectedSessionId) throw new Error("INVALID_REQUEST");
				if (next.phase !== "ready" || !next.format || !next.mode || !next.sessionId)
					throw new Error("NO_VIDEO_SAMPLES");
				const webcam = getCamera?.();
				if (webcam?.enabled) {
					if (closingCamera) await closingCamera;
					if (isCancelled?.()) return;
					if (snapshot.sessionId !== next.sessionId || snapshot.phase !== "ready")
						throw new Error("INVALID_REQUEST");
					camera = prepareIOSWebcam(webcam, next.sessionId);
				}
				try {
					accept(await requireAPI().start(next.sessionId));
				} catch (error) {
					if (camera?.sessionId === next.sessionId) closeCamera();
					throw error;
				}
			}),
		stop: () => stop(session()),
		cancel: (discardAcceptedMedia: boolean) =>
			once("cancel", () => requireAPI().cancel(session(), discardAcceptedMedia)),
		release: () => once("release", () => requireAPI().release(session())),
		capabilities: { ...IOS_CAPTURE_CAPABILITIES, supportsWebcam: Boolean(getCamera) },
	};
}

export function useIOSDeviceRecorder(iosWebcam?: IOSWebcam) {
	const api = window.electronAPI?.iosCapture;
	const camera = useRef(iosWebcam);
	camera.current = iosWebcam;
	const supportsWebcam = !!iosWebcam;
	const adapter = useMemo(
		() => createIOSRecorderAdapter(api, supportsWebcam ? () => camera.current : undefined),
		[api, supportsWebcam],
	);
	const snapshot = useSyncExternalStore(
		adapter.subscribe,
		adapter.getSnapshot,
		adapter.getSnapshot,
	);
	const [enabled, setEnabled] = useState(false);
	useEffect(() => {
		if (!api) return;
		let live = true;
		const off = api.onState(adapter.accept);
		void api
			.getCapabilities()
			.then((value) => {
				if (live) setEnabled(value.enabled);
			})
			.catch(() => undefined);
		void adapter.refresh().catch(() => undefined);
		return () => {
			live = false;
			off();
			adapter.closeCamera();
		};
	}, [api, adapter]);
	return { ...adapter, snapshot, enabled };
}

/** Preview ownership is independent of capture ownership. Never releases the session. */
export function useIOSPreview(snapshot: IOSCaptureSnapshot, visible: boolean) {
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const api = window.electronAPI?.iosCapture;
	const previewActive = visible && snapshot.phase !== "preparing";
	useEffect(() => {
		if (!api || !previewActive) return;
		const off = subscribeIOSPreview(api, snapshot.generation, setPreviewUrl);
		return () => {
			off();
			setPreviewUrl(null);
		};
	}, [api, previewActive, snapshot.generation]);
	return previewUrl;
}

export async function startIOSRecordingAfterCountdown({
	delay,
	countdown,
	start,
	isCancelled,
	setActive,
}: {
	delay: number;
	countdown: (seconds: number) => Promise<{ success: boolean; cancelled?: boolean }>;
	start: () => Promise<void>;
	isCancelled: () => boolean;
	setActive: (active: boolean) => void;
}) {
	try {
		if (delay > 0) {
			setActive(true);
			const result = await countdown(delay);
			if (!result.success || result.cancelled) return;
		}
		if (!isCancelled()) await start();
	} finally {
		setActive(false);
	}
}

export function subscribeIOSPreview(
	api: IOSCaptureAPI,
	generation: number,
	present: (url: string) => void,
	urls: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL,
) {
	let url: string | null = null;
	let sequence = -1;
	let live = true;
	const off = api.onPreview((frame) => {
		if (
			!live ||
			frame.generation !== generation ||
			frame.sequence <= sequence ||
			frame.jpeg.byteLength > 128 * 1024 ||
			frame.jpeg.byteLength === 0
		)
			return;
		sequence = frame.sequence;
		const next = urls.createObjectURL(
			new Blob([new Uint8Array(frame.jpeg)], { type: "image/jpeg" }),
		);
		if (url) urls.revokeObjectURL(url);
		url = next;
		present(next);
	});
	void api.setPreviewEnabled(true).catch(() => undefined);
	return () => {
		live = false;
		off();
		void api.setPreviewEnabled(false).catch(() => undefined);
		if (url) urls.revokeObjectURL(url);
	};
}
