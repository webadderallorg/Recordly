import { useEffect, useRef, useState } from "react";
import { reportPreviewProxyDiagnostic } from "@/lib/preview-proxy/diagnostics";
import {
	type PreviewMediaInfo,
	type PreviewProxyBridge,
	preparePreviewProxy,
	previewProxyFailureDetails,
} from "@/lib/preview-proxy/proxyMedia";

type Request = {
	key: string;
	controller: AbortController;
};

type Ready = {
	key: string;
	videoUrl: string;
	webcamUrl?: string;
	original: PreviewMediaInfo;
	active: boolean;
};

type Job = { key: string; progress: number };

function getProxyBridge(): PreviewProxyBridge | null {
	const api = window.electronAPI;
	if (!api || !api.openPreviewProxy || !api.writePreviewProxy || !api.finishPreviewProxy) {
		return null;
	}
	return {
		openPreviewProxy: api.openPreviewProxy,
		writePreviewProxy: api.writePreviewProxy,
		finishPreviewProxy: api.finishPreviewProxy,
		transcodeNativePreviewProxy: api.transcodeNativePreviewProxy,
		getPreviewProxyProgress: api.getPreviewProxyProgress,
	};
}

export function useEditorPreviewProxy(sourcePath: string | null, webcamPath: string | null) {
	const key = JSON.stringify([sourcePath, webcamPath]);
	const request = useRef<Request | null>(null);
	const [job, setJob] = useState<Job | null>(null);
	const [result, setResult] = useState<Ready | null>(null);
	const [failedKey, setFailedKey] = useState<string | null>(null);
	const bridge = getProxyBridge();

	useEffect(() => {
		// Invalidate previous UI state as well as the worker. Returning to a
		// previously opened source must not revive its canceled job or URL.
		setJob((value) => (value?.key === key ? value : null));
		setResult((value) => (value?.key === key ? value : null));
		setFailedKey((value) => (value === key ? value : null));
		return () => {
			if (request.current?.key === key) {
				request.current.controller.abort();
				request.current = null;
			}
		};
	}, [key]);

	const ready = result?.key === key ? result : null;
	const progress = job?.key === key ? job.progress : null;
	const failed = failedKey === key;

	function cancel() {
		const pending = request.current;
		if (pending?.key !== key) return;
		request.current = null;
		pending.controller.abort();
		setJob(null);
		reportPreviewProxyDiagnostic({ status: "canceled" });
	}

	async function prepare(video: HTMLVideoElement, onActivate: () => void) {
		if (!sourcePath || !bridge || request.current?.key === key) return;
		const original = {
			width: video.videoWidth,
			height: video.videoHeight,
			duration: video.duration,
		};
		if (
			original.width <= 0 ||
			original.height <= 0 ||
			!Number.isFinite(original.duration) ||
			original.duration <= 0
		)
			return;
		request.current?.controller.abort();
		const controller = new AbortController();
		const pending = { key, controller };
		request.current = pending;
		setFailedKey(null);
		setResult(null);
		setJob({ key, progress: 0 });
		reportPreviewProxyDiagnostic({ status: "preparing" });
		const { signal } = controller;

		let lastPercent = 0;
		function showProgress(progress: number) {
			if (!Number.isFinite(progress) || request.current !== pending) return;
			const percent = Math.floor(Math.max(0, Math.min(1, progress)) * 100);
			if (percent <= lastPercent) return;
			lastPercent = percent;
			setJob({ key, progress: percent / 100 });
		}

		try {
			const videoUrl = await preparePreviewProxy({
				bridge,
				path: sourcePath,
				regenerate: failed,
				sourceInfo: original,
				signal,
				onProgress: (progress) => showProgress(webcamPath ? progress / 2 : progress),
				onBackend: (backend) => {
					if (request.current === pending)
						reportPreviewProxyDiagnostic({ status: "ready", ...backend });
				},
			});
			// One encode at a time leaves capacity for the editor. A webcam codec
			// failure must not block an otherwise useful screen proxy.
			const webcamUrl = webcamPath
				? await preparePreviewProxy({
						bridge,
						path: webcamPath,
						regenerate: failed,
						signal,
						onProgress: (progress) => showProgress(0.5 + progress / 2),
					}).catch((error: unknown) => {
						if (!signal.aborted)
							console.warn(
								"[preview-proxy] Webcam",
								previewProxyFailureDetails(error),
							);
						return undefined;
					})
				: undefined;
			if (request.current === pending) {
				// Don't interrupt playback if the user started it while the worker was running.
				const active = video.paused;
				if (active) onActivate();
				setResult({ key, videoUrl, webcamUrl, original, active });
			}
		} catch (error) {
			if (request.current === pending && !signal.aborted) {
				const details = previewProxyFailureDetails(error);
				console.warn("[preview-proxy] Screen", details);
				reportPreviewProxyDiagnostic({ status: "fallback", ...details });
				setFailedKey(key);
			}
		} finally {
			if (request.current === pending) {
				request.current = null;
				setJob(null);
			}
		}
	}

	function toggle() {
		setResult((previous) =>
			previous?.key === key ? { ...previous, active: !previous.active } : previous,
		);
	}

	function fallback() {
		cancel();
		reportPreviewProxyDiagnostic({
			status: "fallback",
			stage: "playback",
			error: "DecodeError",
		});
		setResult(null);
		setFailedKey(key);
	}

	function fallbackWebcam(webcamUrl: string) {
		setResult((previous) =>
			previous?.key === key && previous.webcamUrl === webcamUrl
				? { ...previous, webcamUrl: undefined }
				: previous,
		);
	}

	return {
		available: Boolean(bridge && sourcePath),
		ready,
		progress,
		failed,
		cancel,
		prepare,
		toggle,
		fallback,
		fallbackWebcam,
	};
}
