import { type ShortcutMarker, shortcutLabel } from "@/shared/recordingShortcuts";
import {
	type AnnotationRegion,
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
} from "../types";

export const shortcutBounds = { position: { x: 26, y: 68 }, size: { width: 48, height: 20 } };
const symbols: Record<string, string> = {
	capslock: "⇪",
	"caps lock": "⇪",
	cmd: "⌘",
	command: "⌘",
	shift: "⇧",
	option: "⌥",
	opt: "⌥",
	win: "Win",
	windows: "Win",
	super: "Win",
	"windows key": "Win",
	winleft: "Win",
	winright: "Win",
	altgr: "AltGr",
	"alt gr": "AltGr",
	insert: "Ins",
	ins: "Ins",
	del: "Delete",
	pgup: "PgUp",
	pgdn: "PgDn",
	pageup: "PgUp",
	pagedown: "PgDn",
	"page up": "PgUp",
	"page down": "PgDn",
	prtsc: "PrtSc",
	printscreen: "PrtSc",
	"print screen": "PrtSc",
	numlock: "Num Lock",
	"num lock": "Num Lock",
	scrolllock: "Scroll Lock",
	"scroll lock": "Scroll Lock",
	pause: "Pause",
	menu: "Menu",
	contextmenu: "Menu",
	fn: "fn",
	arrowleft: "←",
	arrowright: "→",
	arrowup: "↑",
	arrowdown: "↓",
	enter: "Enter",
	return: "Return",
	escape: "Esc",
	esc: "Esc",
	home: "Home",
	end: "End",
	space: "Space",
	tab: "Tab",
	backspace: "Backspace",
	delete: "Delete",
	plus: "+",
	control: "Ctrl",
	ctrl: "Ctrl",
	alt: "Alt",
	meta: "⌘",
	left: "←",
	right: "→",
	up: "↑",
	down: "↓",
};
export function shortcutKeys(content: string) {
	return content
		.slice(0, 80)
		.trim()
		.replace(/(^|\+\s*)\+$/, "$1plus")
		.split("+")
		.map((k) => k.trim())
		.filter(Boolean)
		.slice(0, 6)
		.map((key) =>
			Object.keys(symbols).includes(key.toLowerCase())
				? symbols[key.toLowerCase()]
				: key.length === 1
					? key.toUpperCase()
					: key,
		);
}
export function buildShortcutBlocks(
	markers: ShortcutMarker[],
	clips: ClipRegion[],
	durationMs: number,
	existing: AnnotationRegion[],
) {
	const spans = existing
		.filter((a) => a.type === "shortcut")
		.sort((a, b) => a.startMs - b.startMs);
	const track = clips.length
		? clips
		: [{ id: "source", startMs: 0, endMs: durationMs, speed: 1 }];
	const times = track
		.flatMap((clip) => {
			const from = getClipSourceStartMs(clip),
				to = getClipSourceEndMs(clip);
			return markers
				.filter((m) => m.timeMs >= from && m.timeMs < to)
				.map((m) => ({
					startMs: Math.round(clip.startMs + (m.timeMs - from) / clip.speed),
					limit: clip.endMs,
					content: shortcutLabel(m),
				}));
		})
		.sort((a, b) => a.startMs - b.startMs);
	let index = 0;
	return times.flatMap(({ startMs, limit, content }, i) => {
		while (index < spans.length && spans[index].endMs <= startMs) index++;
		const endMs = Math.min(
			startMs + 1000,
			limit,
			times[i + 1]?.startMs ?? Infinity,
			spans[index]?.startMs ?? Infinity,
		);
		return endMs > startMs
			? [{ startMs, endMs, content, type: "shortcut" as const, ...shortcutBounds }]
			: [];
	});
}
