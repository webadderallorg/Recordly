import { expect, it } from "vitest";
import { SHORTCUT_ROW_ID } from "../timeline/core/constants";
import { buildTimelineItems, resolveDropRowId } from "../timeline/model/timelineModel";
import { applyAnnotationCommand, createAnnotation, readAnnotations } from "./model";
import { annotationPose } from "./scene";
import {
	buildShortcutBlocks,
	shortcutBlurPx,
	shortcutKeys,
	shortcutKeysMotion,
	upgradeShortcutDefaults,
} from "./shortcuts";

const markers = [
	{ timeMs: 250, primary: "Ctrl", command: "copy" },
	{ timeMs: 1400, primary: "Cmd", command: "palette" },
	{ timeMs: 1800, primary: "Cmd", command: "paste" },
] as const;
it("omits trimmed commands, follows clip speed, caps consecutive blocks and avoids duplicate imports", () => {
	const clips = [{ id: "c", startMs: 300, endMs: 1000, sourceStartMs: 1000, speed: 2 }];
	const blocks = buildShortcutBlocks([...markers], clips, 1000, []);
	expect(blocks.map((b) => [b.startMs, b.endMs, b.content])).toEqual([
		[350, 600, "Cmd+Shift+P"],
		[600, 1000, "Cmd+V"],
	]);
	expect(
		buildShortcutBlocks(
			[...markers],
			clips,
			1000,
			blocks.map((block, i) => createAnnotation({ ...block, id: String(i) })),
		),
	).toEqual([]);
});
it("keeps custom keycaps editable in a separate row after saving and loading", () => {
	const a = createAnnotation({ type: "shortcut", id: "a", content: "Ctrl+C" });
	const edited = applyAnnotationCommand([a], {
		op: "edit",
		id: "a",
		edit: { op: "shortcutStyle", style: "raised" },
	});
	const restored = readAnnotations(JSON.parse(JSON.stringify(edited)));
	expect(restored[0]).toMatchObject({ content: "Ctrl+C", shortcutStyle: "raised" });
	const items = buildTimelineItems({
		annotationRegions: restored,
		audioRegions: [],
		zoomRegions: [],
		clipRegions: [],
	});
	expect(items[0]).toMatchObject({ label: "Ctrl + C", rowId: SHORTCUT_ROW_ID });
	expect(resolveDropRowId("a", "row-annotation-1", items)).toBe(SHORTCUT_ROW_ID);
	expect(shortcutKeys("Cmd+Shift+P")).toEqual(["⌘", "⇧", "P"]);
});

it("keeps the keyboard style and recognises a manually labelled Caps Lock key", () => {
	const block = createAnnotation({
		id: "caps",
		type: "shortcut",
		content: "Caps Lock+Cmd+X",
		shortcutStyle: "keyboard",
	});
	const [loaded] = readAnnotations(JSON.parse(JSON.stringify([block])));
	expect(loaded.shortcutStyle).toBe("keyboard");
	expect(shortcutKeys(loaded.content)).toEqual(["⇪", "⌘", "X"]);
});

it("defaults new manual and imported blocks to Keyboard and keeps existing choices", () => {
	const manual = { id: "manual", type: "shortcut" as const, content: "Cmd+C" };
	expect(createAnnotation(manual).shortcutStyle).toBe("keyboard");
	const [first] = buildShortcutBlocks([...markers], [], 3000, []);
	expect(createAnnotation({ ...first, id: "imported" }).shortcutStyle).toBe("keyboard");
	expect(readAnnotations([manual])[0].shortcutStyle).toBe("keyboard");
	for (const shortcutStyle of ["flat", "raised", "keyboard"] as const) {
		const saved = createAnnotation({ ...manual, shortcutStyle });
		expect(readAnnotations([saved])[0].shortcutStyle).toBe(shortcutStyle);
	}
	expect(shortcutKeys("+")).toEqual(["+"]);
	expect(shortcutKeys("Ctrl++")).toEqual(["Ctrl", "+"]);
	expect(shortcutKeys("Win+Shift+ArrowLeft")).toEqual(["Win", "⇧", "←"]);
});

it("keeps Windows shortcuts portable across hosts", () => {
	expect(shortcutKeys("Windows Key+Shift+PrintScreen")).toEqual(["Win", "⇧", "PrtSc"]);
	expect(shortcutKeys("ctrl+alt+del")).toEqual(["Ctrl", "Alt", "Delete"]);
	expect(shortcutKeys("AltGr+Page Down")).toEqual(["AltGr", "PgDn"]);
});

it("imports navigation as single keycaps without Cmd or Ctrl", () => {
	const blocks = buildShortcutBlocks(
		[
			{ command: "Escape", primary: "None", timeMs: 100 },
			{ command: "Return", primary: "None", timeMs: 500 },
			{ command: "ArrowLeft", primary: "None", timeMs: 800 },
		],
		[],
		2000,
		[],
	);
	expect(blocks.map((b) => shortcutKeys(b.content))).toEqual([["Esc"], ["Return"], ["←"]]);
});

it("reveals before a keystroke, presses on time, then releases after saving and loading", () => {
	const [block] = buildShortcutBlocks([...markers], [], 2000, []);
	const [saved] = readAnnotations(JSON.parse(JSON.stringify([{ ...block, id: "first" }])));
	const pose = (timeMs: number) => annotationPose(saved, { timeMs })!;
	expect(saved.startMs).toBe(100);
	expect(pose(100).opacity).toBe(0);
	expect(pose(130).opacity).toBeCloseTo(0.5);
	expect(shortcutBlurPx(pose(130).opacity, 100)).toBeGreaterThan(0);
	expect(shortcutBlurPx(pose(160).opacity, 100)).toBe(0);
	expect(pose(250).scale).toBeLessThan(pose(200).scale);
	expect(pose(250).y).toBeGreaterThan(pose(200).y);
	expect(pose(360).scale).toBe(1);
});
it("truncates the reveal at cuts and occupied blocks without delaying the press", () => {
	const clip = { id: "cut", startMs: 200, endMs: 2000, sourceStartMs: 200, speed: 1 };
	const occupied = createAnnotation({ id: "prior", type: "shortcut", startMs: 100, endMs: 225 });
	for (const prior of [[], [occupied]]) {
		const [block] = buildShortcutBlocks([...markers], [clip], 2000, prior);
		expect(block.startMs).toBe(prior.length ? 225 : 200);
		const region = createAnnotation({ ...block, id: "next" });
		expect(annotationPose(region, { timeMs: 250 })!.scale).toBeCloseTo(0.925);
	}
});

it("fades to blur over the final 120 ms even after changing a shortcut's end", () => {
	const [block] = buildShortcutBlocks([...markers], [], 2000, []);
	const saved = createAnnotation({ ...block, id: "fade", endMs: 1800 });
	const opacity = (timeMs: number) => annotationPose(saved, { timeMs })!.opacity;
	expect(opacity(1680)).toBe(1);
	expect(opacity(1710)).toBeCloseTo(0.84375);
	expect(opacity(1740)).toBeCloseTo(0.5);
	expect(shortcutBlurPx(opacity(1740), 100)).toBeCloseTo(6.84);
	expect(opacity(1800)).toBe(0);
	expect(opacity(250)).toBe(1);
});

it("keeps closely spaced presses sharp while shortening their exits", () => {
	const blocks = buildShortcutBlocks(
		[...markers],
		[{ id: "c", startMs: 300, endMs: 1000, sourceStartMs: 1000, speed: 2 }],
		1000,
		[],
	);
	const first = createAnnotation({ ...blocks[0], id: "quick" });
	expect(annotationPose(first, { timeMs: 500 })?.opacity).toBe(1);
	expect(annotationPose(first, { timeMs: 575 })?.opacity).toBeCloseTo(0.5);
	expect(annotationPose(first, { timeMs: 600 })?.opacity).toBe(0);
});

it("updates original shortcut blocks once, retaining style and the recorded press time", () => {
	const block = createAnnotation({
		id: "old",
		type: "shortcut",
		content: "Cmd+C",
		shortcutStyle: "raised",
		startMs: 600,
		endMs: 1600,
		position: { x: 2, y: 88 },
		size: { width: 26, height: 9 },
	});
	const upgraded = upgradeShortcutDefaults([block]);
	expect(upgraded[0]).toMatchObject({
		shortcutStyle: "raised",
		position: { x: 26, y: 68 },
		startMs: 450,
		motion: { preset: "shortcut" },
	});
	expect(annotationPose(upgraded[0], { timeMs: 600 })?.scale).toBeCloseTo(0.925);
	expect(upgradeShortcutDefaults(upgraded)).toBe(upgraded);
	expect(JSON.stringify(upgraded)).not.toContain('"keys":');
});
it("uses app timing for generated animation and preserves user keyframes and positioning", () => {
	const block = createAnnotation({
		id: "baked",
		type: "shortcut",
		position: { x: 11, y: 42 },
		motion: {
			anchor: "overlay",
			trigger: "start",
			easing: "smooth",
			keys: shortcutKeysMotion,
			offsetMs: 25,
			playbackRate: 2,
		},
	});
	const custom = createAnnotation({
		...block,
		id: "custom",
		motion: {
			anchor: "overlay",
			trigger: "start",
			easing: "smooth",
			keys: shortcutKeysMotion.map((k) => ({ ...k, dy: k.dy + 1 })),
		},
	});
	const [preset, untouched] = upgradeShortcutDefaults([block, custom]);
	expect(preset).toMatchObject({
		position: block.position,
		motion: { preset: "shortcut", offsetMs: 25, playbackRate: 2 },
	});
	expect(untouched).toBe(custom);
});

it("preserves recorded Caps Lock states even when the first toggle turns it off", () => {
	const blocks = buildShortcutBlocks(
		[
			{ timeMs: 300, command: "CapsLockOff", primary: "None" },
			{ timeMs: 700, command: "CapsLockOn", primary: "None" },
		],
		[],
		2000,
		[],
	);
	const saved = blocks.map((block, i) => createAnnotation({ ...block, id: String(i) }));
	const loaded = readAnnotations(JSON.parse(JSON.stringify(saved)));
	expect(loaded.map((region) => region.content)).toEqual(["Caps Lock Off", "Caps Lock On"]);
	expect(loaded.map((region) => shortcutKeys(region.content))).toEqual([["⇪ Off"], ["⇪ On"]]);
});

it("imports shortcuts on the held frame and after a freeze at clip speed", () => {
	const clip = {
		id: "held",
		startMs: 0,
		endMs: 3000,
		sourceStartMs: 1000,
		speed: 2,
		freezeFrames: [{ id: "h", offsetMs: 400, durationMs: 2000 }],
	};
	const blocks = buildShortcutBlocks([...markers], [clip], 3000, []);
	expect(blocks.map((b) => [b.startMs, b.endMs, b.content])).toEqual([
		[50, 1200, "Cmd+Shift+P"],
		[2250, 3000, "Cmd+V"],
	]);
	const trimmed = { ...clip, endMs: 2200 };
	expect(buildShortcutBlocks([...markers], [trimmed], 2200, [])).toEqual([blocks[0]]);
});
