import { getCaptionPreset } from "./captionPresets";
import { validTrack } from "./captionTracks";
import type { ProjectEditorState } from "./projectPersistenceTypes";
import { clamp, isFiniteNumber, normalizeAutoCaptionAnimation } from "./projectPersistenceUtils";
import {
	type AutoCaptionSettings,
	type CaptionCue,
	type CaptionCueWord,
	DEFAULT_AUTO_CAPTION_SETTINGS,
	getDefaultCaptionFontFamily,
} from "./types";

function normalizeWords(words: CaptionCueWord[] | undefined, startMs: number, endMs: number) {
	return Array.isArray(words)
		? words
				.filter((word): word is CaptionCueWord =>
					Boolean(word && typeof word.text === "string"),
				)
				.map((word) => {
					const rawWordStart = isFiniteNumber(word.startMs)
						? Math.round(word.startMs)
						: startMs;
					const rawWordEnd = isFiniteNumber(word.endMs)
						? Math.round(word.endMs)
						: rawWordStart + 1;
					const normalizedWordStart = clamp(rawWordStart, startMs, endMs - 1);
					const normalizedWordEnd = clamp(rawWordEnd, normalizedWordStart + 1, endMs);

					return {
						text: word.text.trim(),
						startMs: normalizedWordStart,
						endMs: normalizedWordEnd,
						...(word.leadingSpace ? { leadingSpace: true } : {}),
					};
				})
				.filter((word) => word.text.length > 0)
		: undefined;
}
export function normalizeProjectCaptions(editor: Partial<ProjectEditorState>) {
	const normalizedAutoCaptions: CaptionCue[] = Array.isArray(
		(editor as Partial<ProjectEditorState>).autoCaptions,
	)
		? ((editor as Partial<ProjectEditorState>).autoCaptions as CaptionCue[])
				.filter((cue): cue is CaptionCue => Boolean(cue && typeof cue.id === "string"))
				.map((cue) => {
					const rawStart = isFiniteNumber(cue.startMs) ? Math.round(cue.startMs) : 0;
					const rawEnd = isFiniteNumber(cue.endMs)
						? Math.round(cue.endMs)
						: rawStart + 1000;
					const startMs = Math.max(0, Math.min(rawStart, rawEnd));
					const endMs = Math.max(startMs + 1, rawEnd);
					const words = normalizeWords(cue.words, startMs, endMs);
					const overlappingSystemSpeech = Array.isArray(cue.overlappingSystemSpeech)
						? cue.overlappingSystemSpeech
								.filter(
									(span) =>
										isFiniteNumber(span?.startMs) &&
										isFiniteNumber(span.endMs) &&
										span.endMs > span.startMs,
								)
								.map(({ startMs, endMs }) => ({ startMs, endMs }))
						: [];
					const language = validTrack(cue.language) ? cue.language : "original";
					const seen = new Set([language]);
					const alternates = Array.isArray(cue.alternates)
						? cue.alternates.flatMap((track) => {
								if (
									!validTrack(track?.language) ||
									seen.has(track.language) ||
									typeof track.text !== "string" ||
									// A cut may leave a silent original behind an active translation.
									(!track.text.trim() && track.language !== "original")
								)
									return [];
								seen.add(track.language);
								const words = track.text.trim()
									? normalizeWords(track.words, startMs, endMs)
									: undefined;
								return [
									{
										language: track.language,
										text: track.text.trim(),
										...(words?.length ? { words } : {}),
									},
								];
							})
						: [];
					return {
						id: cue.id,
						...(overlappingSystemSpeech.length && { overlappingSystemSpeech }),
						...(alternates.length && seen.has("original")
							? { language, alternates }
							: {}),
						startMs,
						endMs,
						text: typeof cue.text === "string" ? cue.text.trim() : "",
						...(words && words.length > 0 ? { words } : {}),
					};
				})
				.filter(
					(cue) =>
						cue.text.length > 0 ||
						cue.alternates?.some((track) => track.text.length > 0),
				)
		: [];

	const rawAutoCaptionSettings: Partial<AutoCaptionSettings> =
		editor.autoCaptionSettings && typeof editor.autoCaptionSettings === "object"
			? (editor.autoCaptionSettings as Partial<AutoCaptionSettings>)
			: {};

	// Missing settings on a new recording use Reveal. A saved pre-style caption
	// configuration keeps its former Classic appearance.
	const style =
		rawAutoCaptionSettings.style === undefined && editor.autoCaptionSettings
			? "classic"
			: getCaptionPreset(rawAutoCaptionSettings.style).id;
	const defaults = { ...DEFAULT_AUTO_CAPTION_SETTINGS, ...getCaptionPreset(style).settings };
	const normalizedAutoCaptionSettings: AutoCaptionSettings = {
		style,
		enabled:
			typeof rawAutoCaptionSettings.enabled === "boolean"
				? rawAutoCaptionSettings.enabled
				: defaults.enabled,
		timelineQuickAdd:
			typeof rawAutoCaptionSettings.timelineQuickAdd === "boolean"
				? rawAutoCaptionSettings.timelineQuickAdd
				: defaults.timelineQuickAdd,
		language:
			typeof rawAutoCaptionSettings.language === "string" &&
			rawAutoCaptionSettings.language.trim()
				? rawAutoCaptionSettings.language.trim()
				: defaults.language,
		fontFamily: getDefaultCaptionFontFamily(),
		fontSize: isFiniteNumber(rawAutoCaptionSettings.fontSize)
			? clamp(rawAutoCaptionSettings.fontSize, 16, 72)
			: defaults.fontSize,
		bottomOffset: isFiniteNumber(rawAutoCaptionSettings.bottomOffset)
			? clamp(rawAutoCaptionSettings.bottomOffset, 0, 100)
			: defaults.bottomOffset,
		horizontalPosition: isFiniteNumber(rawAutoCaptionSettings.horizontalPosition)
			? clamp(rawAutoCaptionSettings.horizontalPosition, 0, 100)
			: defaults.horizontalPosition,
		maxWidth: isFiniteNumber(rawAutoCaptionSettings.maxWidth)
			? clamp(rawAutoCaptionSettings.maxWidth, 40, 95)
			: defaults.maxWidth,
		maxRows: isFiniteNumber(rawAutoCaptionSettings.maxRows)
			? clamp(Math.round(rawAutoCaptionSettings.maxRows), 1, 4)
			: defaults.maxRows,
		animationStyle: normalizeAutoCaptionAnimation(
			rawAutoCaptionSettings.animationStyle,
			defaults.animationStyle,
		),
		boxRadius: isFiniteNumber(rawAutoCaptionSettings.boxRadius)
			? clamp(rawAutoCaptionSettings.boxRadius, 0, 40)
			: defaults.boxRadius,
		textColor:
			typeof rawAutoCaptionSettings.textColor === "string" &&
			rawAutoCaptionSettings.textColor.trim()
				? rawAutoCaptionSettings.textColor
				: defaults.textColor,
		inactiveTextColor:
			typeof rawAutoCaptionSettings.inactiveTextColor === "string" &&
			rawAutoCaptionSettings.inactiveTextColor.trim()
				? rawAutoCaptionSettings.inactiveTextColor
				: defaults.inactiveTextColor,
		backgroundOpacity: isFiniteNumber(rawAutoCaptionSettings.backgroundOpacity)
			? clamp(rawAutoCaptionSettings.backgroundOpacity, 0, 1)
			: defaults.backgroundOpacity,
	};
	return { normalizedAutoCaptions, normalizedAutoCaptionSettings };
}
