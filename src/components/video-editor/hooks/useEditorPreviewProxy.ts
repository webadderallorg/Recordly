import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
type Entry = { id: string; url: string; original?: PreviewMediaInfo };
type Paths = Record<ProxySourceId, string | null>;
type State = {
	manual: boolean;
	paths: Paths;
	selected: Record<ProxySourceId, boolean>;
	profile: PreviewProxyProfile;
	applied: Partial<Record<ProxySourceId, Entry>>;
	entries: Partial<Record<string, Entry>>;
	failures: Partial<Record<string, boolean>>;
};
type Request = { paths: Paths; controller: AbortController; invalidated: Set<string> };
type Job = { paths: Paths; progress: number };

function stateForPaths(paths: Paths, previous?: State): State {
	if (previous?.paths === paths) return previous;
	const next: State = {
		manual: previous?.paths.screen === paths.screen && previous.manual,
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
		if (id === "screen") next.profile = previous.profile;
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
		releasePreviewProxy: api.releasePreviewProxy,
		finishPreviewProxy: api.finishPreviewProxy,
		transcodeNativePreviewProxy: api.transcodeNativePreviewProxy,
		getPreviewProxyProgress: api.getPreviewProxyProgress,
	};
}

export type PlaybackState = {
	transport: RefObject<Pick<
		VideoPlaybackRef,
		"isPlaying" | "video" | "isPlayPending" | "isHoverPreviewing"
	> | null>;
	getScreenInfo: () => PreviewMediaInfo | undefined;
	onScreenSwitch: () => void;
};

function releaseEntry(entry: Entry) {
	void window.electronAPI?.releasePreviewProxy?.(entry.id).catch(() => {
		console.warn("[preview-proxy] Could not release cached preview");
	});
}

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
	const retained = useRef(new Set<Entry>());
	// Invalidation can arrive before React commits the removal. Guard the
	// synchronous player reset as well as the queued state update.
	const revoked = useRef(new WeakSet<Entry>());
	useEffect(
		() =>
			window.electronAPI?.onPreviewProxyInvalidated?.((lease) => {
				request.current?.invalidated.add(lease);
				for (const entry of retained.current) {
					if (entry.id === lease) revoked.current.add(entry);
				}
				setStored((value) => {
					const applied = { ...value.applied };
					const entries = { ...value.entries };
					let removed = false;
					for (const id of SOURCE_IDS) {
						if (applied[id]?.id === lease) {
							delete applied[id];
							removed = true;
						}
					}
					for (const [slot, entry] of Object.entries(entries)) {
						if (entry?.id === lease) {
							delete entries[slot];
							removed = true;
						}
					}
					return removed ? { ...value, applied, entries } : value;
				});
			}),
		[],
	);
	// A rebuilt entry may be ready while the old decoder is still playing.
	// Release after React commits the swap, keeping both references until then.
	useLayoutEffect(() => {
		const keep = new Set<Entry>();
		for (const entry of [...Object.values(stored.entries), ...Object.values(stored.applied)]) {
			if (entry) keep.add(entry);
		}
		for (const entry of retained.current) {
			if (!keep.has(entry)) releaseEntry(entry);
		}
		retained.current = keep;
	}, [stored]);
	useEffect(
		() => () => {
			for (const entry of retained.current) releaseEntry(entry);
			retained.current.clear();
		},
		[],
	);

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

	function cancel(automatic = false) {
		const pending = request.current;
		if (pending?.paths !== paths) return;
		request.current = null;
		pending.controller.abort();
		if (!automatic) update((value) => ({ ...value, manual: true }));
		setJob(null);
		reportPreviewProxyDiagnostic({ status: "canceled" });
	}

	function setProfile(profile: PreviewProxyProfile, onScreenSwitch: () => void) {
		if (request.current || state.profile === profile) return;
		if (screen) onScreenSwitch();
		update((value) => ({ ...value, manual: true, profile, applied: {} }));
	}

	function setSource(id: ProxySourceId, enabled: boolean, onScreenSwitch: () => void) {
		if (request.current || !paths[id] || state.selected[id] === enabled) return;
		const active = Boolean(screen || webcam);
		const entry = enabled && active ? lookup(id) : undefined;
		if (id === "screen" && screen?.url !== entry?.url) onScreenSwitch();
		update((value) => ({
			...value,
			manual: true,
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
			manual: true,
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
			manual: true,
			applied: active ? {} : Object.fromEntries(selected.map((id) => [id, lookup(id)])),
		}));
	}

	async function prepare(
		playback: PlaybackState,
		{
			regenerate,
			automatic,
			lower,
		}: { regenerate?: ProxySourceId; automatic?: ProxySourceId; lower?: PreviewProxyProfile },
	) {
		if (!bridge || request.current) return;
		const targets = regenerate
			? ids.filter((id) => id === regenerate)
			: selected.filter((id) => (!automatic || id === automatic) && (lower || !lookup(id)));
		if (!targets.length) return;
		if (!automatic) update((value) => ({ ...value, manual: true }));
		const profile = lower ?? state.profile;
		const original = playback.getScreenInfo();
		const controller = new AbortController();
		const pending = { paths, controller, invalidated: new Set<string>() };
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
					const prepared = await preparePreviewProxy({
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
					if (!alive() || pending.invalidated.has(prepared.id)) {
						releaseEntry(prepared);
						break;
					}
					const { url } = prepared;
					// Make the screen available without waiting for the webcam. Never
					// remount a playing source merely because a background job finished.
					const entry = { ...prepared, original: id === "screen" ? original : undefined };
					// Unmount can win the race with the next React commit.
					retained.current.add(entry);
					// The decoder briefly pauses at a cut while the transport keeps playing.
					const activate =
						!automatic &&
						playback.transport.current?.isPlaying === false &&
						state.selected[id];
					if (activate && id === "screen" && screenUrl !== url) {
						playback.onScreenSwitch();
						screenUrl = url;
					}
					update((value) => ({
						...value,
						profile,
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

	// Automatic swaps are scheduled separately so a completed encode cannot
	// interrupt playback, scrubbing, cropping or an active scan.
	function activatePrepared(onScreenSwitch: () => void) {
		if (state.manual || request.current) return;
		const nextScreen = state.selected.screen && lookup("screen");
		if (nextScreen && !revoked.current.has(nextScreen) && screen?.url !== nextScreen.url)
			onScreenSwitch();
		update((value) => {
			if (value.manual) return value;
			const applied = { ...value.applied };
			for (const id of SOURCE_IDS) {
				applied[id] = value.selected[id]
					? (value.entries[entryKey(id, value.profile)] ?? value.applied[id])
					: undefined;
			}
			return { ...value, applied };
		});
	}

	function fallback(id: ProxySourceId, url: string) {
		const applied = state.applied[id];
		if (!applied || applied.url !== url) return;
		reportPreviewProxyDiagnostic({
			status: "fallback",
			stage: "playback",
			error: "DecodeError",
		});
		update((value) => {
			if (value.applied[id] !== applied) return value;
			const next = { ...value, applied: { ...value.applied, [id]: undefined } };
			// A replacement may be ready while the old decoder is still playing.
			const slot = Object.keys(value.entries).find((key) => value.entries[key] === applied);
			if (!slot) return next;
			return {
				...next,
				entries: { ...value.entries, [slot]: undefined },
				failures: { ...value.failures, [slot]: true },
			};
		});
	}

	return {
		available: Boolean(bridge && ids.length),
		manual: state.manual,
		activatePrepared,
		pendingSwap: selected.some((id) => lookup(id) && lookup(id) !== state.applied[id]),
		prepareAutomatic: (
			playback: PlaybackState,
			id: ProxySourceId,
			lower?: PreviewProxyProfile,
		) => prepare(playback, { automatic: id, lower }),
		cancelAutomatic: () => {
			if (!state.manual) cancel(true);
		},
		profile: state.profile,
		selected: state.selected,
		isReady: (id: ProxySourceId) => Boolean(lookup(id)),
		isFailed: (id: ProxySourceId, profile = state.profile) =>
			Boolean(state.failures[entryKey(id, profile)]),
		original: lookup("screen")?.original ?? screen?.original,
		ready,
		active: Boolean(screen || webcam),
		screen,
		webcam,
		progress,
		failed,
		cancel: () => cancel(),
		prepare: (playback: PlaybackState, regenerate?: ProxySourceId) =>
			prepare(playback, { regenerate }),
		toggle,
		setProfile,
		setSource,
		setAll,
		fallback,
	};
}
