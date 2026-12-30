import { expect, it } from "vitest";
import { rippleRegions } from "../clipSequence";
import {
	createProjectData,
	normalizeProjectEditor,
	validateProjectData,
} from "../projectPersistence";
import { applyAnnotationCommand, createAnnotation } from "./model";
import { activeMask, activeMasks } from "./scene";
import { maskAtTime, trackedMask } from "./tracking";

const box = { x: 0.25, y: 0.4, width: 0.2, height: 0.1 };

it("keeps source motion through save, reopen, speed changes and trimming a mask", () => {
	const mask = createAnnotation({
		id: "tracked",
		type: "blur",
		startMs: 100,
		endMs: 600,
		...trackedMask(
			box,
			[
				{ ...box, timeMs: 2000 },
				{ ...box, y: 0.2, timeMs: 3000 },
			],
			2000,
			2,
		),
	});
	const project = createProjectData("scroll.mp4", { annotationRegions: [mask] });
	const reopened = normalizeProjectEditor(
		JSON.parse(JSON.stringify(project.editor)),
	).annotationRegions;
	expect(maskAtTime(reopened[0], 350).position.y).toBeCloseTo(30);
	const [trimmed] = applyAnnotationCommand(reopened, {
		op: "edit",
		id: mask.id,
		edit: { op: "span", start: 350, end: 600 },
	});
	expect(maskAtTime(trimmed, 350).position.y).toBeCloseTo(30);
	expect(maskAtTime(trimmed, 600).position.y).toBeCloseTo(20);
});

it("keeps grouped areas independently editable and aligned through reopen, trim and retime", () => {
	const motion = trackedMask(
		box,
		[
			{ ...box, timeMs: 0 },
			{ ...box, y: 0.2, timeMs: 400 },
		],
		0,
		1,
	);
	const mask = createAnnotation({
		id: "scan",
		type: "blur",
		startMs: 100,
		endMs: 800,
		maskGroup: {
			offsetMs: 0,
			rate: 1,
			areas: [
				{ ...motion, startMs: 0, endMs: 400 },
				{ ...motion, startMs: 200, endMs: 700, position: { x: 50, y: 20 } },
			],
		},
	});
	const project = createProjectData("scroll.mp4", { annotationRegions: [mask] });
	expect(project.version).toBe("4");
	const saved: unknown = JSON.parse(JSON.stringify(project));
	if (!validateProjectData(saved)) throw new Error("Saved group could not be reopened");
	const reopened = normalizeProjectEditor(saved.editor).annotationRegions;
	const edited = applyAnnotationCommand(reopened, {
		op: "edit",
		id: mask.id,
		edit: { op: "bounds", areaIndex: 1, bounds: { position: { x: 70, y: 20 } } },
	});
	expect(activeMasks(edited, 350).map((r) => r.position.x)).toEqual([25, 70]);
	const trimmed = applyAnnotationCommand(edited, {
		op: "edit",
		id: mask.id,
		edit: { op: "span", start: 300, end: 800 },
	});
	expect(activeMasks(trimmed, 250)).toHaveLength(0);
	const clip = { id: "clip", startMs: 0, endMs: 1000, speed: 1 };
	const retimed = rippleRegions(trimmed, [clip], [{ ...clip, endMs: 500, speed: 2 }]);
	expect(activeMasks(retimed, 175).map((r) => r.position)).toEqual(
		activeMasks(edited, 350).map((r) => r.position),
	);
	expect(activeMasks(retimed, 300).map((r) => r.position.x)).toEqual([70]);
});

it("keeps the last masked frame covered when a speed change rounds down the mask start", () => {
	const motion = trackedMask(box, [{ ...box, timeMs: 0 }], 0, 1);
	const mask = createAnnotation({
		id: "scan",
		type: "blur",
		startMs: 100,
		endMs: 600,
		maskGroup: { offsetMs: 0, rate: 1, areas: [{ ...motion, startMs: 0, endMs: 200 }] },
	});
	const clip = { id: "clip", startMs: 0, endMs: 900, speed: 1 };
	const retimed = rippleRegions([mask], [clip], [{ ...clip, endMs: 300, speed: 3 }]);
	expect(activeMasks(retimed, 33)).toHaveLength(0);
	expect(activeMasks(retimed, 34)).toHaveLength(1);
	expect(activeMasks(retimed, 100)).toHaveLength(1);
	expect(activeMasks(retimed, 101)).toHaveLength(0);
});

it("keeps inclusive area endpoints at fractional playback rates", () => {
	const motion = trackedMask(box, [{ ...box, timeMs: 0 }], 0, 1);
	const mask = createAnnotation({
		id: "scan",
		type: "blur",
		startMs: 1,
		endMs: 100,
		maskGroup: { offsetMs: 0, rate: 1, areas: [{ ...motion, startMs: 0, endMs: 21 }] },
	});
	const clip = { id: "clip", startMs: 0, endMs: 110, speed: 1 };
	const retimed = rippleRegions([mask], [clip], [{ ...clip, endMs: 100, speed: 1.1 }]);
	expect(activeMask(retimed[0], 20)).toBe(true);
	expect(activeMasks(retimed, 20)).toHaveLength(1);
	expect(activeMasks(retimed, 21)).toHaveLength(0);
});

it("freezes grouped redactions on the protected frame through save, trim and hold removal", () => {
	const motion = trackedMask(
		box,
		[
			{ ...box, timeMs: 0 },
			{ ...box, y: 0.2, timeMs: 2000 },
		],
		0,
		1,
	);
	const mask = createAnnotation({
		id: "scan",
		type: "blur",
		startMs: 3000,
		endMs: 5000,
		maskGroup: { offsetMs: 0, rate: 1, areas: [{ ...motion, startMs: 0, endMs: 2000 }] },
	});
	const clip = { id: "clip", startMs: 0, endMs: 6000, speed: 1 };
	const held = {
		...clip,
		endMs: 8000,
		freezeFrames: [{ id: "hold", offsetMs: 4000, durationMs: 2000 }],
	};
	const updated = rippleRegions([mask], [clip], [held]);
	const reopened = createAnnotation(JSON.parse(JSON.stringify(updated[0])));
	expect(activeMask(reopened, 5500)).toBe(true);
	expect(activeMasks([reopened], 5500)[0].position.y).toBeCloseTo(30);
	expect(activeMasks([reopened], 6500)[0].position.y).toBeCloseTo(25);
	const trimmed = applyAnnotationCommand([reopened], {
		op: "edit",
		id: mask.id,
		edit: { op: "span", start: 5200, end: 7000 },
	});
	expect(activeMasks(trimmed, 5500)[0].position.y).toBeCloseTo(30);
	const restored = rippleRegions([reopened], [held], [clip]);
	expect(activeMasks(restored, 4500)[0].position.y).toBeCloseTo(25);
});

it("preserves moved mask clocks on a no-op and updates them when a hold changes", () => {
	const hold = { id: "hold", offsetMs: 1000, durationMs: 2000 };
	const clip = { id: "clip", startMs: 0, endMs: 7000, speed: 1, freezeFrames: [hold] };
	const motion = trackedMask(box, [{ ...box, timeMs: 0 }], 0, 1);
	const mask = createAnnotation({
		id: "mask",
		type: "blur",
		startMs: 1000,
		endMs: 5500,
		maskGroup: {
			offsetMs: 0,
			rate: 1,
			holds: [{ startMs: 1000, endMs: 3000 }],
			areas: [{ ...motion, startMs: 750, endMs: 1250 }],
		},
	});
	const [unchanged] = rippleRegions([mask], [clip], [{ ...clip, freezeFrames: [{ ...hold }] }]);
	expect(activeMask(unchanged, 3500)).toBe(true);
	expect(unchanged.maskGroup).toEqual(mask.maskGroup);
	const [resized] = rippleRegions(
		[mask],
		[clip],
		[{ ...clip, endMs: 8000, freezeFrames: [{ ...hold, durationMs: 3000 }] }],
	);
	expect(resized.maskGroup?.holds).toEqual([{ startMs: 0, endMs: 3000 }]);
	expect(activeMask(resized, 5000)).toBe(true);
});
