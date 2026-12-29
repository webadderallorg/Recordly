import { projectCaptionCues } from "../captionTimeline";
import { variants } from "../captionTracks";
import type { CaptionCue, ClipRegion } from "../types";

type Span = { startMs: number; endMs: number };
export type CutRequest = {
	op: "suggest_cuts";
	minGapMs: number;
	padMs: number;
	audio?: { durationMs: number; silence: Span[] };
};

// Gaps are candidates for review. Intersect with measured silence if supplied.
// Never bridge separate timeline clips or treat the absence of a transcript as silence.
export function suggestCuts(cues: CaptionCue[], clips: ClipRegion[], request: CutRequest) {
	const { audio, minGapMs, padMs } = request;
	const durationMs = clips.reduce((end, clip) => Math.max(clip.endMs, end), 0);
	if (
		audio &&
		(Math.abs(audio.durationMs - durationMs) > 150 ||
			audio.silence.some(
				(s, i) =>
					s.startMs < (audio.silence[i - 1]?.endMs ?? 0) ||
					s.startMs >= s.endMs ||
					s.endMs > audio.durationMs,
			))
	)
		return { error: "Use inspect_audio from an export matching this timeline." };
	const speech = projectCaptionCues(
		cues.flatMap((cue) => {
			const words = variants(cue).find((track) => track.language === "original")?.words;
			return words?.length ? words.map((word) => ({ id: cue.id, ...word })) : [cue];
		}),
		clips,
	);
	if (!speech.length && !audio)
		return { error: "Transcribe first or supply measured silence from inspect_audio." };
	const candidates: (Span & { clipId: string })[] = [];
	for (const clip of clips) {
		const spans = speech
			.filter((c) => c.clip.id === clip.id)
			.sort((a, b) => a.startMs - b.startMs);
		if (!spans.length && !audio) continue;
		const gaps: Span[] = [];
		let startMs = clip.startMs;
		for (const span of spans) {
			if (span.startMs > startMs) gaps.push({ startMs, endMs: span.startMs });
			startMs = Math.max(startMs, span.endMs);
		}
		if (startMs < clip.endMs) gaps.push({ startMs, endMs: clip.endMs });
		for (const gap of gaps) {
			for (const interval of audio?.silence ?? [gap]) {
				const start = Math.ceil(Math.max(gap.startMs, interval.startMs));
				const end = Math.floor(Math.min(gap.endMs, interval.endMs));
				if (end - start < minGapMs || end - start <= 2 * padMs) continue;
				candidates.push({ clipId: clip.id, startMs: start + padMs, endMs: end - padMs });
			}
		}
	}
	const cuts = candidates.sort((a, b) => a.startMs - b.startMs).slice(0, 100);
	return {
		evidence: audio
			? speech.length
				? "caption_gaps_and_audio_silence"
				: "audio_silence"
			: "caption_gaps",
		count: candidates.length,
		cuts,
		suggestedSavingsMs: cuts.reduce((total, c) => total + c.endMs - c.startMs, 0),
		review: "Check for intentional pauses and meaningful on-screen activity before cutting.",
	};
}
