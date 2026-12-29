import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { ONBOARDING_SOUNDTRACK_URL } from "@/assets/onboarding/media";
import { SpeakerHigh, SpeakerX } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";

const WELCOME_VOLUME = 0.5;
const SOUNDTRACK_FADE_MS = 2000;

export function useOnboardingSoundtrack(onboarding: boolean, open: boolean, standalone: boolean) {
	const active = onboarding && open;
	const t = useScopedT("onboarding");
	const audioRef = useRef<HTMLAudioElement>(null);
	const toggleRef = useRef<() => void>(undefined);
	const stopImmediatelyRef = useRef<() => void>(undefined);
	const finishRef = useRef<() => Promise<void>>(undefined);
	const [sound, setSound] = useState<"audible" | "muted" | null>(null);

	useEffect(() => {
		if (!onboarding) return;
		return window.electronAPI?.onOnboardingSoundtrackStop?.(
			() => finishRef.current?.() ?? Promise.resolve(),
		);
	}, [onboarding]);

	// Dismissal may still be fading the music when capture begins.
	useEffect(() => {
		if (!onboarding) return;
		return window.electronAPI?.onRecordingStateChanged?.(({ recording }) => {
			if (recording) stopImmediatelyRef.current?.();
		});
	}, [onboarding]);

	useEffect(() => {
		const audio = audioRef.current;
		if (!active || !audio) return;
		stopImmediatelyRef.current?.();
		const waitForLogo =
			new URLSearchParams(window.location.search).get("welcomeSoundtrack") === "intro";
		let disposed = false;
		let playback: "idle" | "starting" | "blocked" | "playing" | "finished" = "idle";
		let unsubscribe: (() => void) | undefined;
		let fadeTimer: ReturnType<typeof setInterval> | undefined;
		let stopping: Promise<void> | undefined;
		let resolveStop: (() => void) | undefined;
		// Only the first start fades in; looping wraps within the same playback.
		audio.volume = 0;
		audio.muted = false;
		audio.currentTime = 0;
		const fadeTo = (volume: number, onComplete?: () => void) => {
			clearInterval(fadeTimer);
			const from = audio.volume;
			const start = performance.now();
			fadeTimer = setInterval(() => {
				const progress = Math.min(1, (performance.now() - start) / SOUNDTRACK_FADE_MS);
				audio.volume = from + (volume - from) * progress;
				if (progress === 1) {
					clearInterval(fadeTimer);
					onComplete?.();
				}
			}, 16);
		};
		const stopImmediately = () => {
			playback = "finished";
			clearInterval(fadeTimer);
			audio.volume = 0;
			audio.pause();
			resolveStop?.();
			if (!disposed) setSound(null);
		};
		stopImmediatelyRef.current = stopImmediately;
		const finish = () => {
			if (stopping) return stopping;
			playback = "finished";
			if (!disposed) setSound(null);
			if (audio.paused || audio.muted || audio.volume === 0) {
				stopImmediately();
				return Promise.resolve();
			}
			stopping = new Promise<void>((resolve) => {
				resolveStop = resolve;
				fadeTo(0, stopImmediately);
			});
			return stopping;
		};
		finishRef.current = finish;
		const play = async () => {
			if (disposed || (playback !== "idle" && playback !== "blocked")) return;
			playback = "starting";
			try {
				await audio.play();
				if (disposed || playback !== "starting") return;
				playback = "playing";
				fadeTo(WELCOME_VOLUME);
				setSound("audible");
			} catch (error) {
				if (disposed || playback !== "starting") return;
				if (error instanceof DOMException && error.name === "NotAllowedError") {
					playback = "blocked";
					setSound("muted");
				} else stopImmediately();
			}
		};
		const retry = (event: Event) => {
			if (playback !== "blocked") return;
			if (event.target instanceof Element && event.target.closest("[data-welcome-music]"))
				return;
			void play();
		};
		toggleRef.current = () => {
			if (playback === "blocked") void play();
			if (playback !== "playing") return;
			audio.muted = !audio.muted;
			setSound(audio.muted ? "muted" : "audible");
		};
		const ready = () => {
			audio.removeEventListener("canplay", ready);
			if (disposed || unsubscribe) return;
			if (waitForLogo)
				unsubscribe = window.electronAPI?.onOnboardingSoundtrackStart?.(() => void play());
			if (!unsubscribe) void play();
		};
		const onError = () => {
			stopImmediately();
			ready();
		};
		audio.addEventListener("error", onError);
		window.addEventListener("click", retry, true);
		window.addEventListener("keydown", retry, true);
		window.addEventListener("pagehide", stopImmediately);
		// Starting playback requires both the native cue and a playable soundtrack.
		queueMicrotask(() => {
			if (disposed) return;
			if (
				!waitForLogo ||
				audio.error ||
				audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
			)
				ready();
			else audio.addEventListener("canplay", ready, { once: true });
		});
		return () => {
			disposed = true;
			setSound(null);
			if (standalone) void finish();
			else stopImmediately();
			audio.removeEventListener("canplay", ready);
			audio.removeEventListener("error", onError);
			window.removeEventListener("click", retry, true);
			window.removeEventListener("keydown", retry, true);
			window.removeEventListener("pagehide", stopImmediately);
			unsubscribe?.();
			toggleRef.current = undefined;
		};
	}, [active, standalone]);

	const audible = sound === "audible";
	const label = t(audible ? "muteMusic" : "unmuteMusic");
	const SoundIcon = audible ? SpeakerHigh : SpeakerX;
	return {
		stopImmediately: () => stopImmediatelyRef.current?.(),
		audio: (
			<audio
				data-welcome-soundtrack
				ref={audioRef}
				src={ONBOARDING_SOUNDTRACK_URL}
				preload="auto"
				loop
			/>
		),
		control: active && sound && (
			<span className="contents" title={label}>
				<Button
					data-welcome-music
					isIconOnly
					variant="ghost"
					aria-label={label}
					className="absolute start-2 top-2 z-40 size-8 min-w-0 rounded-full bg-background/80 [-webkit-app-region:no-drag]"
					onPress={() => toggleRef.current?.()}
				>
					<SoundIcon className="size-4" aria-hidden="true" />
				</Button>
			</span>
		),
	};
}
