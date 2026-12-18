import { type RefObject, useEffect, useState } from "react";
import type { VideoPlaybackRef } from "../VideoPlayback";

const scales = [1, 0.75, 0.5];

// Measure Pixi composition cadence, independent of the source video's frame rate.
// Learn the display cadence before treating sustained drops as render pressure.
export function createResolutionMonitor() {
	let baseline = 0;
	let level = 0;
	let start = 0;
	let frames = 0;
	let slow = 0;
	let smooth = 0;
	let previous = 0;
	let recoveryWindows = 5;
	return (now: number, blocked = false) => {
		if (blocked || !previous || now - previous > 500) {
			start = now;
			frames = slow = smooth = 0;
			previous = blocked ? 0 : now;
			return scales[level];
		}
		previous = now;
		frames++;
		const elapsed = now - start;
		if (elapsed < 1000) return scales[level];
		const fps = (frames * 1000) / elapsed;
		start = now;
		frames = 0;
		baseline = Math.min(60, Math.max(baseline, fps));
		slow = fps < baseline * 0.8 ? slow + 1 : 0;
		smooth = fps >= baseline * 0.93 ? smooth + 1 : 0;
		if (slow >= 2 && level < scales.length - 1) {
			level++;
			slow = smooth = 0;
		} else if (smooth >= recoveryWindows && level > 0) {
			level--;
			slow = smooth = 0;
			// Space out probes if full resolution repeatedly overwhelms the GPU.
			recoveryWindows = Math.min(30, recoveryWindows * 2);
		}
		return scales[level];
	};
}

export function usePlaybackResolution(
	player: RefObject<VideoPlaybackRef | null>,
	playing: boolean,
	source: string | null,
) {
	const [automatic, setAutomatic] = useState(1);
	useEffect(() => {
		setAutomatic(1);
		if (!playing || !source) return;
		const ticker = player.current?.app?.ticker;
		if (!ticker) return;
		const monitor = createResolutionMonitor();
		let scale = 1;
		const sample = () => {
			const video = player.current?.video;
			const next = monitor(
				performance.now(),
				document.hidden || !video || video.seeking || video.readyState < 2,
			);
			if (next === scale) return;
			scale = next;
			setAutomatic(scale);
		};
		ticker.add(sample);
		return () => {
			ticker.remove(sample);
		};
	}, [player, playing, source]);
	return automatic;
}
