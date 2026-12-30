import { useEffect, useState } from "react";

export interface AudioOutputLevelEvent {
	deviceId: string;
	rms: number;
	peak: number;
	level: number;
	unavailable?: true;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function normalizeAudioOutputLevelEvent(event: unknown): AudioOutputLevelEvent | null {
	if (!event || typeof event !== "object") return null;
	const candidate = event as Partial<AudioOutputLevelEvent>;
	if (
		typeof candidate.deviceId !== "string" ||
		candidate.deviceId.length === 0 ||
		typeof candidate.rms !== "number" ||
		!Number.isFinite(candidate.rms) ||
		typeof candidate.peak !== "number" ||
		!Number.isFinite(candidate.peak) ||
		typeof candidate.level !== "number" ||
		!Number.isFinite(candidate.level)
	) {
		return null;
	}

	return {
		deviceId: candidate.deviceId,
		...(candidate.unavailable === true ? { unavailable: true as const } : {}),
		rms: clamp(candidate.rms, 0, 1),
		peak: clamp(candidate.peak, 0, 1),
		level: clamp(candidate.level, 0, 100),
	};
}

export function mergeAudioOutputLevels(
	levels: Record<string, number>,
	events: unknown[],
): Record<string, number> {
	// An empty batch signals that the monitor stopped unexpectedly.
	if (events.length === 0) return {};
	const next = { ...levels };
	for (const item of events) {
		const event = normalizeAudioOutputLevelEvent(item);
		if (!event) continue;
		if (event.unavailable) delete next[event.deviceId];
		else next[event.deviceId] = event.level;
	}
	return next;
}

type MonitorApi = Pick<
	Window["electronAPI"],
	"startAudioOutputLevelMonitor" | "stopAudioOutputLevelMonitor" | "onAudioOutputLevel"
>;

export function subscribeToAudioOutputLevels(
	api: MonitorApi,
	onLevels: (events: AudioOutputLevelEvent[]) => void,
) {
	let disposed = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const initialDelay = 500;
	let delay = initialDelay;

	// The helper handles endpoint hotplug itself. Only retry a failed launch or
	// an unexpected exit, using the same serialized IPC start as the first try.
	function scheduleRetry(error?: unknown) {
		if (disposed || retry !== undefined) return;
		if (error && delay === initialDelay) {
			console.warn("System audio level monitor unavailable:", error);
		}
		retry = setTimeout(() => {
			retry = undefined;
			void start();
		}, delay);
		delay = Math.min(delay * 2, 8000);
	}

	async function start() {
		try {
			const result = await api.startAudioOutputLevelMonitor();
			if (!result.success) scheduleRetry(result.error);
		} catch (error) {
			scheduleRetry(error);
		}
	}

	const unsubscribe = api.onAudioOutputLevel((events) => {
		if (disposed || !Array.isArray(events)) return;
		onLevels(events);
		if (events.length === 0) scheduleRetry();
		else if (events.some((event) => event && !event.unavailable)) delay = initialDelay;
	});
	void start();

	return () => {
		disposed = true;
		clearTimeout(retry);
		unsubscribe();
		void api.stopAudioOutputLevelMonitor().catch((error) => {
			console.warn("Audio monitor stop failed:", error);
		});
	};
}

export function useAudioOutputLevels(options: { enabled: boolean }): Record<string, number> {
	const [levels, setLevels] = useState<Record<string, number>>({});

	useEffect(() => {
		setLevels({});
		const api = typeof window !== "undefined" ? window.electronAPI : null;
		if (
			!options.enabled ||
			!api?.startAudioOutputLevelMonitor ||
			!api.stopAudioOutputLevelMonitor ||
			!api.onAudioOutputLevel
		) {
			return;
		}

		return subscribeToAudioOutputLevels(api, (events) => {
			setLevels((current) => mergeAudioOutputLevels(current, events));
		});
	}, [options.enabled]);

	return levels;
}
