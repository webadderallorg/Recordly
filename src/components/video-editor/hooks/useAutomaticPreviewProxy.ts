import { useEffect, useEffectEvent, useState } from "react";
import { type PreviewMediaInfo, readPreviewMediaInfo } from "@/lib/preview-proxy/proxyMedia";
import type { PlaybackState, useEditorPreviewProxy } from "./useEditorPreviewProxy";

// Resolution alone misses imported videos with widely spaced keyframes.
// Use actual paused seek latency for those, without issuing any extra seeks.
export function needsPreviewProxy(info: PreviewMediaInfo, slow = false) {
	const { width, height, duration } = info;
	if (![width, height, duration].every((n) => Number.isFinite(n) && n > 0)) return false;
	const pixels = width * height;
	if (pixels <= 1280 * 720) return false;
	return (
		slow ||
		(duration >= 15 && pixels >= 2560 * 1440) ||
		(duration >= 300 && pixels >= 1920 * 1080)
	);
}

export function useAutomaticPreviewProxy({
	proxy,
	playback,
	screenPath,
	webcamPath,
	idle,
	exporting,
	currentTime,
}: {
	proxy: ReturnType<typeof useEditorPreviewProxy>;
	playback: PlaybackState;
	screenPath: string | null;
	webcamPath: string | null;
	idle: boolean;
	exporting: boolean;
	currentTime: number;
}) {
	const enabled = proxy.available && !proxy.manual;
	const [slowSource, setSlowSource] = useState<string>();
	const [heavyCamera, setHeavyCamera] = useState<string>();
	const screenPending =
		enabled && !!screenPath && !proxy.isReady("screen") && !proxy.isFailed("screen");
	const cameraPending =
		enabled && !!webcamPath && !proxy.isReady("webcam") && !proxy.isFailed("webcam");
	const transport = playback.transport;
	useEffect(() => {
		if (!screenPending || !idle || slowSource === screenPath) return;
		const video = transport.current?.video;
		if (!video) return;
		let start: number | undefined;
		let slow = 0;
		function seeking() {
			start = performance.now();
		}
		function seeked() {
			if (start === undefined) return;
			slow = performance.now() - start >= 75 ? slow + 1 : 0;
			start = undefined;
			if (slow >= 3 && screenPath) setSlowSource(screenPath);
		}
		video.addEventListener("seeking", seeking);
		video.addEventListener("seeked", seeked);
		return () => {
			video.removeEventListener("seeking", seeking);
			video.removeEventListener("seeked", seeked);
		};
	}, [screenPending, idle, transport, screenPath, slowSource]);

	useEffect(() => {
		if (!cameraPending || !webcamPath || exporting) return;
		const controller = new AbortController();
		const { signal } = controller;
		const timer = setTimeout(() => {
			void window.electronAPI
				.getLocalMediaUrl?.(webcamPath)
				.then(async (result) => {
					if (!result.success || signal.aborted) return;
					const info = await readPreviewMediaInfo(result.url, signal);
					if (!signal.aborted && needsPreviewProxy(info)) setHeavyCamera(webcamPath);
				})
				.catch(() => undefined);
		}, 1500);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [cameraPending, webcamPath, exporting]);

	const cancel = useEffectEvent(() => proxy.cancelAutomatic());
	useEffect(() => {
		if (exporting) cancel();
	}, [exporting]);

	const swap =
		enabled &&
		((proxy.isReady("screen") && !proxy.screen) || (proxy.isReady("webcam") && !proxy.webcam));
	const camera = cameraPending && heavyCamera === webcamPath;
	const busy = proxy.progress !== null;
	const run = useEffectEvent(() => {
		const player = transport.current;
		if (!player || player.isPlaying) return;
		if (swap) {
			proxy.activatePrepared(playback.onScreenSwitch);
			return;
		}
		const info = playback.getScreenInfo();
		if (screenPending && info && needsPreviewProxy(info, slowSource === screenPath)) {
			void proxy.prepareAutomatic(playback, "screen");
		} else if (camera) {
			void proxy.prepareAutomatic(playback, "webcam");
		}
	});
	// Let initial playback settle and debounce the playhead so a decoder
	// replacement cannot land mid-drag. A running worker can finish during play.
	// biome-ignore lint/correctness/useExhaustiveDependencies: source and playhead changes must restart the idle delay.
	useEffect(() => {
		if (!idle || exporting || busy || !(swap || screenPending || camera)) return;
		const video = transport.current?.video;
		let timer: ReturnType<typeof setTimeout>;
		function schedule() {
			clearTimeout(timer);
			timer = setTimeout(
				() => {
					// Remounting the decoder would lose a stationary hover frame.
					if (swap && transport.current?.isHoverPreviewing) schedule();
					else if (!video?.seeking) run();
				},
				swap ? 400 : 2000,
			);
		}
		schedule();
		video?.addEventListener("seeked", schedule);
		return () => {
			clearTimeout(timer);
			video?.removeEventListener("seeked", schedule);
		};
	}, [
		transport,
		idle,
		exporting,
		busy,
		swap,
		screenPending,
		camera,
		screenPath,
		webcamPath,
		slowSource,
		currentTime,
	]);
}
