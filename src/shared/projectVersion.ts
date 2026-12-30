// Older builds accept every numeric version and would silently strip new fields
// on save. A string discriminator makes them reject extended projects on open.
export const EXTENDED_PROJECT_VERSION = "3";
// Older builds must not open a project whose masks they cannot track.
export const TRACKED_MASK_PROJECT_VERSION = "4";
export type ProjectVersion =
	| number
	| typeof EXTENDED_PROJECT_VERSION
	| typeof TRACKED_MASK_PROJECT_VERSION;
export function isProjectVersion(value: unknown): value is ProjectVersion {
	return (
		value === 1 ||
		value === 2 ||
		value === EXTENDED_PROJECT_VERSION ||
		value === TRACKED_MASK_PROJECT_VERSION
	);
}

export function isLoadableProjectData(projectData: unknown): projectData is {
	version: ProjectVersion;
	videoPath: string;
	editor: Record<string, unknown>;
	[key: string]: unknown;
} {
	if (!projectData || typeof projectData !== "object" || Array.isArray(projectData)) {
		return false;
	}

	const candidate = projectData as {
		version?: unknown;
		projectId?: unknown;
		videoPath?: unknown;
		editor?: unknown;
	};

	return (
		isProjectVersion(candidate.version) &&
		(candidate.projectId === undefined || typeof candidate.projectId === "string") &&
		typeof candidate.videoPath === "string" &&
		candidate.videoPath.trim().length > 0 &&
		candidate.editor != null &&
		typeof candidate.editor === "object" &&
		!Array.isArray(candidate.editor)
	);
}
