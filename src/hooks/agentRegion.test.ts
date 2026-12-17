import { afterEach, expect, it } from "vitest";
import {
	agentRegion,
	clearAgentRegion,
	cropDisplayTrack,
	prepareAgentRegion,
	regionPixels,
} from "./agentRegion";

const region = { x: 0.11, y: 0.31, width: 0.72, height: 0.52 };
afterEach(clearAgentRegion);
it("keeps fractional crop boundaries inside the selected display", () => {
	prepareAgentRegion("screen:5", region);
	const { x, y, w, h } = regionPixels(agentRegion("screen:5")!, 1365, 767);
	expect(x).toBeGreaterThanOrEqual(region.x * 1365);
	expect(y).toBeGreaterThanOrEqual(region.y * 767);
	expect(x + w).toBeLessThanOrEqual((region.x + region.width) * 1365);
	expect(y + h).toBeLessThanOrEqual((region.y + region.height) * 767);
	expect((w % 2) + (h % 2)).toBe(0);
	expect(() => agentRegion("screen:6")).toThrow();
	clearAgentRegion();
	expect(agentRegion("screen:5")).toBeUndefined();
});
it("rejects windows, invalid areas and unknown portal surfaces", async () => {
	expect(() => prepareAgentRegion("window:1", region)).toThrow();
	for (const width of [-1, 0, 1, NaN])
		expect(() => prepareAgentRegion("screen:1", { ...region, width })).toThrow();
	await expect(
		cropDisplayTrack(
			{ getSettings: () => ({ displaySurface: "window" }) } as MediaStreamTrack,
			region,
			true,
		),
	).rejects.toThrow(/monitor/);
});
