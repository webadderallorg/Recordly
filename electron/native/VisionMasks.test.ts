import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "darwin")(
	"counts changed pixels across rows, ignoring channel count and row padding",
	() => {
		const source = readFileSync(new URL("./VisionMasks.swift", import.meta.url), "utf8");
		const snapshot = source.slice(
			source.indexOf("struct Snapshot {"),
			source.indexOf("struct PreviousFrame"),
		);
		const result = spawnSync("swift", ["-"], {
			encoding: "utf8",
			timeout: 60000,
			input: `import Foundation
import CoreGraphics
${snapshot}
func frame(_ changes: Int, padding: UInt8 = 0) -> Snapshot {
    var bytes = [UInt8](repeating: 0, count: 64 * 12)
    for y in 0..<12 {
        bytes[y * 64 + 63] = padding
        if y < changes {
            for channel in 0..<4 { bytes[y * 64 + 4 * y + channel] = 255 }
        }
    }
    let provider = CGDataProvider(data: Data(bytes) as CFData)!
    let image = CGImage(width: 12, height: 12, bitsPerComponent: 8, bitsPerPixel: 32,
                        bytesPerRow: 64, space: CGColorSpaceCreateDeviceRGB(),
                        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    return Snapshot(image)!
}
let base = frame(0)
for count in 0...12 {
    precondition(frame(count, padding: 255).canReuse(base) == (count < 10))
}
`,
		});
		expect(result.status, result.stderr).toBe(0);
	},
	65000,
);
