import { flushSync } from "react-dom";
import { serializeSrt, serializeVtt } from "@/shared/captionSidecars";
import { getCaptionPreset } from "../captionPresets";
import type {
	CommitTranscription,
	useAutoCaptionController,
} from "../captions/useAutoCaptionController";
import { captionSpanToSource, projectCaptionCues, retimeCaptionFragment } from "../captionTimeline";
import { chooseVariant, retimedAlternates, validTrack, variants } from "../captionTracks";
import type { useTimelineState } from "../state/useTimelineState";
import type { AutoCaptionSettings, CaptionCue } from "../types";
import { type CutRequest, suggestCuts } from "./agentCaptionsCuts";

export type AgentCaptionsEdit = { action: "captions" } & (
	| { op: "read"; offset: number; limit: number; track?: string }
	| { op: "translate"; language: string; translations: { id: string; text: string }[] }
	| { op: "switch_track"; language: string }
	| CutRequest
	| { op: "transcribe"; replaceExisting: boolean }
	| { op: "export"; format: "srt" | "vtt" }
	| {
			op: "edit";
			updates?: {
				id: string;
				text?: string;
				timing?: { clipId: string; startMs: number; endMs: number };
			}[];
			removeIds?: string[];
			add?: Omit<CaptionCue, "id" | "words">[];
			settings?: Partial<AutoCaptionSettings>;
	  }
);

interface Input {
	t: ReturnType<typeof useTimelineState>;
	autoCaptionController: ReturnType<typeof useAutoCaptionController>;
	revision: string;
	commitTranscription?: CommitTranscription;
	current: { current: string | null };
}

// MCP exposes millisecond ranges. A sub-millisecond fragment may round away,
// so it must not require a translation that the client cannot discover.
function visibleCaptionFragments(t: Input["t"]) {
	return projectCaptionCues(t.autoCaptions, t.clipRegions).filter(
		({ startMs, endMs }) => Math.round(endMs) > Math.round(startMs),
	);
}

export function agentCaptions(
	{ t, autoCaptionController, revision, current, commitTranscription }: Input,
	edit: AgentCaptionsEdit,
) {
	if (edit.op === "suggest_cuts") return suggestCuts(t.autoCaptions, t.clipRegions, edit);
	if (edit.op === "translate" || edit.op === "switch_track") {
		if (!validTrack(edit.language) || (edit.op === "translate" && edit.language === "original"))
			return { error: "Invalid language track." };
		const visible = new Set(visibleCaptionFragments(t).map((c) => c.sourceCueId));
		if (!visible.size) return { error: "No captions in this timeline." };
		const translations = new Map<string, string>();
		if (edit.op === "translate") {
			for (const { id, text } of edit.translations) {
				if (!visible.has(id) || translations.has(id) || !text.trim())
					return {
						error: "Translations require unique visible cue IDs and nonempty text.",
					};
				translations.set(id, text.trim());
			}
		}
		let missing = 0;
		const cues = t.autoCaptions.map((cue) => {
			const text = translations.get(cue.id);
			const active = cue.language ?? "original";
			if (text) {
				if (active === edit.language) return { ...cue, text, words: undefined };
				const alternates = (cue.alternates ?? []).filter(
					(track) => track.language !== edit.language,
				);
				return {
					...cue,
					language: active,
					alternates: [...alternates, { language: edit.language, text }],
				};
			}
			const next = chooseVariant(cue, edit.language);
			if (!next && visible.has(cue.id)) missing++;
			return edit.op === "switch_track" && next ? next : cue;
		});
		if (edit.op === "switch_track" && missing)
			return {
				error: `Missing translations for ${missing} visible cues. Finish translating first.`,
			};
		flushSync(() => t.setAutoCaptions(cues));
		return {
			language: edit.language,
			translated: translations.size,
			missing,
			activated: edit.op === "switch_track",
		};
	}
	if (edit.op === "transcribe") {
		if (t.autoCaptions.length && !edit.replaceExisting)
			return { error: "Confirm replacement of existing captions first." };
		return autoCaptionController.startAgentTranscription(
			() => current.current === revision,
			commitTranscription,
		);
	}
	if (edit.op === "read" || edit.op === "export") {
		const fragments = visibleCaptionFragments(t);
		const track = edit.op === "read" && edit.limit > 0 ? edit.track : undefined;
		if (track && fragments.some((c) => !chooseVariant(c.sourceCue, track)))
			return { error: "Requested language track is incomplete." };
		const cues = fragments
			.map(({ sourceCueId, sourceCue, clip, text, startMs, endMs }) => ({
				language: track ?? sourceCue.language ?? "original",
				activeLanguage: sourceCue.language ?? "original",
				tracks: variants(sourceCue).map((track) => track.language),
				clipId: clip.id,
				id: sourceCueId,
				text: track ? (chooseVariant(sourceCue, track)?.text ?? text) : text,
				startMs: Math.round(startMs),
				endMs: Math.round(endMs),
			}))
			// A silent original still has a discoverable ID for editing other tracks.
			.filter((cue) => edit.op === "read" || cue.text.trim());
		if (edit.op === "export")
			return {
				count: cues.length,
				subtitle: edit.format === "srt" ? serializeSrt(cues) : serializeVtt(cues),
			};
		return {
			...autoCaptionController.getTranscriptionStatus(),
			settings: t.autoCaptionSettings,
			count: cues.length,
			sourceCount: t.autoCaptions.length,
			cues: cues.slice(edit.offset, edit.offset + edit.limit),
		};
	}
	if (edit.op !== "edit") return { error: "Unsupported captions operation." };
	const { updates = [], removeIds = [], add = [], settings = {} } = edit;
	if (!updates.length && !removeIds.length && !add.length && !Object.keys(settings).length)
		return { error: "Specify a caption change." };
	const existing = new Set(t.autoCaptions.map((cue) => cue.id));
	for (const id of [...updates.map((cue) => cue.id), ...removeIds]) {
		if (!existing.delete(id)) return { error: "Unknown or duplicate caption ID." };
	}
	const changed = new Map(updates.map((update) => [update.id, update]));
	const removed = new Set(removeIds);
	const cues: CaptionCue[] = [];
	for (const cue of t.autoCaptions) {
		if (removed.has(cue.id)) continue;
		const update = changed.get(cue.id);
		if (!update) {
			cues.push(cue);
			continue;
		}
		const { text = cue.text, timing } = update;
		if (!timing && update.text === undefined)
			return { error: "Supply text or timing for each caption update." };
		let { startMs, endMs } = cue;
		if (timing) {
			const clip = t.clipRegions.find((clip) => clip.id === timing.clipId);
			const fragment = clip && projectCaptionCues([cue], [clip])[0];
			if (
				!clip ||
				!fragment ||
				timing.startMs < clip.startMs ||
				timing.endMs > clip.endMs ||
				timing.startMs >= timing.endMs
			)
				return {
					error: "Retiming requires an existing caption occurrence within the specified clip.",
				};
			const mapped = retimeCaptionFragment(fragment, {
				start:
					timing.startMs === Math.round(fragment.startMs)
						? fragment.startMs
						: timing.startMs,
				end: timing.endMs === Math.round(fragment.endMs) ? fragment.endMs : timing.endMs,
			});
			startMs = mapped.startMs;
			endMs = mapped.endMs;
			if (
				startMs >= endMs ||
				cue.alternates?.some((track) => (track.words?.length ?? 0) > endMs - startMs)
			)
				return { error: "Caption is too short for this clip speed." };
		}
		cues.push(
			text === cue.text && startMs === cue.startMs && endMs === cue.endMs
				? cue
				: {
						...cue,
						text,
						startMs,
						endMs,
						words: undefined,
						...(startMs !== cue.startMs || endMs !== cue.endMs
							? retimedAlternates(cue, startMs, endMs)
							: {}),
					},
		);
	}
	const added: string[] = [];
	for (const { text, startMs, endMs } of add) {
		const clip = t.clipRegions.find((clip) => clip.startMs <= startMs && clip.endMs >= endMs);
		if (!clip || endMs <= startMs)
			return { error: "Each new caption must fit inside one timeline clip." };
		const span = captionSpanToSource(clip, { start: startMs, end: endMs });
		if (span.endMs <= span.startMs)
			return { error: "Caption is too short for this clip speed." };
		const id = "caption-" + crypto.randomUUID();
		cues.push({ id, text, ...span });
		added.push(id);
	}
	flushSync(() => {
		if (updates.length || removeIds.length || added.length) {
			t.setAutoCaptions(cues.sort((a, b) => a.startMs - b.startMs));
			t.setSelectedCaptionId(null);
		}
		if (added.length || Object.keys(settings).length)
			t.setAutoCaptionSettings({
				...t.autoCaptionSettings,
				...(added.length ? { enabled: true } : {}),
				...(settings.style ? getCaptionPreset(settings.style).settings : {}),
				...settings,
			});
	});
	return { sourceCount: cues.length, added };
}
