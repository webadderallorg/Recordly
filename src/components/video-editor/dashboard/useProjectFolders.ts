import { useEffect, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import {
	migrateProjectFolders,
	type ProjectFolder,
	readProjectFolders,
	updateProjectFolders,
} from "./projectFolderStorage";

export type { ProjectFolder } from "./projectFolderStorage";
export const FOLDER_COLORS = ["#929292", "#de85ac", "#d6ad58", "#70ad8a", "#759bd2", "#a68ccc"];
const FOLDERS_CHANGED = "recordly-folders-changed";

export function moveProjectFolderReferences(previous: string, next: string) {
	const updated = updateProjectFolders((folders) =>
		folders.some((folder) => folder.paths.includes(previous))
			? folders.map((folder) => ({
					...folder,
					paths: folder.paths.map((path) => (path === previous ? next : path)),
				}))
			: folders,
	);
	window.dispatchEvent(new CustomEvent(FOLDERS_CHANGED, { detail: updated }));
}

export function useProjectFolders() {
	const { t: uiText } = useUiLocale();
	const [folders, setFolders] = useState<ProjectFolder[]>(() => {
		try {
			return readProjectFolders();
		} catch {
			return [];
		}
	});
	useEffect(() => {
		const onChanged = (event: Event) =>
			setFolders((event as CustomEvent<ProjectFolder[]>).detail);
		const refresh = () => {
			try {
				setFolders(readProjectFolders());
				migrateProjectFolders();
			} catch {
				// Keep the displayed folders during a temporary settings failure.
			}
		};
		window.addEventListener(FOLDERS_CHANGED, onChanged);
		window.addEventListener("focus", refresh);
		refresh();
		return () => {
			window.removeEventListener(FOLDERS_CHANGED, onChanged);
			window.removeEventListener("focus", refresh);
		};
	}, []);
	const save = (update: (folders: ProjectFolder[]) => ProjectFolder[]) => {
		try {
			const next = updateProjectFolders(update);
			window.dispatchEvent(new CustomEvent(FOLDERS_CHANGED, { detail: next }));
		} catch {
			toast.error(uiText("ui.couldNotSaveFolders"));
		}
	};
	return { folders, save };
}
