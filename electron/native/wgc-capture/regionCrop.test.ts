import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it.skipIf(process.platform === "win32")(
	"region crop clamps to the capture content and floors to even dimensions",
	() => {
		const directory = mkdtempSync(join(tmpdir(), "recordly-region-crop-"));
		try {
			const file = join(directory, "test.cpp");
			const binary = join(directory, "test");
			writeFileSync(
				file,
				`#include "region_crop.h"
#include <cassert>
#include <iostream>

int main() {
    RegionCrop crop{};

    // A full-display region falls back to the whole even content size.
    assert(planRegionCrop(1920, 1080, 0, 0, 1920, 1080, crop));
    assert(crop.x == 0 && crop.y == 0 && crop.width == 1920 && crop.height == 1080);
    assert(planRegionCrop(1921, 1081, 0, 0, 0, 0, crop));
    assert(crop.width == 1920 && crop.height == 1080);

    // Interior regions pass through unchanged.
    assert(planRegionCrop(1920, 1080, 100, 200, 640, 360, crop));
    assert(crop.x == 100 && crop.y == 200 && crop.width == 640 && crop.height == 360);

    // Regions that run past the right or bottom edge are clamped, then floored.
    assert(planRegionCrop(1920, 1080, 1500, 900, 640, 360, crop));
    assert(crop.x == 1500 && crop.y == 900 && crop.width == 420 && crop.height == 180);
    assert(planRegionCrop(1920, 1080, 1000, 500, 2000, 2000, crop));
    assert(crop.width == 920 && crop.height == 580);

    // Negative origins intersect with the top-left corner: the width shrinks
    // by the off-display part instead of moving the rectangle inside.
    assert(planRegionCrop(1920, 1080, -50, -50, 640, 360, crop));
    assert(crop.x == 0 && crop.y == 0 && crop.width == 590 && crop.height == 310);

    // An area wholly outside the left or top edge leaves nothing usable.
    assert(!planRegionCrop(1920, 1080, -800, 100, 640, 360, crop));
    assert(!planRegionCrop(1920, 1080, 100, -800, 640, 360, crop));

    // Odd origins and sizes floor onto even pixel boundaries.
    assert(planRegionCrop(1920, 1080, 101, 101, 641, 361, crop));
    assert(crop.x == 101 && crop.y == 101 && crop.width == 640 && crop.height == 360);

    // A region entirely outside the content leaves nothing usable.
    assert(!planRegionCrop(1920, 1080, 1920, 0, 640, 360, crop));
    assert(!planRegionCrop(1920, 1080, 0, 1080, 640, 360, crop));
    assert(!planRegionCrop(1920, 1080, 4000, 4000, 640, 360, crop));

    // Clamping down to a single pixel column or row is rejected.
    assert(!planRegionCrop(1920, 1080, 1919, 500, 640, 360, crop));
    assert(!planRegionCrop(1920, 1080, 500, 1079, 640, 360, crop));

    // Tiny content can never host a capture region.
    assert(!planRegionCrop(1, 1, 0, 0, 1, 1, crop));
    assert(!planRegionCrop(0, 0, 0, 0, 100, 100, crop));

    std::cout << "region crop planning passed\\n";
}
`,
			);
			const compilation = spawnSync(
				"c++",
				[
					"-std=c++17",
					"-Wall",
					"-Wextra",
					"-Werror",
					"-I",
					fileURLToPath(new URL("./src", import.meta.url)),
					file,
					"-o",
					binary,
				],
				{ encoding: "utf8", timeout: 30_000 },
			);
			expect(compilation.status, compilation.stderr).toBe(0);
			const result = spawnSync(binary, [], {
				encoding: "utf8",
				timeout: 10_000,
			});
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toContain("region crop planning passed");
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	},
	45_000,
);
