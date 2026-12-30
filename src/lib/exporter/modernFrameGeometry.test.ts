import { Graphics } from "pixi.js";
import { expect, it, vi } from "vitest";
import { FrameGeometry } from "./modernFrameGeometry";

it.each([
	"iphone-black",
	"none",
] as const)("casts the %s shadow around the visible body of a cropped portrait recording", (deviceFrame) => {
	const updateVideoShadowLayout = vi.fn();
	const geometry = new FrameGeometry({
		config: {
			width: 1080,
			height: 920,
			videoWidth: 1206,
			videoHeight: 2622,
			deviceFrame,
			cropRegion: { x: 0, y: 0.2, width: 1, height: 0.1 },
		},
		scene: {
			app: {},
			videoSprite: { scale: { set: vi.fn() }, position: { set: vi.fn() } },
			videoMaskGraphics: new Graphics(),
		},
		shadows: { updateVideoShadowLayout },
	} as unknown as ConstructorParameters<typeof FrameGeometry>[0]);
	geometry.updateLayout();
	const crop = geometry.layoutCache!.maskRect;
	const [shadow] = updateVideoShadowLayout.mock.calls[0];
	if (deviceFrame === "none") {
		expect(shadow).toEqual({
			maskX: crop.x,
			maskY: crop.y,
			maskWidth: crop.width,
			maskHeight: crop.height,
			maskRadius: 0,
		});
	} else {
		expect(shadow.maskWidth).toBeCloseTo(432);
		expect(shadow.maskHeight).toBeCloseTo(904);
		expect(shadow.maskX).toBeCloseTo(324);
		expect(shadow.maskY).toBeCloseTo(8);
		expect(shadow.maskRadius).toBeCloseTo(79);
		expect(crop.height).toBeLessThan(100);
	}
});
