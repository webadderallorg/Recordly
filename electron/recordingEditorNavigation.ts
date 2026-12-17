import type { BrowserWindow } from "electron";

export type RecordingEditorOptions = {
	findEditor: () => BrowserWindow | null;
	canReload: () => boolean;
};

export function createRecordingEditorNavigation(
	createEditor: () => void,
	{ findEditor, canReload }: RecordingEditorOptions,
) {
	let returnWindow: BrowserWindow | null = null;
	return {
		setReturnWindow(window: BrowserWindow | null) {
			returnWindow = window;
		},
		open(reload = true): "opened" | "blocked" {
			// Tray launches bypass show-recording-hud. The normal window factory only
			// focuses an existing editor, so it would never hydrate the new recording.
			const target =
				returnWindow && !returnWindow.isDestroyed() ? returnWindow : findEditor();
			if (reload) returnWindow = null;
			if (!target) {
				createEditor();
				return "opened";
			}
			const blocked = reload && !canReload();
			if (reload && !blocked) target.reload();
			if (target.isMinimized()) target.restore();
			target.show();
			target.focus();
			return blocked ? "blocked" : "opened";
		},
	};
}
