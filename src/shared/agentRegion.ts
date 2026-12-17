export type Region = { x: number; y: number; width: number; height: number };
export function assertRegion(
	sourceId: string | undefined,
	value: unknown,
): asserts value is Region {
	const region = value as Region;
	if (
		!region ||
		!sourceId?.startsWith("screen:") ||
		![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
		region.x < 0 ||
		region.y < 0 ||
		region.width <= 0 ||
		region.height <= 0 ||
		region.x + region.width > 1 ||
		region.y + region.height > 1
	)
		throw Error("Select a valid region inside a display.");
}
