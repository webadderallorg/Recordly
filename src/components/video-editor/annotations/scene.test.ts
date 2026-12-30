import { describe, expect, it } from "vitest";
import { type AnnotationRegion, DEFAULT_ANNOTATION_STYLE } from "../types";
import {
	activeMasks,
	annotationRect,
	authoredBounds,
	evaluateScene,
	nudgeProjectedMaskAxis,
} from "./scene";

const layer: AnnotationRegion = {
	id: "title",
	type: "text",
	content: "Hello",
	startMs: 100,
	endMs: 300,
	zIndex: 2,
	style: DEFAULT_ANNOTATION_STYLE,
	position: { x: 20, y: 10 },
	size: { width: 40, height: 50 },
	motion: {
		anchor: "overlay",
		trigger: "start",
		easing: "linear",
		keys: [
			{ atMs: 0, dx: 0, dy: 0, scale: 1, rotation: 0, opacity: 1 },
			{ atMs: 200, dx: 20, dy: 10, scale: 2, rotation: 90, opacity: 0 },
		],
	},
};
const mask: AnnotationRegion = { ...layer, id: "mask", type: "blur", zIndex: 1 };

describe("annotation scene", () => {
	it("uses stable layer ordering without changing timeline order, including at cuts", () => {
		const regions = Object.freeze([layer, mask, { ...layer, id: "other", startMs: 300 }]);
		expect(
			evaluateScene(regions, { timeMs: 300 }).map(({ annotation }) => annotation.id),
		).toEqual(["mask", "title", "other"]);
		expect(activeMasks(regions, 300)).toEqual([mask]);
		expect(activeMasks(regions, 301)).toEqual([]);
	});
	it("keeps disabled spotlights out of the hit area unless selected for editing", () => {
		const spotlight: AnnotationRegion = {
			...mask,
			type: "spotlight",
			id: "light",
			zIndex: 3,
			disabled: true,
		};
		const scene = [layer, spotlight];
		const visible = (selectedId?: string) =>
			evaluateScene(scene, { timeMs: 200 }, selectedId).map(
				({ annotation }) => annotation.id,
			);
		expect(visible()).toEqual(["title"]);
		expect(visible("light")).toEqual(["title", "light"]);
		expect(visible("title")).toEqual(["title"]);
	});
	it("moves artwork within the recording and keeps the mask pinned", () => {
		const [privacy, art] = evaluateScene([layer, mask], { timeMs: 200 });
		const bounds = { x: 10, y: 50, width: 200, height: 400 };
		expect(art.pose).toMatchObject({ scale: 1.5, rotation: 45, opacity: 0.5 });
		expect(annotationRect(layer, bounds, art.pose)).toEqual({
			x: 70,
			y: 110,
			width: 80,
			height: 200,
		});
		expect(annotationRect(mask, bounds, privacy.pose)).toEqual({
			x: 50,
			y: 90,
			width: 80,
			height: 200,
		});
	});

	it("samples a retimed mask identically for source and overlay", () => {
		const region: AnnotationRegion = {
			...mask,
			maskTrack: {
				offsetMs: 50,
				rate: 2,
				keys: [
					{ atMs: 0, dx: 0, dy: 0, width: 1, height: 1 },
					{ atMs: 250, dx: 10, dy: 15, width: 0.5, height: 1.5 },
				],
			},
		};
		const [privacy] = activeMasks([region], 200);
		expect(privacy).toMatchObject({
			position: { x: 30, y: 25 },
			size: { width: 20, height: 75 },
		});
		expect(evaluateScene([region], { timeMs: 200, cursorTimeMs: 0 })[0].annotation).toEqual(
			privacy,
		);
		const edit = { position: { x: 35, y: 28 }, size: { width: 30, height: 90 } };
		const changed = { ...region, ...authoredBounds(region, privacy, edit) };
		expect(activeMasks([changed], 200)[0]).toMatchObject(edit);
		expect(changed.position).toEqual({ x: 25, y: 13 });
		expect(region.position.x).toBe(20);
	});

	it("projects an approved mask into a new crop and writes edits in the original coordinates", () => {
		const scanCrop = { x: 0.125, y: 0.25, width: 0.75, height: 0.5 };
		const crop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
		const area = {
			startMs: 0,
			endMs: 200,
			position: { x: 25, y: 20 },
			size: { width: 25, height: 20 },
			maskTrack: {
				offsetMs: 0,
				rate: 1,
				keys: [
					{ atMs: 0, dx: 0, dy: 0, width: 1, height: 1 },
					{ atMs: 100, dx: 12.5, dy: 0, width: 0.5, height: 1 },
				],
			},
		};
		const region = { ...mask, maskGroup: { offsetMs: 0, rate: 1, scanCrop, areas: [area] } };
		const [layer] = evaluateScene([region], { timeMs: 200, crop });
		const [sampled] = activeMasks([region], 200);
		expect(annotationRect(layer.annotation, crop)).toEqual(annotationRect(sampled, scanCrop));
		const edit = { position: { x: 50, y: 20 }, size: { width: 37.5, height: 20 } };
		const edited = authoredBounds(layer.base, layer.annotation, edit, crop);
		expect(edited.position.x).toBeCloseTo(37.5);
		expect(edited.size.width).toBeCloseTo(50);
		expect(
			evaluateScene([region], { timeMs: 200, crop: { ...crop, x: 0.75, width: 0.25 } }),
		).toEqual([]);
	});

	it("nudges partially cropped masks without snapping them or hiding the last visible strip", () => {
		expect(nudgeProjectedMaskAxis(-50, 66, -1)).toBe(-51);
		expect(nudgeProjectedMaskAxis(-50, 66, 1)).toBe(-49);
		expect(nudgeProjectedMaskAxis(-50, 66, 0)).toBe(-50);
		expect(nudgeProjectedMaskAxis(-64, 66, -5)).toBe(-65);
	});
});
