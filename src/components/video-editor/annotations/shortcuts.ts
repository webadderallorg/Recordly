import { type ShortcutMarker, shortcutLabel } from "@/shared/recordingShortcuts";
import {
	type AnnotationRegion,
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
	terminalHoldSourceMs,
} from "../types";
import { cursorFadeProgress, getCursorIdleBlurPx } from "../videoPlayback/cursorIdleVisibility";

export const shortcutBounds = { position: { x: 26, y: 68 }, size: { width: 48, height: 20 } };
const symbols: Record<string, string> = {
	capslock: "⇪",
	"caps lock": "⇪",
	"caps lock on": "⇪ On",
	"caps lock off": "⇪ Off",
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
const leadMs = 150;
const fadeOutMs = 120;
const key = (atMs: number, scale: number, dy: number, opacity = 1) => ({
	atMs,
	scale,
	dy,
	opacity,
	dx: 0,
	rotation: 0,
});
export const shortcutKeysMotion = [
	key(0, 0.94, 0.85, 0),
	key(60, 1, 0),
	key(leadMs - 40, 1, 0),
	key(leadMs, 0.925, 0.85),
	key(leadMs + 25, 0.925, 0.85),
	key(leadMs + 110, 1, 0),
];
export function shortcutPlacement(pressMs: number, earliestMs: number) {
	const startMs = Math.max(pressMs - leadMs, Math.ceil(earliestMs));
	const motion = {
		preset: "shortcut",
		anchor: "overlay",
		trigger: "start",
		offsetMs: leadMs - (pressMs - startMs),
	} as const;
	return { startMs, placement: { ...shortcutBounds, motion } };
}

// Older projects baked one of these two built-in sequences into every block.
// Match all transforms so a hand-edited animation stays custom.
const legacyPress = [
	key(0, 0.94, 0.85, 0),
	key(100, 1, 0),
	key(150, 0.925, 0.85),
	key(186, 0.925, 0.85),
	key(315, 1, 0),
];
function bakedPress(motion: NonNullable<AnnotationRegion["motion"]>) {
	if (
		"preset" in motion ||
		motion.anchor !== "overlay" ||
		motion.trigger !== "start" ||
		motion.easing !== "smooth"
	)
		return false;
	return [legacyPress, shortcutKeysMotion].some(
		(keys) =>
			keys.length === motion.keys.length &&
			keys.every((k, i) => {
				const m = motion.keys[i];
				return (
					m.atMs === k.atMs &&
					m.dx === k.dx &&
					m.dy === k.dy &&
					m.scale === k.scale &&
					m.rotation === k.rotation &&
					m.opacity === k.opacity
				);
			}),
	);
}

export function upgradeShortcutDefaults(
	regions: AnnotationRegion[],
	clips: readonly ClipRegion[] = [],
) {
	const legacy = (r: AnnotationRegion) =>
		r.type === "shortcut" &&
		(r.motion
			? bakedPress(r.motion)
			: r.position.x === 2 &&
				r.position.y === 88 &&
				r.size.width === 26 &&
				r.size.height === 9);
	if (!regions.some(legacy)) return regions;
	const ordered = regions
		.filter((r) => r.type === "shortcut")
		.sort((a, b) => a.startMs - b.startMs);
	const updates = new Map<AnnotationRegion, AnnotationRegion>();
	let previousEnd = 0;
	for (const r of ordered) {
		if (legacy(r)) {
			const { motion } = r;

			const clip = clips.find((c) => c && r.startMs >= c.startMs && r.startMs < c.endMs);
			const { startMs, placement } = shortcutPlacement(
				r.startMs,
				Math.max(previousEnd, clip?.startMs ?? 0),
			);
			updates.set(r, {
				...r,
				...(!motion ? shortcutBounds : {}),
				startMs: motion ? r.startMs : Math.min(startMs, r.startMs),
				motion: motion
					? {
							...placement.motion,
							offsetMs: motion.offsetMs,
							playbackRate: motion.playbackRate,
						}
					: placement.motion,
			});
		}
		previousEnd = Math.max(previousEnd, r.endMs);
	}
	return regions.map((r) => updates.get(r) ?? r);
}

// Sample backwards from the edited end so a resize never leaves a blank tail.
export function shortcutExitOpacity(region: AnnotationRegion, timeMs: number) {
	const { startMs, endMs, motion } = region;
	const remaining = endMs - timeMs;
	if (remaining <= 0) return 0;
	if (remaining >= fadeOutMs) return 1;
	const lead = motion
		? Math.max(0, leadMs - (motion.offsetMs ?? 0)) / (motion.playbackRate ?? 1)
		: 0;
	const fadeMs = Math.min(fadeOutMs, (endMs - startMs - lead) / 2);
	return fadeMs > 0 ? cursorFadeProgress(remaining / fadeMs) : 1;
}

// The visible face occupies about 76% of the keyboard artwork height.
export function shortcutBlurPx(opacity: number, height: number) {
	return getCursorIdleBlurPx(opacity, height * 0.76);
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
			const from = getClipSourceStartMs(clip);
			const to = getClipSourceEndMs(clip);
			const heldEnd = terminalHoldSourceMs(clip);
			return markers
				.filter(
					(m) =>
						m.timeMs >= from &&
						(heldEnd === undefined ? m.timeMs < to : m.timeMs <= heldEnd),
				)
				.map((m) => ({
					earliest: clip.startMs,
					pressMs: Math.round(projectClipSourceTime(m.timeMs, clip)),
					limit: clip.endMs,
					content: shortcutLabel(m),
				}));
		})
		.sort((a, b) => a.pressMs - b.pressMs);
	let index = 0;
	let freeFrom = 0;
	const blocks: Array<
		Pick<AnnotationRegion, "startMs" | "endMs" | "content" | "position" | "size" | "motion"> & {
			type: "shortcut";
		}
	> = [];
	let previousPress = -Infinity;
	for (const { pressMs, earliest, limit, content } of times) {
		while (index < spans.length && spans[index].endMs <= pressMs) {
			freeFrom = Math.max(freeFrom, spans[index++].endMs);
		}
		const endMs = Math.min(pressMs + 1000, limit, spans[index]?.startMs ?? Infinity);
		if (endMs <= pressMs || pressMs === previousPress) continue;
		// Split tight gaps between the previous press and the next reveal.
		const { startMs, placement } = shortcutPlacement(
			pressMs,
			Math.max(earliest, freeFrom, (previousPress + pressMs) / 2),
		);
		const previous = blocks[blocks.length - 1];
		if (previous) previous.endMs = Math.min(previous.endMs, startMs);
		blocks.push({ startMs, endMs, content, type: "shortcut", ...placement });
		previousPress = pressMs;
	}
	return blocks;
}
