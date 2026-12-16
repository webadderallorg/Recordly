import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { reportPreviewProxyDiagnostic } from "@/lib/preview-proxy/diagnostics";
import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	PREVIEW_PROXY_PROFILES,
	type PreviewProxyProfile,
} from "@/lib/preview-proxy/profile";
import {
	type PreviewMediaInfo,
	type PreviewProxyBridge,
	preparePreviewProxy,
	previewProxyFailureDetails,
} from "@/lib/preview-proxy/proxyMedia";

import type { VideoPlaybackRef } from "../videoPlayback/playbackTypes";

export type ProxySourceId = "screen" | "webcam";
const SOURCE_IDS: ProxySourceId[] = ["screen", "webcam"];
type Entry = { url: string; original?: PreviewMediaInfo };
type Paths = Record<ProxySourceId, string | null>;
type State = {
	paths: Paths;
	selected: Record<ProxySourceId, boolean>;
	profile: PreviewProxyProfile;
	applied: Partial<Record<ProxySourceId, Entry>>;
	entries: Partial<Record<string, Entry>>;
	failures: Partial<Record<string, boolean>>;
};
type Request = { paths: Paths; controller: AbortController };
type Job = { paths: Paths; progress: number };

function stateForPaths(paths: Paths, previous?: State): State {
	if (previous?.paths === paths) return previous;
	const next: State = {
		paths,
		selected: { screen: true, webcam: true },
		profile: DEFAULT_PREVIEW_PROXY_PROFILE,
		applied: {},
		entries: {},
		failures: {},
	};
	if (!previous) return next;
	// Hiding a webcam must not change the screen URL (and remount its player).
	for (const id of SOURCE_IDS) {
		if (!paths[id] || paths[id] !== previous.paths[id]) continue;
		next.profile = previous.profile;
		next.selected[id] = previous.selected[id];
		next.applied[id] = previous.applied[id];
		for (const profile of Object.keys(PREVIEW_PROXY_PROFILES) as PreviewProxyProfile[]) {
			const slot = entryKey(id, profile);
			next.entries[slot] = previous.entries[slot];
			next.failures[slot] = previous.failures[slot];
		}
	}
	return next;
}

function entryKey(id: ProxySourceId, profile: PreviewProxyProfile) {
	return `${id}:${profile}`;
}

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

type PlaybackState = {
	transport: RefObject<Pick<VideoPlaybackRef, "isPlaying"> | null>;
	getScreenInfo: () => PreviewMediaInfo | undefined;
	onScreenSwitch: () => void;
};

export function useEditorPreviewProxy(sourcePath: string | null, webcamPath: string | null) {
	const paths = useMemo(
		() => ({ screen: sourcePath, webcam: webcamPath }),
		[sourcePath, webcamPath],
	);
	const request = useRef<Request | null>(null);
	const [job, setJob] = useState<Job | null>(null);
	const [stored, setStored] = useState(() => stateForPaths(paths));
	const state = stateForPaths(paths, stored);
	const bridge = getProxyBridge();

	useEffect(() => {
		setJob((value) => (value?.paths === paths ? value : null));
		setStored((value) => stateForPaths(paths, value));
		return () => {
			if (request.current?.paths === paths) {
				request.current.controller.abort();
				request.current = null;
			}
		};
	}, [paths]);

	const update = (fn: (value: State) => State) => {
		setStored((value) => (value.paths === paths ? fn(value) : value));
	};
	const lookup = (id: ProxySourceId) => state.entries[entryKey(id, state.profile)];
	const ids = SOURCE_IDS.filter((id) => paths[id]);
	const selected = ids.filter((id) => state.selected[id]);
	const ready = selected.length > 0 && selected.every(lookup);
	const failed = selected.some((id) => state.failures[entryKey(id, state.profile)]);
	const progress = job?.paths === paths ? job.progress : null;
	const { screen, webcam } = state.applied;

	function cancel() {
		const pending = request.current;
		if (pending?.paths !== paths) return;
		request.current = null;
		pending.controller.abort();
		setJob(null);
		reportPreviewProxyDiagnostic({ status: "canceled" });
	}

	function setProfile(profile: PreviewProxyProfile, onScreenSwitch: () => void) {
		if (request.current || state.profile === profile) return;
		if (screen) onScreenSwitch();
		update((value) => ({ ...value, profile, applied: {} }));
	}

	function setSource(id: ProxySourceId, enabled: boolean, onScreenSwitch: () => void) {
		if (request.current || !paths[id] || state.selected[id] === enabled) return;
		const active = Boolean(screen || webcam);
		const entry = enabled && active ? lookup(id) : undefined;
		if (id === "screen" && screen?.url !== entry?.url) onScreenSwitch();
		update((value) => ({
			...value,
			selected: { ...value.selected, [id]: enabled },
			applied: { ...value.applied, [id]: entry },
		}));
	}

	function setAll(enabled: boolean, onScreenSwitch: () => void) {
		if (request.current) return;
		const active = Boolean(screen || webcam);
		const applied =
			enabled && active ? { screen: lookup("screen"), webcam: lookup("webcam") } : {};
		if (screen?.url !== applied.screen?.url) onScreenSwitch();
		update((value) => ({
			...value,
			selected: { screen: enabled, webcam: enabled },
			applied,
		}));
	}

	function toggle(onScreenSwitch: () => void) {
		if (request.current) return;
		const active = Boolean(screen || webcam);
		if (active ? Boolean(screen) : state.selected.screen && lookup("screen")) onScreenSwitch();
		update((value) => ({
			...value,
			applied: active ? {} : Object.fromEntries(selected.map((id) => [id, lookup(id)])),
		}));
	}

	async function prepare(playback: PlaybackState, regenerate?: ProxySourceId) {
		if (!bridge || request.current) return;
		const targets = regenerate
			? ids.filter((id) => id === regenerate)
			: selected.filter((id) => !lookup(id));
		if (!targets.length) return;
		const profile = state.profile;
		const original = playback.getScreenInfo();
		const controller = new AbortController();
		const pending = { paths, controller };
		request.current = pending;
		setJob({ paths, progress: 0 });
		reportPreviewProxyDiagnostic({ status: "preparing" });
		const { signal } = controller;

		let screenUrl = screen?.url;

		const alive = () => request.current === pending && !signal.aborted;
		let lastPercent = 0;
		function showProgress(fraction: number) {
			if (!alive() || !Number.isFinite(fraction)) return;
			const percent = Math.floor(Math.max(0, Math.min(1, fraction)) * 100);
			if (percent <= lastPercent) return;
			lastPercent = percent;
			setJob({ paths, progress: percent / 100 });
		}

		try {
			for (const [index, id] of targets.entries()) {
				if (!alive()) break;
				const path = paths[id];
				if (!path) continue;
				const slot = entryKey(id, profile);
				try {
					const url = await preparePreviewProxy({
						bridge,
						path,
						profile,
						regenerate: id === regenerate || state.failures[slot],
						sourceInfo: id === "screen" ? original : undefined,
						signal,
						onProgress: (fraction) => showProgress((index + fraction) / targets.length),
						onBackend: (backend) => {
							if (alive())
								reportPreviewProxyDiagnostic({ status: "ready", ...backend });
						},
					});
					if (!alive()) break;
					// Make the screen available without waiting for the webcam. Never
					// remount a playing source merely because a background job finished.
					const entry = { url, original: id === "screen" ? original : undefined };
					// The decoder briefly pauses at a cut while the transport keeps playing.
					const activate =
						playback.transport.current?.isPlaying === false && state.selected[id];
					if (activate && id === "screen" && screenUrl !== url) {
						playback.onScreenSwitch();
						screenUrl = url;
					}
					update((value) => ({
						...value,
						applied: activate ? { ...value.applied, [id]: entry } : value.applied,
						entries: { ...value.entries, [slot]: entry },
						failures: { ...value.failures, [slot]: false },
					}));
				} catch (error) {
					if (!alive()) break;
					const details = previewProxyFailureDetails(error);
					console.warn("[preview-proxy]", id, details);
					reportPreviewProxyDiagnostic({ status: "fallback", ...details });
					update((value) => ({
						...value,
						failures: { ...value.failures, [slot]: true },
					}));
				}
				showProgress((index + 1) / targets.length);
			}
		} finally {
			if (request.current === pending) {
				request.current = null;
				setJob(null);
			}
		}
	}

	function fallback(id: ProxySourceId, url: string) {
		const applied = state.applied[id];
		if (!applied || applied.url !== url) return;
		const slot = entryKey(id, state.profile);
		reportPreviewProxyDiagnostic({
			status: "fallback",
			stage: "playback",
			error: "DecodeError",
		});
		update((value) => {
			if (value.applied[id] !== applied) return value;
			const next = { ...value, applied: { ...value.applied, [id]: undefined } };
			// A replacement may be ready while the old decoder is still playing.
			if (value.entries[slot] !== applied) return next;
			return {
				...next,
				entries: { ...value.entries, [slot]: undefined },
				failures: { ...value.failures, [slot]: true },
			};
		});
	}

	return {
		available: Boolean(bridge && ids.length),
		profile: state.profile,
		selected: state.selected,
		isReady: (id: ProxySourceId) => Boolean(lookup(id)),
		isFailed: (id: ProxySourceId) => Boolean(state.failures[entryKey(id, state.profile)]),
		original: lookup("screen")?.original,
		ready,
		active: Boolean(screen || webcam),
		screen,
		webcam,
		progress,
		failed,
		cancel,
		prepare,
		toggle,
		setProfile,
		setSource,
		setAll,
		fallback,
	};
}
