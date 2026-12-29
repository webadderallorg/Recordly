import { useEffect, useEffectEvent, useState } from "react";
import { type PreviewProxyProfile, smallerPreview } from "@/lib/preview-proxy/profile";
import type { PlaybackState, useEditorPreviewProxy } from "./useEditorPreviewProxy";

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
	const screenPending =
		enabled &&
		proxy.selected.screen &&
		!!screenPath &&
		!proxy.isReady("screen") &&
		!proxy.isFailed("screen");
	const cameraPending =
		enabled &&
		proxy.selected.webcam &&
		!!webcamPath &&
		!proxy.isReady("webcam") &&
		!proxy.isFailed("webcam");
	const transport = playback.transport;
	const [slow, setSlow] = useState<{ lease: string; profile: PreviewProxyProfile }>();
	const lease = proxy.screen?.id;
	const profile = proxy.profile;
	const lower =
		enabled &&
		slow &&
		slow.lease === lease &&
		!proxy.isFailed("screen", slow.profile) &&
		slow.profile !== profile
			? slow.profile
			: undefined;
	useEffect(() => {
		const video = transport.current?.video;
		if (!enabled || !lease || !idle || exporting || !video || lower || proxy.pendingSwap)
			return;
		let start: number | undefined;
		let consecutive = 0;
		function seeking() {
			// Count a burst of superseding drag seeks only once.
			start = performance.now();
		}
		function seeked() {
			if (start === undefined) return;
			consecutive = performance.now() - start >= 75 ? consecutive + 1 : 0;
			start = undefined;
			if (
				consecutive < 3 ||
				!video ||
				!lease ||
				video.videoWidth < 2 ||
				video.videoHeight < 2
			)
				return;
			const next = smallerPreview(profile, video.videoWidth, video.videoHeight);
			if (next) setSlow({ lease, profile: next });
		}
		video.addEventListener("seeking", seeking);
		video.addEventListener("seeked", seeked);
		return () => {
			video.removeEventListener("seeking", seeking);
			video.removeEventListener("seeked", seeked);
		};
	}, [enabled, lease, idle, exporting, transport, profile, lower, proxy.pendingSwap]);
	const cancel = useEffectEvent(() => proxy.cancelAutomatic());
	useEffect(() => {
		if (exporting) cancel();
	}, [exporting]);

	const swap = enabled && proxy.pendingSwap;

	const busy = proxy.progress !== null;
	const run = useEffectEvent(() => {
		const player = transport.current;
		if (!player || player.isPlaying || player.isPlayPending) return;
		if (swap) {
			proxy.activatePrepared(playback.onScreenSwitch);
			return;
		}
		// Every local source can benefit from shorter keyframe spacing.
		// Preparation validates the original and never scales small clips up.
		if (lower) void proxy.prepareAutomatic(playback, "screen", lower);
		else if (screenPending) void proxy.prepareAutomatic(playback, "screen");
		else if (cameraPending) void proxy.prepareAutomatic(playback, "webcam");
	});
	// Let initial playback settle and debounce the playhead so a decoder
	// replacement cannot land mid-drag. A running worker can finish during play.
	// biome-ignore lint/correctness/useExhaustiveDependencies: source and playhead changes must restart the idle delay.
	useEffect(() => {
		if (!idle || exporting || busy || !(swap || screenPending || cameraPending || lower))
			return;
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
		lower,
		swap,
		screenPending,
		cameraPending,
		screenPath,
		webcamPath,
		currentTime,
	]);
}
