import XCTest
import CoreMedia
@testable import IOSCaptureCore

final class MediaWriteQueueTests: XCTestCase {
    func testTemporaryVideoStallPreservesOrderIncludingFinalFrame() throws {
        let frames = try (0..<4).map { try syntheticVideoSample(seconds: Double($0) / 30) }
        var ready = false
        var written: [CMTime] = []
        let writes = MediaWriteQueue { sample in
            guard ready else { return false }
            written.append(CMSampleBufferGetPresentationTimeStamp(sample))
            return true
        }
        try writes.append(frames[0], reservingTail: frames[1])
        try writes.append(frames[1], reservingTail: frames[2])
        XCTAssertTrue(written.isEmpty)
        ready = true
        try writes.append(frames[2], reservingTail: frames[3])
        try writes.finish(finalSample: frames[3])
        XCTAssertEqual(written, frames.map(CMSampleBufferGetPresentationTimeStamp))
    }

    func testStopRetriesBusyAudioEvenWithoutAnotherCaptureCallback() throws {
        var attempts = 0
        var samples = 0
        let writes = MediaWriteQueue { sample in
            attempts += 1
            guard attempts > 2 else { return false }
            samples += CMSampleBufferGetNumSamples(sample)
            return true
        }
        try writes.append(syntheticAudioSample(at: 100))
        try writes.finish()
        XCTAssertEqual(samples, 480)
    }

    func testOverloadIncludesReservedTailAndFailsInsteadOfDropping() throws {
        let writes = MediaWriteQueue { _ in false }
        let frame = try syntheticVideoSample()
        for _ in 0..<5 { try writes.append(frame, reservingTail: frame) }
        XCTAssertThrowsError(try writes.append(frame, reservingTail: frame))
        let sparse = MediaWriteQueue { _ in false }
        let later = try syntheticVideoSample(seconds: 400)
        try sparse.append(frame, reservingTail: later)
        XCTAssertThrowsError(try sparse.append(later, reservingTail: syntheticVideoSample(seconds: 400.25)))
    }

    func testFailedWriterIsNotRetriedAsBackpressure() throws {
        let writes = MediaWriteQueue { _ in throw CaptureFailure("WRITER_FAILED") }
        XCTAssertThrowsError(try writes.append(syntheticAudioSample(at: 100))) {
            XCTAssertEqual(($0 as? CaptureFailure)?.code, "WRITER_FAILED")
        }
    }
}
