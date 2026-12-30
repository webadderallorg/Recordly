import AVFoundation
import Foundation

/// Confined to CaptureEngine.queue. Never wait in a capture callback or skip a
/// compressed packet. Only finalization, after capture stops, may wait for space.
final class MediaWriteQueue {
    private let tryWrite: (CMSampleBuffer) throws -> Bool
    private var backlog: [(sample: CMSampleBuffer, enqueuedAt: CMTime)] = []

    convenience init(writer: AVAssetWriter, input: AVAssetWriterInput) {
        self.init { sample in
            guard writer.status == .writing else { throw CaptureFailure("WRITER_FAILED") }
            guard input.isReadyForMoreMediaData else { return false }
            guard input.append(sample) else { throw CaptureFailure("WRITER_FAILED") }
            return true
        }
    }

    init(tryWrite: @escaping (CMSampleBuffer) throws -> Bool) {
        self.tryWrite = tryWrite
    }

    private static func bytes(_ sample: CMSampleBuffer) -> Int {
        CMSampleBufferGetImageBuffer(sample).map(CVPixelBufferGetDataSize) ?? CMSampleBufferGetTotalSampleSize(sample)
    }

    private func drain() throws {
        while let next = backlog.first, try tryWrite(next.sample) { backlog.removeFirst() }
    }

    func append(_ sample: CMSampleBuffer, reservingTail tail: CMSampleBuffer? = nil) throws {
        try drain()
        if backlog.isEmpty, try tryWrite(sample) { return }

        // Include the video writer's retained final frame in the size bounds.
        let count = backlog.count + 1 + (tail == nil ? 0 : 1)
        let bytes = backlog.reduce(Self.bytes(sample)) { $0 + Self.bytes($1.sample) } + (tail.map(Self.bytes) ?? 0)
        // A static screen can retain one tail frame for minutes before its
        // first write attempt. Measure pressure from that attempt.
        let newest = CMSampleBufferGetPresentationTimeStamp(tail ?? sample)
        let oldest = backlog.first?.enqueuedAt ?? newest
        guard count <= 6, bytes <= 64 * 1024 * 1024, CMTimeSubtract(newest, oldest).seconds <= 0.2 else {
            throw CaptureFailure("WRITER_FAILED")
        }
        backlog.append((sample, newest))
    }

    func finish(finalSample: CMSampleBuffer? = nil) throws {
        if let finalSample { backlog.append((finalSample, CMSampleBufferGetPresentationTimeStamp(finalSample))) }
        let deadline = DispatchTime.now() + .milliseconds(200)
        while !backlog.isEmpty {
            try drain()
            if backlog.isEmpty { return }
            guard DispatchTime.now() < deadline else { throw CaptureFailure("WRITER_FAILED") }
            Thread.sleep(forTimeInterval: 0.001)
        }
    }
}
