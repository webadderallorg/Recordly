import { expect, it } from "vitest";
import { SHORTCUT_ROW_ID } from "../timeline/core/constants";
import { buildTimelineItems, resolveDropRowId } from "../timeline/model/timelineModel";
import { applyAnnotationCommand, createAnnotation, readAnnotations } from "./model";
import { buildShortcutBlocks, shortcutKeys } from "./shortcuts";

const markers = [
	{ timeMs: 250, primary: "Ctrl", command: "copy" },
	{ timeMs: 1400, primary: "Cmd", command: "palette" },
	{ timeMs: 1800, primary: "Cmd", command: "paste" },
] as const;
it("omits trimmed commands, follows clip speed, caps consecutive blocks and avoids duplicate imports", () => {
	const clips = [{ id: "c", startMs: 300, endMs: 1000, sourceStartMs: 1000, speed: 2 }];
	const blocks = buildShortcutBlocks([...markers], clips, 1000, []);
	expect(blocks.map((b) => [b.startMs, b.endMs, b.content])).toEqual([
		[500, 700, "Cmd+Shift+P"],
		[700, 1000, "Cmd+V"],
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
	expect(readAnnotations([manual])[0].shortcutStyle).toBe("flat");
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
