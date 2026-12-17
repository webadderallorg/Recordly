import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { createRecordingEditorNavigation } from "./recordingEditorNavigation";

function editorWindow(minimized = false) {
	return {
		isDestroyed: () => false,
		isMinimized: () => minimized,
		reload: vi.fn(),
		restore: vi.fn(),
		show: vi.fn(),
		focus: vi.fn(),
	} as unknown as BrowserWindow;
}

function editorOptions() {
	return { findEditor: vi.fn(() => null), canReload: () => true };
}

it("returns a finished HUD recording to its originating editor and consumes the destination", () => {
	const create = vi.fn();
	const target = editorWindow(true);
	const navigation = createRecordingEditorNavigation(create, editorOptions());
	navigation.setReturnWindow(target);
	navigation.open();
	expect(target.reload).toHaveBeenCalledOnce();
	expect(target.restore).toHaveBeenCalledOnce();
	expect(target.focus).toHaveBeenCalledOnce();
	expect(create).not.toHaveBeenCalled();
	navigation.open();
	expect(create).toHaveBeenCalledOnce();
});
it("opens an editor if the originating dashboard has closed", () => {
	const create = vi.fn();
	const navigation = createRecordingEditorNavigation(create, editorOptions());
	navigation.setReturnWindow({ isDestroyed: () => true } as BrowserWindow);
	navigation.open();
	expect(create).toHaveBeenCalledOnce();
});

it("opens Home without reloading and retains the destination for recording completion", () => {
	const create = vi.fn();
	const target = editorWindow();
	const navigation = createRecordingEditorNavigation(create, editorOptions());
	navigation.setReturnWindow(target);
	navigation.open(false);
	expect(target.reload).not.toHaveBeenCalled();
	expect(target.show).toHaveBeenCalledOnce();
	navigation.open();
	expect(target.reload).toHaveBeenCalledOnce();
	expect(create).not.toHaveBeenCalled();
});

it("reloads the existing editor for a second recording launched from the tray", () => {
	const target = editorWindow();
	const create = vi.fn();
	const navigation = createRecordingEditorNavigation(create, {
		findEditor: () => target,
		canReload: () => true,
	});
	navigation.setReturnWindow(target);
	navigation.open();
	navigation.open(false);
	expect(target.reload).toHaveBeenCalledOnce();
	navigation.open();
	expect(target.reload).toHaveBeenCalledTimes(2);
	expect(create).not.toHaveBeenCalled();
});

it.each([true, false])("protects busy editors with an explicit return window = %s", (explicit) => {
	const target = editorWindow();
	const create = vi.fn();
	const navigation = createRecordingEditorNavigation(create, {
		findEditor: () => target,
		canReload: () => false,
	});
	if (explicit) navigation.setReturnWindow(target);
	expect(navigation.open(false)).toBe("opened");
	expect(navigation.open()).toBe("blocked");
	expect(target.reload).not.toHaveBeenCalled();
	expect(create).not.toHaveBeenCalled();
	expect(target.focus).toHaveBeenCalledTimes(2);
});
