import { readAnnotations } from "./annotations/model";
import { upgradeShortcutDefaults } from "./annotations/shortcuts";
import type { ProjectEditorState } from "./projectPersistenceTypes";
import { clamp, isFiniteNumber } from "./projectPersistenceUtils";
import type { AudioRegion } from "./types";

export function normalizeProjectOverlayRegions(editor: Partial<ProjectEditorState>) {
	const normalizedAnnotationRegions = upgradeShortcutDefaults(
		readAnnotations(editor.annotationRegions),
		Array.isArray(editor.clipRegions) ? editor.clipRegions : [],
	);
	const normalizedAudioRegions: AudioRegion[] = Array.isArray(
		(editor as Partial<ProjectEditorState>).audioRegions,
	)
		? ((editor as Partial<ProjectEditorState>).audioRegions as AudioRegion[])
				.filter((region): region is AudioRegion =>
					Boolean(region && typeof region.id === "string"),
				)
				.map((region) => {
					const rawStart = isFiniteNumber(region.startMs)
						? Math.round(region.startMs)
						: 0;
					const rawEnd = isFiniteNumber(region.endMs)
						? Math.round(region.endMs)
						: rawStart + 1000;
					const startMs = Math.max(0, Math.min(rawStart, rawEnd));
					const endMs = Math.max(startMs + 1, rawEnd);

					return {
						id: region.id,
						startMs,
						endMs,
						audioPath: typeof region.audioPath === "string" ? region.audioPath : "",
						sourceStartMs: isFiniteNumber(region.sourceStartMs)
							? Math.max(0, Math.round(region.sourceStartMs))
							: 0,
						volume: isFiniteNumber(region.volume) ? clamp(region.volume, 0, 1) : 1,
						normalize: Boolean(region.normalize),
						matchClipSpeed: Boolean(region.matchClipSpeed),
						trackIndex: isFiniteNumber(region.trackIndex)
							? Math.max(0, Math.floor(region.trackIndex))
							: 0,
					};
				})
		: [];
	return { normalizedAnnotationRegions, normalizedAudioRegions };
}
