import { expect, it } from "vitest";
import type { AnnotationRegion } from "../types";

import {
	type AnnotationEdit,
	appendOverlays,
	applyAnnotationCommand,
	createAnnotation,
	readAnnotations,
} from "./model";
import { reduceAnnotations } from "./useAnnotationState";

function change(region: AnnotationRegion, edit: AnnotationEdit) {
	return applyAnnotationCommand([region], { op: "edit", id: region.id, edit })[0];
}
it("preserves the drawing clock through trims, reopening and moves", () => {
	const original = createAnnotation({ id: "d", type: "drawing", startMs: 1000, endMs: 5000 });
	const trimmed = change(original, { op: "span", start: 3000, end: 5000 });
	const reopened = readAnnotations(JSON.parse(JSON.stringify([trimmed])))[0];
	expect(reopened.drawingOffsetMs).toBe(2000);
	const moved = change(reopened, { op: "span", start: 4000, end: 6000 });
	expect(moved.drawingOffsetMs).toBe(2000);
	expect(change(moved, { op: "span", start: 2000, end: 6000 }).drawingOffsetMs).toBe(0);
});
it("preserves legacy and deliberately empty text across type switches and reopening", () => {
	let r = createAnnotation({ id: "a", content: "legacy" });
	const switchTo = (type: AnnotationRegion["type"]) =>
		change(r, { op: "type", type, placeholder: "placeholder" });
	r = switchTo("image");
	r = change(r, { op: "content", content: "data:image/png;base64,xyz" });
	expect(JSON.stringify(r).match(/data:image/g)).toHaveLength(1);
	r = readAnnotations(JSON.parse(JSON.stringify([r])))[0];
	r = switchTo("text");
	expect(r.content).toBe("legacy");
	r = change(r, { op: "content", content: "" });
	r = switchTo("figure");
	r = switchTo("text");
	expect(r.content).toBe("");
	r = switchTo("image");
	expect(r.content).toBe("data:image/png;base64,xyz");
});
it("keeps a late image upload out of the current text", () => {
	const r = change(createAnnotation({ id: "a", content: "title" }), {
		op: "content",
		content: "image",
		target: "image",
	});
	expect(r).toMatchObject({ content: "title", imageContent: "image" });
});
it("preserves valid IDs while repairing duplicate project entries deterministically", () => {
	const regions = readAnnotations([{ id: "a" }, { id: "a" }, { id: "annotation-1" }]);
	expect(regions.map((r) => r.id)).toEqual(["a", "annotation-2", "annotation-1"]);
	expect(readAnnotations(regions)).toEqual(regions);
	expect(() => appendOverlays(regions, [regions[0]], 2000)).toThrow();
});
it("edits bounds in one step, keeps siblings stable, and clears a removed selection", () => {
	const a = createAnnotation({ id: "a" }),
		b = createAnnotation({ id: "b" });
	const bounds = { position: { x: -7, y: 14 }, size: { width: 90, height: 120 } };
	const next = reduceAnnotations(
		{ regions: [a, b], selected: "a" },
		{ op: "edit", id: "a", edit: { op: "bounds", bounds } },
	);
	expect(next.regions[0]).toMatchObject(bounds);
	expect(next.regions[1]).toBe(b);
	expect(reduceAnnotations(next, { op: "delete", id: "a" })).toEqual({
		regions: [b],
		selected: null,
	});
	expect(
		reduceAnnotations(next, { op: "edit", id: "a", edit: { op: "span", start: 22, end: 0 } }),
	).toBe(next);
});
it("strips motion when a graphic becomes a mask", () => {
	const r = createAnnotation({
		id: "a",
		motion: {
			anchor: "overlay",
			trigger: "start",
			easing: "linear",
			keys: [0, 100].map((atMs) => ({
				atMs,
				dx: 0,
				dy: 0,
				scale: 1,
				opacity: 1,
				rotation: 0,
			})),
		},
	});
	expect(r.motion).toBeDefined();
	const mask = change(r, { op: "type", type: "blur", placeholder: "" });
	expect(mask.motion).toBeUndefined();
	expect(change(mask, { op: "motion", motion: r.motion })).toBe(mask);
});

it("clears all masks in one action without changing other annotations", () => {
	const title = createAnnotation({ id: "title", type: "text" });
	const graphic = createAnnotation({ id: "graphic", type: "figure" });
	const masks = ["face", "email"].map((id) => createAnnotation({ id, type: "blur" }));
	const next = reduceAnnotations(
		{ regions: [title, ...masks, graphic], selected: "face" },
		{ op: "clear-masks" },
	);
	expect(next.regions).toEqual([title, graphic]);
	expect(next.selected).toBeNull();
	expect(reduceAnnotations(next, { op: "clear-masks" })).toBe(next);
});
