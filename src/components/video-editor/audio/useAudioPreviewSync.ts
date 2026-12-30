import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	buildResolvedAudioPlan,
	getSourceTrackIdFromPath,
} from "@/lib/exporter/audioRoutingEngine";
import { resolveMediaElementSource } from "@/lib/exporter/localMediaSource";
import {
	clampMediaTimeToDuration,
	enablePitchPreservingPlayback,
	estimateCompanionAudioStartDelaySeconds,
	getMediaSyncPlaybackRate,
	resolvePreviewMediaDuration,
} from "@/lib/mediaTiming";
import type { AudioRegion, ClipRegion } from "../types";
import { supportsPreviewPlaybackRate } from "../videoPlayback/playbackRate";
import {
	buildAudioRegionPlaybackSegments,
	getAudioRegionPlaybackPosition,
} from "./audioRegionTiming";
import {
	getAudioResourceVersionKey,
	getVersionedAudioResourceUrl,
	isAudioResourceLoadCurrent,
} from "./audioResourceVersion";
import { syncPreviewAudioTime } from "./previewAudioSeek";

const SOURCE_AUDIO_PREVIEW_PAUSED_SEEK_DRIFT_SECONDS = 0.01;

interface UseAudioPreviewSyncParams {
	audioRegions: AudioRegion[];
	clipRegions: ClipRegion[];
	previewVolume: number;
	isPlaying: boolean;
	currentTime: number;
	timelineTime: number;
	previewSeekVersion: number;
	duration: number;
	sourcePlaybackRate: number;
	previewSourceAudioFallbackPaths: string[];
	sourceAudioFallbackStartDelayMsByPath: Record<string, number>;
	sourceAudioResourceVersion: number;
	isCurrentClipMuted: boolean;
	getSourceTrackPreviewGain: (audioPath: string) => number;
	onSourceFallbackLoadError: (error: unknown) => void;
}

// Drift correction can push a supported clip rate past the runtime's limits.
function trySetPreviewRate(audio: HTMLAudioElement, rate: number): boolean {
	if (Math.abs(audio.playbackRate - rate) <= 0.001) return true;
	try {
		audio.playbackRate = rate;
		return true;
	} catch (error) {
		if (error instanceof DOMException && error.name === "NotSupportedError") return false;
		throw error;
	}
}

export function useAudioPreviewSync({
	audioRegions,
	clipRegions,
	previewVolume,
	isPlaying,
	currentTime,
	timelineTime,
	previewSeekVersion,
	duration,
	sourcePlaybackRate,
	previewSourceAudioFallbackPaths,
	sourceAudioFallbackStartDelayMsByPath,
	sourceAudioResourceVersion,
	isCurrentClipMuted,
	getSourceTrackPreviewGain,
	onSourceFallbackLoadError,
}: UseAudioPreviewSyncParams) {
	const resolvedPlan = useMemo(
		() =>
			buildResolvedAudioPlan({
				videoResource: null,
				sourceAudioFallbackPaths: previewSourceAudioFallbackPaths,
				audioRegions,
			}),
		[audioRegions, previewSourceAudioFallbackPaths],
	);
	const resolvedUserTracks = useMemo(
		() => resolvedPlan.tracks.filter((track) => track.kind === "user"),
		[resolvedPlan],
	);
	const resolvedSourceTracks = useMemo(
		() => resolvedPlan.tracks.filter((track) => track.kind !== "user"),
		[resolvedPlan],
	);
	const userTrackSegmentsById = useMemo(
		() =>
			new Map(
				resolvedUserTracks.map((track) => [
					track.id,
					buildAudioRegionPlaybackSegments(track.timelineBinding, clipRegions),
				]),
			),
		[clipRegions, resolvedUserTracks],
	);

	const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
	const audioElementRevokersRef = useRef<Map<string, () => void>>(new Map());
	const audioElementResourcesRef = useRef<Map<string, { path: string }>>(new Map());
	const sourceAudioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
	const sourceAudioMediaNodesRef = useRef<Map<string, MediaElementAudioSourceNode>>(new Map());
	const sourceAudioGainNodesRef = useRef<Map<string, GainNode>>(new Map());
	const sourceAudioElementRevokersRef = useRef<Map<string, () => void>>(new Map());
	const sourceAudioElementResourcesRef = useRef<Map<string, string>>(new Map());
	const sourceAudioContextRef = useRef<AudioContext | null>(null);
	const sourceAudioMasterGainRef = useRef<GainNode | null>(null);
	const sourceAudioResumePromiseRef = useRef<Promise<void> | null>(null);
	const lastSourceAudioSyncTimeRef = useRef<{
		sourceTime: number;
		timelineTime: number;
		previewSeekVersion: number;
		playbackRate: number;
		sourcePlaybackEnabled: boolean;
	} | null>(null);
	const [sourceLoadVersion, setSourceLoadVersion] = useState(0);

	const ensureSourceAudioContext = useCallback(() => {
		if (!sourceAudioContextRef.current) {
			const context = new AudioContext({ latencyHint: "interactive" });
			const masterGain = context.createGain();
			masterGain.gain.value = 1;
			masterGain.connect(context.destination);
			sourceAudioContextRef.current = context;
			sourceAudioMasterGainRef.current = masterGain;
		}
		return sourceAudioContextRef.current;
	}, []);

	const ensureSourceAudioRunning = useCallback(() => {
		const context = ensureSourceAudioContext();
		if (context.state === "running") {
			return Promise.resolve();
		}
		if (!sourceAudioResumePromiseRef.current) {
			sourceAudioResumePromiseRef.current = context
				.resume()
				.catch(() => undefined)
				.finally(() => {
					sourceAudioResumePromiseRef.current = null;
				});
		}
		return sourceAudioResumePromiseRef.current;
	}, [ensureSourceAudioContext]);

	const playSourceAudioPreview = useCallback(() => {
		void ensureSourceAudioRunning();
	}, [ensureSourceAudioRunning]);

	useEffect(() => {
		const existing = audioElementsRef.current;
		const currentIds = new Set(resolvedUserTracks.map((track) => track.id));

		for (const [id, audio] of existing) {
			if (!currentIds.has(id)) {
				audio.pause();
				audio.src = "";
				audioElementRevokersRef.current.get(id)?.();
				audioElementRevokersRef.current.delete(id);
				audioElementResourcesRef.current.delete(id);
				existing.delete(id);
			}
		}

		for (const track of resolvedUserTracks) {
			let audio = existing.get(track.id);
			if (!audio) {
				audio = new Audio();
				audio.preload = "auto";
				existing.set(track.id, audio);
			}

			if (audioElementResourcesRef.current.get(track.id)?.path !== track.sourceRef.path) {
				const request = { path: track.sourceRef.path };
				audio.pause();
				audio.src = "";
				audioElementRevokersRef.current.get(track.id)?.();
				audioElementRevokersRef.current.delete(track.id);
				audioElementResourcesRef.current.set(track.id, request);

				void (async () => {
					const resolved = await resolveMediaElementSource(request.path);
					const latestAudio = existing.get(track.id);

					if (
						latestAudio !== audio ||
						audioElementResourcesRef.current.get(track.id) !== request
					) {
						resolved.revoke();
						return;
					}

					audioElementRevokersRef.current.set(track.id, resolved.revoke);
					latestAudio.src = resolved.src;
				})();
			}

			audio.volume = Math.max(0, Math.min(1, track.gain * previewVolume));
		}
	}, [previewVolume, resolvedUserTracks]);

	useEffect(() => {
		const existing = sourceAudioElementsRef.current;
		const currentIds = new Set(resolvedSourceTracks.map((track) => track.sourceRef.path));

		for (const [id, audio] of existing) {
			if (!currentIds.has(id)) {
				audio.pause();
				audio.src = "";
				sourceAudioMediaNodesRef.current.get(id)?.disconnect();
				sourceAudioMediaNodesRef.current.delete(id);
				sourceAudioGainNodesRef.current.get(id)?.disconnect();
				sourceAudioGainNodesRef.current.delete(id);
				sourceAudioElementRevokersRef.current.get(id)?.();
				sourceAudioElementRevokersRef.current.delete(id);
				sourceAudioElementResourcesRef.current.delete(id);
				existing.delete(id);
			}
		}

		for (const track of resolvedSourceTracks) {
			const audioPath = track.sourceRef.path;
			const resourceKey = getAudioResourceVersionKey(audioPath, sourceAudioResourceVersion);
			let audio = existing.get(audioPath);
			if (!audio) {
				audio = new Audio();
				audio.preload = "auto";
				audio.crossOrigin = "anonymous";
				existing.set(audioPath, audio);
			}
			audio.volume = 1;
			audio.dataset.sourceAudioPath = audioPath;

			// Web Audio API createMediaElementSource breaks preservesPitch on Chromium.
			// We route directly through the HTMLAudioElement to ensure pitch preservation works
			// during speed changes. Note: this limits maximum preview volume to 1.0 (100%).

			if (sourceAudioElementResourcesRef.current.get(audioPath) !== resourceKey) {
				audio.pause();
				audio.src = "";
				sourceAudioElementRevokersRef.current.get(audioPath)?.();
				sourceAudioElementRevokersRef.current.delete(audioPath);
				sourceAudioElementResourcesRef.current.set(audioPath, resourceKey);

				// Resource identity, not effect lifetime, decides staleness. Playback and fallback
				// rerenders must not cancel the only load for the current finalized sidecar version.
				void (async () => {
					try {
						const resolved = await resolveMediaElementSource(audioPath);
						const latestAudio = existing.get(audioPath);

						if (
							latestAudio !== audio ||
							!isAudioResourceLoadCurrent(
								sourceAudioElementResourcesRef.current,
								audioPath,
								resourceKey,
							)
						) {
							resolved.revoke();
							return;
						}

						sourceAudioElementRevokersRef.current.set(audioPath, resolved.revoke);
						latestAudio.src = getVersionedAudioResourceUrl(
							resolved.src,
							sourceAudioResourceVersion,
						);
						latestAudio.load();
						lastSourceAudioSyncTimeRef.current = null;
						setSourceLoadVersion((version) => version + 1);
					} catch (error) {
						const latestAudio = existing.get(audioPath);
						if (
							latestAudio !== audio ||
							!isAudioResourceLoadCurrent(
								sourceAudioElementResourcesRef.current,
								audioPath,
								resourceKey,
							)
						) {
							return;
						}

						sourceAudioElementRevokersRef.current.get(audioPath)?.();
						sourceAudioElementRevokersRef.current.delete(audioPath);
						sourceAudioElementResourcesRef.current.delete(audioPath);
						if (latestAudio === audio) {
							latestAudio.pause();
							latestAudio.src = "";
						}
						onSourceFallbackLoadError(error);
					}
				})();
			}

			audio.volume = Math.max(
				0,
				Math.min(
					1,
					getSourceTrackPreviewGain(audioPath) * (isCurrentClipMuted ? 0 : previewVolume),
				),
			);
		}

		if (sourceAudioMasterGainRef.current) {
			sourceAudioMasterGainRef.current.gain.value = isCurrentClipMuted
				? 0
				: Math.max(0, Math.min(1, previewVolume));
		}

		if (resolvedSourceTracks.length === 0) {
			lastSourceAudioSyncTimeRef.current = null;
		}
	}, [
		getSourceTrackPreviewGain,
		isCurrentClipMuted,
		onSourceFallbackLoadError,
		resolvedSourceTracks,
		sourceAudioResourceVersion,
		previewVolume,
	]);

	useEffect(() => {
		return () => {
			for (const audio of audioElementsRef.current.values()) {
				audio.pause();
				audio.src = "";
			}
			for (const revoke of audioElementRevokersRef.current.values()) {
				revoke();
			}
			audioElementsRef.current.clear();
			audioElementRevokersRef.current.clear();
			audioElementResourcesRef.current.clear();
			for (const audio of sourceAudioElementsRef.current.values()) {
				audio.pause();
				audio.src = "";
			}
			for (const node of sourceAudioMediaNodesRef.current.values()) {
				node.disconnect();
			}
			for (const node of sourceAudioGainNodesRef.current.values()) {
				node.disconnect();
			}
			for (const revoke of sourceAudioElementRevokersRef.current.values()) {
				revoke();
			}
			sourceAudioElementsRef.current.clear();
			sourceAudioMediaNodesRef.current.clear();
			sourceAudioGainNodesRef.current.clear();
			sourceAudioElementRevokersRef.current.clear();
			sourceAudioElementResourcesRef.current.clear();
			if (sourceAudioMasterGainRef.current) {
				sourceAudioMasterGainRef.current.disconnect();
				sourceAudioMasterGainRef.current = null;
			}
			const context = sourceAudioContextRef.current;
			sourceAudioContextRef.current = null;
			sourceAudioResumePromiseRef.current = null;
			if (context) {
				void context.close();
			}
			lastSourceAudioSyncTimeRef.current = null;
		};
	}, []);

	useEffect(() => {
		const currentTimeMs = timelineTime * 1000;

		for (const track of resolvedUserTracks) {
			const audio = audioElementsRef.current.get(track.id);
			if (!audio) continue;

			// Imported audio runs on the timeline clock (1x) unless it opts into clip speed.
			const position = getAudioRegionPlaybackPosition(
				userTrackSegmentsById.get(track.id) ?? [],
				currentTimeMs,
			);

			if (isPlaying && position && supportsPreviewPlaybackRate(position.speed)) {
				enablePitchPreservingPlayback(audio);
				const audioOffset =
					(position.audioOffsetMs + (track.sourceRef.sourceStartMs ?? 0)) / 1000;
				// A fast clip can exhaust the file before the region ends. Calling play()
				// on an ended element restarts it, even after a seek just past EOF.
				if (Number.isFinite(audio.duration) && audioOffset >= audio.duration) {
					if (!audio.paused) audio.pause();
					continue;
				}
				syncPreviewAudioTime(audio, audioOffset, audio.ended ? 0 : 0.2);
				const syncedPlaybackRate = getMediaSyncPlaybackRate({
					basePlaybackRate: position.speed,
					currentTime: audio.currentTime,
					targetTime: audioOffset,
				});
				if (
					!trySetPreviewRate(audio, syncedPlaybackRate) &&
					!trySetPreviewRate(audio, position.speed)
				) {
					if (!audio.paused) audio.pause();
					continue;
				}
				if (audio.paused) {
					audio.play().catch(() => undefined);
				}
			} else if (!audio.paused) {
				audio.pause();
			}
		}
	}, [isPlaying, resolvedUserTracks, timelineTime, userTrackSegmentsById]);

	useEffect(() => {
		if (resolvedSourceTracks.length === 0) {
			lastSourceAudioSyncTimeRef.current = null;
			return;
		}
		let cancelled = false;
		const seekedListeners: Array<{ audio: HTMLAudioElement; resume: () => void }> = [];
		// A newly resolved source must pass the same playback checks as timeline updates.
		void sourceLoadVersion;

		const previousSync = lastSourceAudioSyncTimeRef.current;
		const timelineDelta = previousSync ? timelineTime - previousSync.timelineTime : 0;
		const supportedRate = supportsPreviewPlaybackRate(sourcePlaybackRate);
		const sourcePlaybackEnabled = isPlaying && !isCurrentClipMuted && supportedRate;
		// The editor reports explicit seeks. Source discontinuities also occur
		// during playback at cuts or when the active clip mapping changes.
		// Muted clips pause the audio clock even when source time stays continuous.
		const timelineJumped =
			previousSync === null ||
			!previousSync.sourcePlaybackEnabled ||
			previewSeekVersion !== previousSync.previewSeekVersion ||
			Math.abs(
				currentTime - previousSync.sourceTime - timelineDelta * previousSync.playbackRate,
			) > 0.05 ||
			timelineDelta < -0.02;
		if (sourceAudioMasterGainRef.current) {
			sourceAudioMasterGainRef.current.gain.value = isCurrentClipMuted
				? 0
				: Math.max(0, Math.min(1, previewVolume));
		}

		for (const audio of sourceAudioElementsRef.current.values()) {
			if (!audio.src) continue;
			if (!supportedRate || isCurrentClipMuted) {
				if (!audio.paused) audio.pause();
				continue;
			}
			const sourceAudioPath = audio.dataset.sourceAudioPath ?? "";
			audio.volume = Math.max(
				0,
				Math.min(1, getSourceTrackPreviewGain(sourceAudioPath) * previewVolume),
			);

			enablePitchPreservingPlayback(audio);
			const audioDuration = resolvePreviewMediaDuration(audio.duration, duration);
			// Use the same recorded offset as export, including late microphones.
			// The shared estimator already bounds guesses for legacy recordings.
			const startDelaySeconds = estimateCompanionAudioStartDelaySeconds(
				duration,
				audioDuration,
				sourceAudioFallbackStartDelayMsByPath[sourceAudioPath],
				getSourceTrackIdFromPath(sourceAudioPath),
			);
			const beforeAudioStart = currentTime + 0.001 < startDelaySeconds;
			const targetTime = clampMediaTimeToDuration(
				currentTime - startDelaySeconds,
				audioDuration,
			);

			syncPreviewAudioTime(
				audio,
				targetTime,
				!isPlaying || timelineJumped ? SOURCE_AUDIO_PREVIEW_PAUSED_SEEK_DRIFT_SECONDS : 0.9,
				true,
			);

			// KISS for companion source tracks: fixed playback rate avoids audible flutter/stutter
			// from continuous micro-corrections on system audio.
			const syncedPlaybackRate = sourcePlaybackRate;
			if (Math.abs(audio.playbackRate - syncedPlaybackRate) > 0.001) {
				audio.playbackRate = syncedPlaybackRate;
			}

			const atEnd = audioDuration !== null && targetTime >= audioDuration;
			if (sourcePlaybackEnabled && !beforeAudioStart && !atEnd) {
				const resume = () => {
					void ensureSourceAudioRunning().then(() => {
						if (!cancelled && audio.paused && !audio.seeking)
							audio.play().catch(() => undefined);
					});
				};
				audio.addEventListener("seeked", resume);
				seekedListeners.push({ audio, resume });
				resume();
			} else if (!audio.paused) {
				audio.pause();
			}
		}

		lastSourceAudioSyncTimeRef.current = {
			sourceTime: currentTime,
			timelineTime,
			previewSeekVersion,
			playbackRate: sourcePlaybackRate,
			sourcePlaybackEnabled,
		};
		return () => {
			cancelled = true;
			for (const { audio, resume } of seekedListeners) {
				audio.removeEventListener("seeked", resume);
			}
		};
	}, [
		sourceLoadVersion,
		currentTime,
		timelineTime,
		previewSeekVersion,
		duration,
		sourcePlaybackRate,
		getSourceTrackPreviewGain,
		isCurrentClipMuted,
		isPlaying,
		previewVolume,
		resolvedSourceTracks,
		sourceAudioFallbackStartDelayMsByPath,
		ensureSourceAudioRunning,
	]);

	return { playSourceAudioPreview };
}
