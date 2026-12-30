import type { BrowserWindow } from "electron";

export type RecordingEditorOptions = {
	findEditor: () => BrowserWindow | null;
	canReload: () => boolean;
};

export function createRecordingHudHandoff() {
	let editor: Pick<BrowserWindow, "isDestroyed" | "hide"> | null = null;
	return {
		waitForHud(target: typeof editor) {
			editor = target;
		},
		cancelFor(target: typeof editor) {
			if (target === editor) editor = null;
		},
		complete(readyHud: Pick<BrowserWindow, "isDestroyed" | "isVisible"> | null) {
			if (!editor || !readyHud || readyHud.isDestroyed() || !readyHud.isVisible()) return;
			const target = editor;
			editor = null;
			if (!target.isDestroyed()) target.hide();
		},
	};
}

export function createRecordingEditorNavigation(
	createEditor: () => void,
	{ findEditor, canReload }: RecordingEditorOptions,
) {
	let returnWindow: BrowserWindow | null = null;
	return {
		setReturnWindow(window: BrowserWindow | null) {
			returnWindow = window;
		},
		open(reload = true, beforeOpen?: () => void): "opened" | "blocked" {
			// Tray launches bypass show-recording-hud. The normal window factory only
			// focuses an existing editor, so it would never hydrate the new recording.
			const target =
				returnWindow && !returnWindow.isDestroyed() ? returnWindow : findEditor();
			if (reload) returnWindow = null;
			const blocked = !!target && reload && !canReload();
			// Publish the new session only after checking the existing editor, but
			// before the renderer reads its initial source on creation or reload.
			if (!blocked) beforeOpen?.();
			if (!target) {
				createEditor();
				return "opened";
			}
			if (reload && !blocked) target.reload();
			if (target.isMinimized()) target.restore();
			target.show();
			target.focus();
			return blocked ? "blocked" : "opened";
		},
	};
}
