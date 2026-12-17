// Include undo history so restored edits keep their original audio.
export function projectAudioPaths(project: unknown) {
	if (!project || typeof project !== "object") return [];
	const approvedProjectPaths: string[] = [];
	const projectObj = project as Record<string, unknown>;
	const editorObj = projectObj?.editor as Record<string, unknown> | undefined;
	const audioTracks = editorObj?.audioTracks as { sourcePath?: unknown }[] | undefined;
	const audioRegions = editorObj?.audioRegions as { audioPath?: unknown }[] | undefined;
	if (Array.isArray(audioTracks)) {
		for (const track of audioTracks) {
			if (typeof track?.sourcePath === "string") {
				approvedProjectPaths.push(track.sourcePath);
			}
		}
	}
	if (Array.isArray(audioRegions)) {
		for (const region of audioRegions) {
			if (typeof region?.audioPath === "string") {
				approvedProjectPaths.push(region.audioPath);
			}
		}
	}
	// Deleted audio can still be restored by undo after the project is reopened.
	const history = projectObj.history as { version?: unknown; values?: unknown } | undefined;
	if (history?.version === 1 && Array.isArray(history.values)) {
		for (const value of history.values) {
			if (value && typeof value === "object" && typeof value.audioPath === "string") {
				approvedProjectPaths.push(value.audioPath);
			}
		}
	}
	return approvedProjectPaths;
}
