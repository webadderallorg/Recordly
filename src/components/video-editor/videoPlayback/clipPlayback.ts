import { enablePitchPreservingPlayback } from "@/lib/mediaTiming";
import {
	type ClipRegion,
	findClipAtTimelineTime,
	getClipSourceEndMs,
	getClipSourceStartMs,
	getTimelineDurationMs,
	sortClipRegions,
} from "../types";

/** The playhead may stop at the timeline end; that is not a black gap. */
export function findPreviewClipAtTimelineTime(
	timeMs: number,
	clips: ClipRegion[],
): ClipRegion | null {
	const active = findClipAtTimelineTime(timeMs, clips);
	if (active) return active;
	const last = sortClipRegions(clips)[clips.length - 1];
	return last && Math.abs(timeMs - last.endMs) < 1e-7 ? last : null;
}

const playbackKey = (clip: ClipRegion | null) =>
	clip
		? JSON.stringify([
				clip.id,
				clip.startMs,
				clip.endMs,
				getClipSourceStartMs(clip),
				getClipSourceEndMs(clip),
				clip.speed,
			])
		: null;

export type EndpointFrame = { playbackKey: string; sourceSeconds: number };

// The selected picture belongs to the final clip, even when another clip is hovered.
export function endpointFrameAt(
	frame: EndpointFrame | undefined,
	timeMs: number,
	clips: ClipRegion[],
) {
	if (!frame || Math.abs(timeMs - getTimelineDurationMs(clips, 0)) > 1e-7) return;
	const clip = findPreviewClipAtTimelineTime(timeMs, clips);
	if (playbackKey(clip) === frame.playbackKey) return frame.sourceSeconds;
}

/** Timeline time advances at 1x; only the source media uses the clip's speed. */
export function createClipPlayback({
	video,
	getClips,
	onTime,
	onPlaying,
	onError,
	onSourceSeek,
	onEndpointFrameChange,
}: {
	video: HTMLVideoElement;
	getClips: () => ClipRegion[];
	onTime: (timelineSeconds: number, sourceSeconds: number | null) => void;
	onPlaying: (playing: boolean) => void;
	onError: (error: unknown) => void;
	onEndpointFrameChange?: (frame: EndpointFrame | undefined) => void;
	onSourceSeek?: (reason: "cut" | "seek") => void;
}) {
	let timeMs = 0;
	let playing = false;
	let pinnedMs: number | null = null;
	let endpointFrame: EndpointFrame | undefined;
	let waitingForFrame = false;
	let hoverTarget: number | null = null;
	let request: number | null = null;
	let lastTick = 0;
	let activeClip: ClipRegion | null = null;
	let activePlaybackKey: string | null = null;
	const setEndpointFrame = (frame?: EndpointFrame) => {
		if (endpointFrame === frame) return;
		endpointFrame = frame;
		onEndpointFrameChange?.(frame);
	};
	const validateEndpointFrame = () => {
		if (
			endpointFrame &&
			endpointFrameAt(endpointFrame, pinnedMs ?? timeMs, getClips()) === undefined
		)
			setEndpointFrame();
		return endpointFrame?.sourceSeconds;
	};
	let playRequest = 0;
	const duration = () => getTimelineDurationMs(getClips(), 0);
	const readSourceTime = () => {
		if (!activeClip || video.seeking) return;
		timeMs = video.ended
			? activeClip.endMs
			: Math.min(
					activeClip.endMs,
					Math.max(
						activeClip.startMs,
						activeClip.startMs +
							(video.currentTime * 1000 - getClipSourceStartMs(activeClip)) /
								activeClip.speed,
					),
				);
	};

	const pause = () => {
		playRequest++;
		playing = false;
		if (request !== null) cancelAnimationFrame(request);
		request = null;
		video.pause();
		onPlaying(false);
	};
	const playSource = () => {
		const request = ++playRequest;
		void video.play().catch((error) => {
			// A deliberate seek/pause can interrupt a pending play request.
			if (!playing || request !== playRequest) return;
			pause();
			onError(error);
		});
	};
	const sync = (seek = false, startSource = false) => {
		const clips = getClips();
		// Empty timeline space is skipped during playback. Clip positions and
		// paused seeks stay intact so editing a gap never moves source footage.
		if (playing && !findPreviewClipAtTimelineTime(timeMs, clips)) {
			const next = sortClipRegions(clips).find((clip) => clip.startMs > timeMs);
			if (next) timeMs = next.startMs;
		}
		const clip = findPreviewClipAtTimelineTime(timeMs, clips);
		const nextPlaybackKey = playbackKey(clip);
		const mappingChanged = nextPlaybackKey !== activePlaybackKey;
		// Retiming can round the displayed duration up or down by a fraction
		// of a millisecond. Respect the original exclusive source boundary.
		const atEnd = clip && timeMs >= clip.endMs - 1e-7;
		const selectedFrame = atEnd && pinnedMs === null ? validateEndpointFrame() : undefined;
		const seekInsideEnd = atEnd && selectedFrame === undefined;
		let sourceMs: number | null = null;
		if (clip) {
			sourceMs = getClipSourceStartMs(clip) + (timeMs - clip.startMs) * clip.speed;
			if (seekInsideEnd) sourceMs = getClipSourceEndMs(clip);
			if (selectedFrame !== undefined) sourceMs = selectedFrame * 1000;
		}
		if (clip && sourceMs !== null) {
			enablePitchPreservingPlayback(video);
			try {
				video.playbackRate = clip.speed;
			} catch (error) {
				pause();
				onError(error);
				return;
			}
			if (seek || mappingChanged) {
				// Clip out-points are exclusive. At the final timeline endpoint,
				// request a frame inside the clip, not EOF or the following footage.
				const targetMs = seekInsideEnd
					? Math.max(getClipSourceStartMs(clip), sourceMs - 0.001)
					: sourceMs;
				const target = Math.max(
					0,
					Math.min(
						Number.isFinite(video.duration)
							? Math.max(0, video.duration - 0.000001)
							: Infinity,
						// Chromium truncates seeks to microseconds. Round fractional
						// frame times first so a seek to 44/30 doesn't land one
						// microsecond before the frame's presentation timestamp.
						seekInsideEnd ? targetMs / 1000 : Math.round(targetMs * 1000) / 1_000_000,
					),
				);
				// Assigning currentTime even to its current value starts another
				// asynchronous seek in Chromium (especially disruptive at zero).
				if (Math.abs(video.currentTime - target) > 1e-8) {
					onSourceSeek?.(playing && !seek ? "cut" : "seek");
					if (playing) {
						playRequest++;
						video.pause();
					}
					video.currentTime = target;
				}
			}
			if (playing && (startSource || seek || mappingChanged) && !video.seeking) playSource();
		} else {
			playRequest++;
			video.pause();
		}
		activeClip = clip ? { ...clip } : null;
		activePlaybackKey = nextPlaybackKey;
		onTime(timeMs / 1000, sourceMs === null ? null : sourceMs / 1000);
	};
	const tick = (now: number) => {
		request = null;
		if (!playing) return;
		// Follow the media inside footage (buffering must not skip content).
		// With no clips loaded, elapsed real time is the fallback clock.
		if (!activeClip) timeMs += now - lastTick;
		else readSourceTime();
		timeMs = Math.min(duration(), timeMs);
		lastTick = now;
		sync();
		if (!playing) return;
		if (timeMs >= duration()) {
			pause();
		} else {
			if (activeClip && !video.seeking && video.paused) playSource();
			request = requestAnimationFrame(tick);
		}
	};
	// Start the first seek immediately. While decoding, retain only the newest
	// pointer position. The renderer's seeked handler draws before we advance.
	function flushHover() {
		waitingForFrame = false;
		if (hoverTarget === null || playing) return;
		if (!video.seeking) {
			pinnedMs ??= timeMs;
			const next = Math.max(0, Math.min(duration(), hoverTarget * 1000));
			hoverTarget = null;
			if (next === timeMs) return;
			timeMs = next;
			sync(true);
		}
		if (video.seeking) {
			waitingForFrame = true;
			video.addEventListener("seeked", flushHover, { once: true });
		}
	}
	function endHover(restore: boolean) {
		if (waitingForFrame) video.removeEventListener("seeked", flushHover);
		waitingForFrame = false;
		hoverTarget = null;
		const pinned = pinnedMs;
		pinnedMs = null;
		if (restore && pinned !== null) {
			timeMs = Math.min(duration(), pinned);
			sync(true);
		}
	}
	return {
		get endpointFrameSeconds() {
			return validateEndpointFrame();
		},
		get isPreviewing() {
			return pinnedMs !== null;
		},
		preview(seconds: number | null) {
			if (seconds === null) return endHover(true);
			if (playing || !Number.isFinite(seconds) || !getClips().length) return;
			hoverTarget = seconds;
			if (!waitingForFrame) flushHover();
		},
		get isPlaying() {
			return playing;
		},
		play: async () => {
			if (playing || getClips().length === 0) return;
			endHover(true);
			setEndpointFrame();
			// Include media progress since the last RAF, including reaching a cut/EOF.
			// Preserve an explicit seek to the timeline endpoint so Play restarts it.
			if (timeMs < duration()) readSourceTime();
			const restart = timeMs >= duration();
			if (restart) timeMs = 0;
			playing = true;
			onPlaying(true);
			lastTick = performance.now();
			// Resume the paused decoder in place. The last RAF timestamp can lag
			// behind it; seeking there rewinds footage and resets camera/cursor springs.
			sync(restart, true);
			if (playing) request = requestAnimationFrame(tick);
		},
		pause,
		seek: (seconds: number, selectedFrameSeconds?: number) => {
			endHover(false);
			timeMs = Math.max(0, Math.min(duration(), seconds * 1000));
			const key =
				selectedFrameSeconds === undefined
					? null
					: playbackKey(findPreviewClipAtTimelineTime(timeMs, getClips()));
			setEndpointFrame(
				key && selectedFrameSeconds !== undefined
					? { playbackKey: key, sourceSeconds: selectedFrameSeconds }
					: undefined,
			);
			lastTick = performance.now();
			sync(true);
		},
		refresh: () => {
			// Muting/showing source audio changes clip metadata, not its media mapping.
			// Retain the decoder frame and motion pose; while playing include media
			// progress since the previous RAF instead of seeking backward to it.
			if (playing) readSourceTime();
			timeMs = Math.min(timeMs, duration());
			validateEndpointFrame();
			const nextClip = findPreviewClipAtTimelineTime(timeMs, getClips());
			if (playbackKey(nextClip) === activePlaybackKey) {
				activeClip = nextClip ? { ...nextClip } : null;
				if (playing) sync();
				return;
			}
			sync(true);
		},
		dispose() {
			endHover(false);
			setEndpointFrame();
			pause();
		},
	};
}
