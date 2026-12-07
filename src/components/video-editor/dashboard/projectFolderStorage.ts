export type ProjectFolder = { id: string; name: string; color: string; paths: string[] };

const KEY = "recordly.project-folders.v1";

function isProjectFolder(value: unknown): value is ProjectFolder {
	if (!value || typeof value !== "object") return false;
	const folder = value as Partial<ProjectFolder>;
	return (
		typeof folder.id === "string" &&
		typeof folder.name === "string" &&
		typeof folder.color === "string" &&
		/^#[0-9a-f]{6}$/i.test(folder.color) &&
		Array.isArray(folder.paths) &&
		folder.paths.every((path) => typeof path === "string")
	);
}

function readLegacyFolders(): ProjectFolder[] {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(KEY) || "[]");
		return Array.isArray(value) ? value.filter(isProjectFolder) : [];
	} catch {
		return [];
	}
}

function readFolderStorage() {
	const api = window.electronAPI;
	if (
		typeof api?.getAppSettingWithStatus !== "function" ||
		typeof api.setAppSetting !== "function"
	) {
		return { folders: readLegacyFolders(), write: saveBrowserFolders };
	}
	// The packaged renderer can start on a different localhost port each launch.
	const result = api.getAppSettingWithStatus(KEY);
	if (!result?.success || (result.found && !Array.isArray(result.value))) {
		throw new Error("Could not read saved project folders");
	}
	return {
		folders: result.found
			? (result.value as unknown[]).filter(isProjectFolder)
			: readLegacyFolders(),
		needsMigration: !result.found,
		write(folders: ProjectFolder[]) {
			return api.setAppSetting(KEY, folders, { found: result.found, value: result.value });
		},
	};
}

function saveBrowserFolders(folders: ProjectFolder[]) {
	localStorage.setItem(KEY, JSON.stringify(folders));
	return true;
}

export function readProjectFolders(): ProjectFolder[] {
	return readFolderStorage().folders;
}

export function migrateProjectFolders() {
	const { folders, needsMigration, write } = readFolderStorage();
	if (needsMigration && folders.length && !write(folders)) {
		// Another instance may have migrated first. An actual failure leaves the legacy copy intact.
		if (readFolderStorage().needsMigration)
			throw new Error("Could not migrate project folders");
	}
}

export function updateProjectFolders(update: (folders: ProjectFolder[]) => ProjectFolder[]) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const { folders, write } = readFolderStorage();
		const next = update(folders);
		if (next === folders || write(next)) return next;
	}
	throw new Error("Could not save project folders");
}
