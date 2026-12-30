import { useEffect } from "react";
import type { useTimelineState } from "../state/useTimelineState";
import type { TypingTelemetry } from "../types";

type UseTypingTelemetryInput = {
	videoPath: string | null;
	videoSourcePath: string | null;
	timeline: ReturnType<typeof useTimelineState>;
};

export function useTypingTelemetry({
	videoPath,
	videoSourcePath,
	timeline,
}: UseTypingTelemetryInput): TypingTelemetry {
	const { setTypingTelemetry, setTypingTelemetrySourcePath } = timeline;
	useEffect(() => {
		let mounted = true;
		let retries = 0;
		let timer: number | undefined;
		setTypingTelemetry("loading");
		setTypingTelemetrySourcePath(videoSourcePath);
		if (!videoPath || !videoSourcePath) return;

		async function load(path: string) {
			try {
				const result = await window.electronAPI.getTypingTelemetry(path);
				if (!mounted) return;
				if (result.success) {
					setTypingTelemetry(result.samples);
					return;
				}
			} catch (error) {
				if (!mounted) return;
				console.warn("Unable to load typing telemetry:", error);
			}
			if (retries >= 12) {
				// Only a new user request may restart an exhausted read.
				let retried = false;
				setTypingTelemetry({
					status: "failed",
					retry() {
						if (!mounted || retried) return;
						retried = true;
						retries = 0;
						setTypingTelemetry("loading");
						void load(path);
					},
				});
				return;
			}
			retries++;
			timer = window.setTimeout(() => void load(path), 350);
		}
		void load(videoSourcePath);
		return () => {
			mounted = false;
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [videoPath, videoSourcePath, setTypingTelemetry, setTypingTelemetrySourcePath]);
	return videoPath && videoSourcePath && timeline.typingTelemetrySourcePath === videoSourcePath
		? timeline.typingTelemetry
		: "loading";
}
