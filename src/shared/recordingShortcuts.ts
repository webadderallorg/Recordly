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
// Only these non-printing keys may produce markers without a modifier.
export const navigationKeys = [
	"Escape",
	"Return",
	"Enter",
	"Tab",
	"ArrowLeft",
	"ArrowRight",
	"ArrowUp",
	"ArrowDown",
	"Home",
	"End",
	"PageUp",
	"PageDown",
] as const;
type NavigationKey = (typeof navigationKeys)[number];
export function isNavigationKey(value: unknown): value is NavigationKey {
	return navigationKeys.some((key) => key === value);
}
export type RecordedCommand = keyof typeof commands | NavigationKey;
export type ShortcutMarker = {
	timeMs: number;
	command: RecordedCommand;
	primary: "Cmd" | "Ctrl" | "None";
};
const allowedCommands = new Set<unknown>([...Object.keys(commands), ...navigationKeys]);
export function isCommand(value: unknown): value is RecordedCommand {
	return allowedCommands.has(value);
}
export function shortcutLabel(marker: ShortcutMarker) {
	if (isNavigationKey(marker.command)) return marker.command;
	return marker.primary + "+" + commands[marker.command];
}
