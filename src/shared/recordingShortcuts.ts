export const RECORD_SHORTCUTS_SETTING = "recordly.recording.shortcutCommands";
// Only a confirmed missing preference gets the default. Fail closed on read errors.
export function shouldRecordShortcuts(setting: { found: boolean; value: unknown } | undefined) {
	return setting !== undefined && (!setting.found || setting.value === true);
}

export const commands = {
	copy: "C",
	paste: "V",
	cut: "X",
	undo: "Z",
	redo: "Shift+Z",
	selectAll: "A",
	save: "S",
	find: "F",
	newTab: "T",
	closeTab: "W",
	print: "P",
	palette: "Shift+P",
	saveAs: "Shift+S",
	reopenTab: "Shift+T",
	bold: "B",
	italic: "I",
	underline: "U",
	open: "O",
	refresh: "R",
	redoY: "Y",
} as const;
export type RecordedCommand = keyof typeof commands;
export type ShortcutMarker = { timeMs: number; command: RecordedCommand; primary: "Cmd" | "Ctrl" };
export function isCommand(value: unknown): value is RecordedCommand {
	return typeof value === "string" && Object.keys(commands).includes(value);
}
export function shortcutLabel(marker: ShortcutMarker) {
	return marker.primary + "+" + commands[marker.command];
}
