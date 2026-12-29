import { describe, expect, it } from "vitest";
import { annotationGeometry } from "./geometry";

describe("annotation gestures in a zoomed and padded scene", () => {
	const region = { position: { x: 5, y: 10 }, size: { width: 30, height: 40 } };
	const geometry = annotationGeometry(
		region,
		{ x: 40, y: 30, width: 800, height: 400 },
		{ scale: 2, x: -80, y: -60 },
		{ x: 15, y: 20 },
	);
	it("projects motion without baking it into the authored drag", () => {
		expect(geometry.frame).toEqual({ x: 240, y: 160, width: 480, height: 320 });
		expect(geometry.move(32, -8)).toEqual({ x: 7, y: 9 });
	});
	it.each([
		["topLeft", 3, 6],
		["bottomLeft", 3, 10],
		["topRight", 5, 6],
		["bottomRight", 5, 10],
	] as const)("keeps the opposite corner fixed for %s", (corner, x, y) => {
		expect(geometry.resize(corner, { width: 32, height: 32 })).toEqual({
			position: { x, y },
			size: { width: 32, height: 44 },
		});
	});
	it("anchors the opposite corner even at minimum size", () => {
		expect(geometry.resize("topLeft", { width: -999, height: -999 })).toEqual({
			position: { x: 34, y: 49 },
			size: { width: 1, height: 1 },
		});
	});
});

it("removes camera shear from screen movement before writing authored coordinates", () => {
	const geometry = annotationGeometry(
		{ position: { x: 5, y: 10 }, size: { width: 30, height: 40 } },
		{ x: 0, y: 0, width: 100, height: 100 },
		{ scale: 1, x: 0, y: 0, tilt: [1, 0, 0.5, 1, -25, 0] },
	);
	expect(geometry.move(5, 10)).toEqual({ x: 5, y: 20 });
	expect(geometry.resize("topLeft", { width: 5, height: 10 })).toEqual({
		position: { x: 5, y: 0 },
		size: { width: 30, height: 50 },
	});
});
