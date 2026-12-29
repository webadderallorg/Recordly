import { describe, expect, it } from "vitest";
import { createFlight } from "./flight";

describe("skydive flight", () => {
	it("leaves from the Dock and lands exactly on the panel", () => {
		const dock = { left: 694, top: 900, width: 52, height: 52 };
		const panel = { left: 560, top: 560, width: 320, height: 48 };
		const flight = createFlight(dock, panel);
		expect(flight(0)).toMatchObject({ width: 52, height: 52, content: 0 });
		expect(flight(0).y).toBeCloseTo(926 - 584);
		let ms = 0;
		while (!flight(ms).done && ms < 3000) ms += 16;
		expect(ms).toBeLessThan(1300);
		const end = flight(ms);
		expect(Math.hypot(end.x, end.y)).toBeLessThan(0.5);
		expect(end.width).toBeCloseTo(panel.width, 0);
		expect(end.height).toBeCloseTo(panel.height, 0);
		expect(end).toMatchObject({ content: 1 });
	});
});
