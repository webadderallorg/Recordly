import { expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import { appendSequenceCursor } from "./sequenceCursor";

it("retimes shortcut markers without using their placeholder cursor positions", () => {
	const output: CursorTelemetryPoint[] = [];
	const size = { width: 800, height: 600 };
	const marker = {
		cx: 0.5,
		cy: 0.5,
		shortcut: { command: "CapsLockOn", primary: "None" },
	} as const;
	const pointer = { cx: 0.25, cy: 0.75 };
	appendSequenceCursor(
		output,
		[
			{ ...marker, timeMs: 1 },
			{ ...pointer, timeMs: 5 },
			{ ...marker, timeMs: 9 },
		],
		size,
		size,
		100,
		110,
	);
	expect(output).toContainEqual({ ...pointer, timeMs: 100, cursorVisible: true });
	expect(output[output.length - 1]).toEqual({ ...pointer, timeMs: 110, cursorVisible: false });
	expect(output.filter((p) => p.shortcut).map((p) => p.timeMs)).toEqual([101, 109]);
});
