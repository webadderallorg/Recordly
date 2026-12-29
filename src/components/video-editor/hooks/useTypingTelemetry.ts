import { useEffect, useMemo, useRef } from "react";
import type { useTimelineState } from "../state/useTimelineState";

/** An empty recording is a normal result. Retry failed reads, including unsuccessful IPC responses. */
type UseTypingTelemetryInput = {
	videoPath: string | null;
	videoSourcePath: string | null;
	timeline: ReturnType<typeof useTimelineState>;
};

export function useTypingTelemetry({
	videoPath,
	videoSourcePath,
	timeline,
}: UseTypingTelemetryInput) {
	const retryTimeoutRef = useRef<number | null>(null);
	const { setTypingTelemetry, setTypingTelemetrySourcePath } = timeline;

	useEffect(() => {
		let mounted = true;
		let retryAttempts = 0;

		const scheduleRetry = () => {
			if (retryAttempts >= 12) {
				return;
			}
			retryAttempts += 1;
			retryTimeoutRef.current = window.setTimeout(() => {
				retryTimeoutRef.current = null;
				if (mounted) void load();
			}, 350);
		};

		async function load() {
			if (!videoPath || !videoSourcePath) {
				if (mounted) {
					setTypingTelemetry([]);
					setTypingTelemetrySourcePath(null);
				}
				return;
			}
			try {
				const result = await window.electronAPI.getTypingTelemetry(videoSourcePath);
				if (!mounted) return;
				setTypingTelemetry(result.success ? result.samples : []);
				setTypingTelemetrySourcePath(videoSourcePath);
				if (!result.success) scheduleRetry();
			} catch (error) {
				console.warn("Unable to load typing telemetry:", error);
				if (!mounted) return;
				setTypingTelemetry([]);
				setTypingTelemetrySourcePath(videoSourcePath);
				scheduleRetry();
			}
		}

		if (retryTimeoutRef.current !== null) {
			window.clearTimeout(retryTimeoutRef.current);
			retryTimeoutRef.current = null;
		}
		void load();

		return () => {
			mounted = false;
			if (retryTimeoutRef.current !== null) {
				window.clearTimeout(retryTimeoutRef.current);
				retryTimeoutRef.current = null;
			}
		};
	}, [videoPath, videoSourcePath, setTypingTelemetry, setTypingTelemetrySourcePath]);

	return useMemo(
		() =>
			timeline.typingTelemetrySourcePath === videoSourcePath ? timeline.typingTelemetry : [],
		[timeline.typingTelemetry, timeline.typingTelemetrySourcePath, videoSourcePath],
	);
}
