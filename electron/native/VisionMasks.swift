import AVFoundation
import Foundation
import CryptoKit
import Vision

// All wire coordinates use a top-left origin within the visible crop.
struct Region: Codable, Equatable {
    let x, y, width, height: CGFloat

    var valid: Bool {
        x >= 0 && y >= 0 && width > 0 && height > 0 &&
            x + width <= 1.000001 && y + height <= 1.000001
    }

    init?(_ box: CGRect) {
        let clipped = box.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !clipped.isEmpty else { return nil }
        x = clipped.minX
        y = 1 - clipped.maxY
        width = clipped.width
        height = clipped.height
    }
}

struct ScanInput: Decodable {
    let path: String
    let startMs, endMs: Double
    let crop: Region
    let modes: Set<String>
}

struct Detection: Encodable {
    let kind: String
    let x, y, width, height: CGFloat
    let key: String?

    init(_ kind: String, _ region: Region, key: String? = nil) {
        self.kind = kind
        self.key = key
        (x, y, width, height) = (region.x, region.y, region.width, region.height)
    }
}

struct Frame: Encodable {
    let timeMs: Double
    let boxes: [Detection]
}

enum ScanError: Error { case invalid, tooManyDetections }

func detect(_ image: CGImage, modes: Set<String>, sensitive: NSRegularExpression) throws -> [Detection] {
    let handler = VNImageRequestHandler(cgImage: image)
    var boxes = [Detection]()
    var requests = [VNRequest]()
    let faces = VNDetectFaceRectanglesRequest()
    if modes.contains("faces") { requests.append(faces) }
    let text = VNRecognizeTextRequest()
    if modes.contains("text") || modes.contains("sensitive") {
        text.recognitionLevel = .fast
        text.usesLanguageCorrection = false
        requests.append(text)
    }
    if !requests.isEmpty { try handler.perform(requests) }
    for face in faces.results ?? [] {
        if let region = Region(face.boundingBox) { boxes.append(Detection("faces", region)) }
    }
    for line in text.results ?? [] {
        let candidates = line.topCandidates(3)
        // Mask a matching line in full. OCR substring bounds can miss edge characters.
        if !modes.contains("text") && !candidates.contains(where: {
            let value = $0.string
            return sensitive.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
        }) { continue }
        guard let region = Region(line.boundingBox) else { continue }
        // The renderer can associate lines across chunk boundaries without receiving
        // recognized text. This digest is an ephemeral matching hint, not a secret.
        let key = candidates.first.map {
            let normalized = $0.string.precomposedStringWithCanonicalMapping.lowercased()
                .filter { !$0.isWhitespace }
            return SHA256.hash(data: Data(normalized.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        boxes.append(Detection("text", region, key: key))
    }
    guard boxes.count <= 512 else { throw ScanError.tooManyDetections }
    return boxes
}

// Always compare with the frame sent to Vision, including across batch boundaries.
// Advancing this reference on a skipped frame would hide gradual changes.
struct Snapshot {
    let image: CGImage
    let bytes: CFData
    init?(_ image: CGImage) {
        guard image.decode == nil, image.colorSpace != nil,
              let data = image.dataProvider?.data,
              CFDataGetLength(data) >= image.bytesPerRow * image.height else { return nil }
        self.image = image
        bytes = data
    }

    func canReuse(_ other: Snapshot) -> Bool {
        let rhs = other.image
        guard image.width == rhs.width, image.height == rhs.height,
              image.bytesPerRow == rhs.bytesPerRow, image.bitsPerPixel == rhs.bitsPerPixel,
              image.bitsPerComponent == rhs.bitsPerComponent, image.bitmapInfo == rhs.bitmapInfo,
              image.renderingIntent == rhs.renderingIntent, image.colorSpace == rhs.colorSpace
        else { return false }
        if CFEqual(bytes, other.bytes) { return true }

        // Count pixels, not color channels. Ignore row padding and fall back to
        // recognition for unfamiliar layouts. Stop as soon as ten pixels differ.
        guard image.bitsPerPixel == 32, image.bitsPerComponent == 8,
              image.bytesPerRow >= image.width * 4,
              let lhs = CFDataGetBytePtr(bytes), let reference = CFDataGetBytePtr(other.bytes)
        else { return false }
        var changed = 0
        for row in 0..<image.height {
            let offset = row * image.bytesPerRow
            let a = UnsafeRawPointer(lhs + offset)
            let b = UnsafeRawPointer(reference + offset)
            if memcmp(a, b, image.width * 4) == 0 { continue }
            for x in 0..<image.width {
                if a.loadUnaligned(fromByteOffset: x * 4, as: UInt32.self) !=
                   b.loadUnaligned(fromByteOffset: x * 4, as: UInt32.self) {
                    changed += 1
                    if changed >= 10 { return false }
                }
            }
        }
        return true
    }
}

struct PreviousFrame {
    let snapshot: Snapshot
    let boxes: [Detection]
}

func scan(_ input: ScanInput, generator: AVAssetImageGenerator, duration: Double,
          sensitive: NSRegularExpression, nativeSize: CGSize?, previous: inout PreviousFrame?) async throws -> [Frame] {
    guard input.startMs >= 0, input.startMs < input.endMs, input.endMs - input.startMs <= 5000.001,
          duration.isFinite, duration > input.startMs, input.endMs <= duration + 1
    else { throw ScanError.invalid }
    let count = min(50, Int(ceil((input.endMs - input.startMs) / 100)))
    let times = (0..<count).map { step in
        let timeMs = input.startMs + Double(step) * 100
        return CMTime(seconds: min(timeMs, max(0, duration - 1)) / 1000, preferredTimescale: 60000)
    }
    var detections = [[Detection]?](repeating: nil, count: count)
    var sources = Array(times.indices)
    var lastSnapshot = previous?.snapshot
    var lastIndex: Int?
    let concurrency = 3
    try await withThrowingTaskGroup(of: (Int, [Detection]).self) { group in
        var pending = 0
        // Request nearby frames together for sequential decoding. Bound AVFoundation's
        // output queue separately from the number of in-flight Vision requests.
        for start in stride(from: 0, to: count, by: 8) {
            let batch = times[start..<min(start + 8, count)]
            for await result in generator.images(for: Array(batch)) {
                let requested = result.requestedTime
                guard let index = batch.firstIndex(of: requested) else { throw ScanError.invalid }
                let image = try result.image
                // A downscaled frame can hide a small change in the source.
                let fullSize = nativeSize.map { size in
                    (size.width == CGFloat(image.width) && size.height == CGFloat(image.height)) ||
                    (size.width == CGFloat(image.height) && size.height == CGFloat(image.width))
                } ?? false
                let snapshot = fullSize ? Snapshot(image) : nil
                if let snapshot, let lastSnapshot, snapshot.canReuse(lastSnapshot) {
                    if let lastIndex {
                        sources[index] = lastIndex
                    } else {
                        detections[index] = previous?.boxes
                        lastIndex = index
                    }
                    continue
                }
                lastSnapshot = snapshot
                lastIndex = index
                if pending == concurrency {
                    guard let (slot, boxes) = try await group.next() else { throw ScanError.invalid }
                    detections[slot] = boxes
                    pending -= 1
                }
                let w = CGFloat(image.width), h = CGFloat(image.height), crop = input.crop
                let rect = CGRect(x: crop.x*w, y: crop.y*h, width: crop.width*w, height: crop.height*h)
                guard let cropped = image.cropping(to: rect) else { throw ScanError.invalid }
                // Initialize Vision's models once before overlapping requests.
                if index == 0 && input.startMs == 0 {
                    detections[index] = try autoreleasepool {
                        try detect(cropped, modes: input.modes, sensitive: sensitive)
                    }
                    continue
                }
                group.addTask {
                    try autoreleasepool {
                        (index, try detect(cropped, modes: input.modes, sensitive: sensitive))
                    }
                }
                pending += 1
            }
        }
        for try await (slot, boxes) in group { detections[slot] = boxes }
    }
    // Vision can finish out of order. Tracking needs every sample in source order.
    let frames = try sources.enumerated().map { index, source in
        guard let boxes = detections[source] else { throw ScanError.invalid }
        return Frame(timeMs: input.startMs + Double(index) * 100, boxes: boxes)
    }
    if let lastSnapshot, let lastIndex {
        previous = PreviousFrame(snapshot: lastSnapshot, boxes: frames[lastIndex].boxes)
    } else {
        previous = nil
    }
    return frames
}

func nextBatch() throws -> ScanInput? {
    guard let line = readLine() else { return nil }
    return try JSONDecoder().decode(ScanInput.self, from: Data(line.utf8))
}

func run() async throws {
    guard let first = try nextBatch(), first.path.hasPrefix("/"), first.crop.valid,
          !first.modes.isEmpty, first.modes.isSubset(of: ["faces", "text", "sensitive"])
    else { throw ScanError.invalid }
    let sensitive = try NSRegularExpression(pattern: #"\S+\s*@\s*\S+|(?:\d[\s().+-]*){7,}"#)
    let asset = AVURLAsset(url: URL(fileURLWithPath: first.path))
    let duration = try await asset.load(.duration).seconds * 1000
    let tracks = try await asset.loadTracks(withMediaType: .video)
    let nativeSize = tracks.count == 1 ? try? await tracks[0].load(.naturalSize) : nil
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 2560, height: 2560)
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero

    var previous: PreviousFrame?
    var next: ScanInput? = first
    var expected = first.startMs
    while let input = next {
        guard input.path == first.path, input.crop == first.crop, input.modes == first.modes,
              input.startMs == expected else { throw ScanError.invalid }
        let frames = try await scan(input, generator: generator, duration: duration,
                                    sensitive: sensitive, nativeSize: nativeSize, previous: &previous)
        var data = try JSONEncoder().encode(frames)
        data.append(10)
        try FileHandle.standardOutput.write(contentsOf: data)
        expected = input.endMs
        next = try nextBatch()
    }
}

guard CommandLine.arguments.count == 2, CommandLine.arguments[1] == "scan" else { exit(1) }
do {
    try await run()
} catch {
    exit(1)
}
