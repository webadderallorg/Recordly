import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreGraphics
import os
import VideoToolbox

struct CaptureConfig: Codable {
	let fps: Int?
	let displayId: CGDirectDisplayID?
	let windowId: UInt32?
	let windowX: Double?
	let windowY: Double?
	let windowWidth: Double?
	let windowHeight: Double?
	/// A fixed area of `displayId` in global display points (top-left origin).
	let regionX: Double?
	let regionY: Double?
	let regionWidth: Double?
	let regionHeight: Double?
	let outputPath: String?
	let capturesSystemAudio: Bool?
	let capturesMicrophone: Bool?
	let systemAudioOutputPath: String?
	let microphoneDeviceId: String?
	let microphoneLabel: String?
	let microphoneOutputPath: String?
	let excludedProcessIds: [Int32]?
}

let targetCaptureFPS = 60
let maxInlineAudioTailExtension = CMTime(seconds: 2.0, preferredTimescale: 600)
/// Keeps short encoder stalls from losing speech. Missing source intervals become
/// silence; exceeding the retention bounds explicitly fails instead of compacting AAC audio.
/// Accessed only on the recorder queue, or after capture has stopped during finish.
final class AudioSampleQueue {
	private struct Pending {
		let buffer: CMSampleBuffer
		let time: CMTime
		let duration: Double
		let bytes: Int
	}
	private let isReady: () -> Bool
	private let canWrite: () -> Bool
	private let appendSample: (CMSampleBuffer) -> Bool
	private var pending: [Pending] = []
	private var queuedDuration = 0.0
	private var queuedBytes = 0
	private var lastFormat: CMFormatDescription?
	private(set) var failure: Error?
	private(set) var endTime = CMTime.zero
	private(set) var droppedBuffers = 0
	private(set) var silenceFrames: Int64 = 0
	private(set) var peakQueuedBytes = 0
	private(set) var peakQueuedDuration = 0.0

	init(isReady: @escaping () -> Bool, canWrite: @escaping () -> Bool, append: @escaping (CMSampleBuffer) -> Bool) {
		self.isReady = isReady
		self.canWrite = canWrite
		self.appendSample = append
	}

	func enqueue(_ buffer: CMSampleBuffer, at time: CMTime) {
		drain()
		guard failure == nil,
			let format = buffer.formatDescription,
			let asbd = format.audioStreamBasicDescription,
			asbd.mFormatID == kAudioFormatLinearPCM,
			asbd.mSampleRate.isFinite, asbd.mSampleRate > 0, asbd.mSampleRate <= 384_000,
			asbd.mSampleRate.rounded() == asbd.mSampleRate, buffer.numSamples > 0,
			time.isValid, time.seconds.isFinite else {
			failure = failure ?? audioError("Invalid PCM audio buffer")
			return
		}
		lastFormat = format
		let duration = Double(buffer.numSamples) / asbd.mSampleRate
		let bytes = buffer.dataBuffer?.dataLength ?? buffer.totalSampleSize
		// Bound both media time and retained memory, even with unusual input formats.
		guard pending.count < 256, queuedDuration + duration <= 2.0,
			bytes <= 4 * 1024 * 1024 - queuedBytes else {
			droppedBuffers += 1
			failure = audioError("Audio encoder queue exceeded its safe recording limit")
			return
		}
		pending.append(Pending(buffer: buffer, time: time, duration: duration, bytes: bytes))
		queuedDuration += duration
		queuedBytes += bytes
		peakQueuedBytes = max(peakQueuedBytes, queuedBytes)
		peakQueuedDuration = max(peakQueuedDuration, queuedDuration)
		drain()
	}

	/// Pads the end too: a final dropped buffer has no later timestamp to reveal its gap.
	func finish(at targetTime: CMTime, timeout: TimeInterval = 5.0) async -> Error? {
		var deadline = ProcessInfo.processInfo.systemUptime + timeout
		guard targetTime.isValid, targetTime.seconds.isFinite, targetTime >= .zero else {
			return audioError("Invalid audio finalization time")
		}
		while failure == nil {
			if Task.isCancelled { failure = CancellationError(); break }
			let previousEnd = endTime
			drain(until: targetTime)
			if pending.isEmpty {
				if let format = lastFormat {
					fillSilence(to: targetTime, format: format)
				}
				if failure != nil || lastFormat == nil || endTime >= targetTime {
					break
				}
			}
			if endTime > previousEnd {
				// The timeout measures a stalled encoder, not time spent restoring audio.
				deadline = ProcessInfo.processInfo.systemUptime + timeout
				await Task.yield()
				continue
			}
			if ProcessInfo.processInfo.systemUptime >= deadline {
				failure = audioError("Audio encoder did not drain before finalization")
				break
			}
			do { try await Task.sleep(nanoseconds: 10_000_000) }
			catch { failure = error }
		}
		pending.removeAll()
		queuedDuration = 0
		queuedBytes = 0
		return failure
	}

	private func drain(until limit: CMTime? = nil) {
		guard failure == nil else { return }
		guard canWrite() else {
			failure = audioError("Audio writer stopped accepting data")
			pending.removeAll()
			queuedDuration = 0
			queuedBytes = 0
			return
		}
		while let next = pending.first, failure == nil {
			if let limit, next.time >= limit || endTime >= limit {
				removeFirst()
				continue
			}
			guard isReady() else { return }
			guard let format = next.buffer.formatDescription,
				let asbd = format.audioStreamBasicDescription else {
				failure = audioError("Missing audio format")
				return
			}
			let rate = CMTimeScale(asbd.mSampleRate)
			guard fillSilence(to: next.time, format: format) else { return }
			guard failure == nil, isReady() else { return }
			// Trim overlapping or repeated samples instead of writing time twice.
			let overlap = Int(min(Double(next.buffer.numSamples), max(0, ((endTime - next.time).seconds * asbd.mSampleRate).rounded())))
			let skip = overlap <= 1 ? 0 : overlap // CMTime(seconds:) can round adjacent timestamps by one frame.
			let remainingFrames = next.buffer.numSamples - skip
			let count = limit.map { Int(min(Double(remainingFrames), max(0, (($0 - endTime).seconds * asbd.mSampleRate).rounded()))) } ?? remainingFrames
			if count > 0 {
				do {
					let buffer: CMSampleBuffer
					if skip > 0 || count < next.buffer.numSamples {
						guard let pcmFormat = pcmStorageFormat(for: format) else { throw audioError("Unsupported PCM audio format") }
						guard let pcm = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(count)) else {
							throw audioError("Cannot allocate trimmed audio")
						}
						pcm.frameLength = AVAudioFrameCount(count)
						guard CMSampleBufferCopyPCMDataIntoAudioBufferList(next.buffer, at: Int32(skip), frameCount: Int32(count), into: pcm.mutableAudioBufferList) == noErr,
							let slice = makeSample(pcm, format: format, at: endTime) else { throw audioError("Cannot trim overlapping audio") }
						buffer = slice
					} else { buffer = next.buffer }
					let timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: rate), presentationTimeStamp: endTime, decodeTimeStamp: .invalid)
					let retimed = try CMSampleBuffer(copying: buffer, withNewTiming: [timing])
					guard appendSample(retimed) else { throw audioError("Cannot append audio") }
					endTime = endTime + CMTime(value: Int64(buffer.numSamples), timescale: rate)
				} catch { failure = error; return }
			}
			removeFirst()
		}
	}

	private func removeFirst() {
		let next = pending.removeFirst()
		queuedDuration = max(0, queuedDuration - next.duration)
		queuedBytes -= next.bytes
	}

	@discardableResult
	private func fillSilence(to target: CMTime, format: CMFormatDescription) -> Bool {
		guard let asbd = format.audioStreamBasicDescription else { return false }
		let rate = CMTimeScale(asbd.mSampleRate)
		guard target.isValid, target.seconds.isFinite, (target - endTime).seconds <= 120 else {
			failure = audioError("Audio timestamp gap exceeded the safe recovery limit")
			return false
		}
		// Bound work as well as memory. Long gaps resume on the next callback or finish poll.
		var chunksRemaining = 16
		while isReady(), failure == nil, chunksRemaining > 0 {
			chunksRemaining -= 1
			let frames = Int64(min(4096, max(0, ((target - endTime).seconds * asbd.mSampleRate).rounded())))
			guard frames > 0 else {
				// Avoid sub-sample rounding leaving finish in a retry loop.
				if target > endTime { endTime = target }
				return true
			}
			guard let pcmFormat = pcmStorageFormat(for: format) else {
				failure = audioError("Unsupported PCM audio format")
				return false
			}
			guard let pcm = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(frames)) else {
				failure = audioError("Cannot allocate audio silence")
				return false
			}
			pcm.frameLength = AVAudioFrameCount(frames)
			for buffer in UnsafeMutableAudioBufferListPointer(pcm.mutableAudioBufferList) {
				buffer.mData?.initializeMemory(as: UInt8.self, repeating: 0, count: Int(buffer.mDataByteSize))
			}
			guard let silence = makeSample(pcm, format: format, at: endTime), appendSample(silence) else {
				failure = audioError("Cannot write audio silence")
				return false
			}
			endTime = endTime + CMTime(value: frames, timescale: rate)
			silenceFrames += frames
		}
		return endTime >= target
	}

	/// ScreenCaptureKit can supply multichannel microphone PCM without a layout.
	/// AVAudioFormat(cmAudioFormatDescription:) then returns nil despite its
	/// nonoptional Swift signature. Use a failable initializer and a discrete
	/// layout for storage, preserving the original sample format and channel order.
	private func pcmStorageFormat(for format: CMFormatDescription) -> AVAudioFormat? {
		guard var asbd = format.audioStreamBasicDescription,
			asbd.mFormatID == kAudioFormatLinearPCM,
			asbd.mChannelsPerFrame > 0, asbd.mChannelsPerFrame <= 64 else { return nil }
		if let layout = CMAudioFormatDescriptionGetChannelLayout(format, sizeOut: nil) {
			return AVAudioFormat(streamDescription: &asbd, channelLayout: AVAudioChannelLayout(layout: layout))
		}
		if asbd.mChannelsPerFrame > 2 {
			guard let layout = AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | asbd.mChannelsPerFrame) else { return nil }
			return AVAudioFormat(streamDescription: &asbd, channelLayout: layout)
		}
		return AVAudioFormat(streamDescription: &asbd)
	}

	private func makeSample(_ pcm: AVAudioPCMBuffer, format: CMFormatDescription, at time: CMTime) -> CMSampleBuffer? {
		var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: CMTimeScale(pcm.format.sampleRate)), presentationTimeStamp: time, decodeTimeStamp: .invalid)
		var sample: CMSampleBuffer?
		guard CMSampleBufferCreate(allocator: kCFAllocatorDefault, dataBuffer: nil,
			dataReady: false, makeDataReadyCallback: nil, refcon: nil, formatDescription: format,
			sampleCount: Int(pcm.frameLength), sampleTimingEntryCount: 1, sampleTimingArray: &timing,
			sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sample) == noErr,
			let sample,
			CMSampleBufferSetDataBufferFromAudioBufferList(sample, blockBufferAllocator: nil,
				blockBufferMemoryAllocator: nil, flags: 0, bufferList: pcm.audioBufferList) == noErr else { return nil }
		return sample
	}

	private func audioError(_ message: String) -> Error {
		NSError(domain: "RecordlyCapture", code: 17, userInfo: [NSLocalizedDescriptionKey: message])
	}
}
/// Bounds samples retained by asynchronous delivery before the recorder queue can inspect them.
final class AudioDeliveryBudget {
	private let lock = NSLock()
	private var bytes = 0
	private var duration = 0.0
	private var count = 0
	private var failed = false

	func reserve(bytes amount: Int, duration seconds: Double) -> (accepted: Bool, reportFailure: Bool) {
		lock.lock()
		defer { lock.unlock() }
		guard !failed else { return (false, false) }
		guard amount >= 0, seconds.isFinite, seconds > 0, count < 256,
			bytes + amount <= 4 * 1024 * 1024, duration + seconds <= 2 else {
			failed = true
			return (false, true)
		}
		bytes += amount
		duration += seconds
		count += 1
		return (true, false)
	}

	func release(bytes amount: Int, duration seconds: Double) {
		lock.lock()
		defer { lock.unlock() }
		bytes = max(0, bytes - amount)
		duration = max(0, duration - seconds)
		count -= 1
	}
}

func matchMicrophoneCaptureDeviceID(label: String?, deviceId: String?, devices: [(name: String, uniqueID: String)]) -> String? {
	let identifier = deviceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
	if !identifier.isEmpty, let exact = devices.first(where: { $0.uniqueID == identifier }) { return exact.uniqueID }
	let name = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
	guard !name.isEmpty else { return nil }
	let matches = devices.filter { $0.name == name }
	if !matches.isEmpty { return matches.count == 1 ? matches[0].uniqueID : nil }
	// Chromium appends transport details, e.g. "USB Mic (14ed:1012)".
	// Preserve native-ID priority and reject ambiguous fallback names.
	guard name.hasSuffix(")"), let suffix = name.range(of: " (", options: .backwards) else { return nil }
	let undecorated = name[..<suffix.lowerBound].trimmingCharacters(in: .whitespaces)
	guard !undecorated.isEmpty else { return nil }
	let undecoratedMatches = devices.filter { $0.name == undecorated }
	return undecoratedMatches.count == 1 ? undecoratedMatches[0].uniqueID : nil
}

/// How long finalization waits for a backed-up encoder queue before giving up on
/// the optional tail frame: 100 polls x 10 ms = 1 s.
let writerReadinessPollAttempts = 100
let writerReadinessPollInterval: UInt64 = 10_000_000

final class ScreenCaptureRecorder: NSObject, SCStreamOutput, SCStreamDelegate {
	private struct CaptureFinalizationResult {
		let outputResult: Result<String, Error>
		let interactiveStopParticipated: Bool
	}

	private let queue = DispatchQueue(label: "recordly.screencapturekit.video")
	private let audioDeliveryQueue = DispatchQueue(label: "recordly.screencapturekit.audio-delivery")
	private let audioDeliveryBudget = AudioDeliveryBudget()
	private var audioSampleQueues: [ObjectIdentifier: AudioSampleQueue] = [:]
	private var captureFailure: Error?
	private var stopTimelineTime: CMTime?
	private var stillFrameTimer: DispatchSourceTimer?
	private var assetWriter: AVAssetWriter?
	private var videoInput: AVAssetWriterInput?
	private var windowCropDisplayId: CGDirectDisplayID?
	// The writer and the crop transition both run on the capture queue.
	private var cropUpdatePending = false
	private var cropAppliedAt: CMTime?
	// macOS reports a hide after its animation. Hold recent window frames in our
	// own pool so we can discard that animation without starving the SCStream.
	private static let windowCropDelay = CMTime(value: 6, timescale: 10)
	private var windowPool: CVPixelBufferPool?
	private var windowTransfer: VTPixelTransferSession?
	private var pendingWindowFrames: [(sample: CMSampleBuffer, received: CMTime)] = []
	private var maxPendingWindowFrames = 0
	private var minimumCropInterval: CMTime = .zero
	private var isTrackedWindowHidden = false
	private var trackedWindowReturnTime: CMTime?
	private var excludedProcessIds = Set<Int32>()
	private var captureDisplayId: CGDirectDisplayID?
	private var systemAudioWriter: AVAssetWriter?
	private var systemAudioInput: AVAssetWriterInput?
	private var microphoneOnlyWriter: AVAssetWriter?
	private var microphoneOnlyInput: AVAssetWriterInput?
	private var stream: SCStream?
	private var captureFilter: SCContentFilter?
	private var captureConfiguration: SCStreamConfiguration?
	private var captureFPS = targetCaptureFPS
	// All recovery state is owned by the sample queue. Keep the writers and
	// firstSampleTime across stream replacements so every track keeps its clock.
	private var recoveryTask: Task<Void, Never>?
	private var streamFailure: Error?
	private var streamHasVideo = false
	private var firstSampleTime: CMTime = .zero
	private var firstSystemAudioSampleTime: CMTime?
	private var firstMicrophoneSampleTime: CMTime?
	private var lastSystemAudioPresentationTime: CMTime = .invalid
	private var lastMicrophonePresentationTime: CMTime = .invalid
	private var lastSampleBuffer: CMSampleBuffer?
	private var lastVideoPresentationTime: CMTime = .zero
	private var lastVideoDuration: CMTime = .zero
	private var lastInlineAudioPresentationTime: CMTime = .invalid
	private var lastInlineAudioDuration: CMTime = .zero
	private var isRecording = false
	private var isPaused = false
	private var pauseStartedHostTime: CMTime?
	private var lastResumeHostTime: CMTime?
	private var accumulatedPausedDuration: CMTime = .zero
	private var sessionStarted = false
	private var frameCount = 0
	private var outputURL: URL?
	private var microphoneOutputURL: URL?
	private var trackedWindowId: UInt32?
	private var windowValidationTask: Task<Void, Never>?
	private var windowVisibilityTimer: DispatchSourceTimer?
	private let windowVisibilityQueue = DispatchQueue(label: "recordly.screencapturekit.window-visibility")
	private let windowLeftScreen = OSAllocatedUnfairLock(initialState: false)
	private var isFinalizing = false
	private var interactiveStopParticipated = false
	private var finalizationWaiters: [CheckedContinuation<CaptureFinalizationResult, Never>] = []
	private var inlineAudioInput: AVAssetWriterInput?
	private var firstInlineAudioSampleTime: CMTime?
	private var capturesSystemAudio = false
	private var capturesMicrophone = false
	private var writesSystemAudioToSeparateTrack = false
	private var writesMicrophoneToSeparateTrack = false

	private let microphoneOutputTypeRawValue = 2

	func startCapture(configJSON: String) async throws {
		guard !isRecording else {
			throw NSError(domain: "RecordlyCapture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Recording is already in progress"])
		}

		guard let data = configJSON.data(using: .utf8) else {
			throw NSError(domain: "RecordlyCapture", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid JSON input"])
		}

		let config = try JSONDecoder().decode(CaptureConfig.self, from: data)
		let availableContent = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
		let streamConfig = SCStreamConfiguration()
		capturesSystemAudio = config.capturesSystemAudio ?? false
		capturesMicrophone = config.capturesMicrophone ?? false
		if capturesMicrophone && !supportsNativeMicrophoneCapture(streamConfig: streamConfig) {
			fputs("MICROPHONE_CAPTURE_UNAVAILABLE\n", stderr)
			fflush(stderr)
			capturesMicrophone = false
		}
		if capturesMicrophone {
			let selectedID = config.microphoneDeviceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			let selectedLabel = config.microphoneLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			let explicitSelection = (!selectedID.isEmpty && selectedID != "default" && selectedID != "communications")
				|| (selectedID.isEmpty && !selectedLabel.isEmpty)
			if let deviceID = Self.resolveMicrophoneCaptureDeviceID(config: config) {
				streamConfig.setValue(deviceID, forKey: "microphoneCaptureDeviceID")
			} else if explicitSelection {
				fputs("MICROPHONE_DEVICE_UNAVAILABLE\n", stderr)
				fflush(stderr)
				capturesMicrophone = false
			}
		}
		writesSystemAudioToSeparateTrack = capturesSystemAudio
		writesMicrophoneToSeparateTrack = capturesSystemAudio && capturesMicrophone
		let configuredFPS = config.fps ?? targetCaptureFPS
		let requestedFPS = (1...240).contains(configuredFPS) ? configuredFPS : targetCaptureFPS
		captureFPS = requestedFPS
		streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(requestedFPS))
		streamConfig.queueDepth = 6
		streamConfig.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
		streamConfig.colorSpaceName = CGColorSpace.sRGB
		streamConfig.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
		streamConfig.showsCursor = false
		streamConfig.capturesAudio = capturesSystemAudio || capturesMicrophone
		streamConfig.sampleRate = 48000
		streamConfig.channelCount = 2
		streamConfig.excludesCurrentProcessAudio = true

		if capturesMicrophone {
			streamConfig.setValue(true, forKey: "captureMicrophone")
		}

		let filter: SCContentFilter
		let outputWidth: Int
		let outputHeight: Int
		excludedProcessIds = Set(config.excludedProcessIds ?? [])
		let excludedApplications = availableContent.applications.filter {
			excludedProcessIds.contains($0.processID)
		}

		// A window or an area records the part of its display inside a frame, so menus
		// and popovers over a window are captured just as they appear on screen.
		let requestedFrame: CGRect?
		if let windowId = config.windowId {
			trackedWindowId = windowId
			guard let window = availableContent.windows.first(where: { $0.windowID == windowId }) else {
				throw NSError(domain: "RecordlyCapture", code: 3, userInfo: [NSLocalizedDescriptionKey: "Window not found"])
			}

			// Accessibility reports the visible frame at the native border.
			if let x = config.windowX,
			   let y = config.windowY,
			   let width = config.windowWidth,
			   let height = config.windowHeight,
			   width > 0,
			   height > 0 {
				requestedFrame = CGRect(x: x, y: y, width: width, height: height)
			} else {
				requestedFrame = window.frame
			}
		} else if let x = config.regionX,
				  let y = config.regionY,
				  let width = config.regionWidth,
				  let height = config.regionHeight,
				  width > 0,
				  height > 0 {
			trackedWindowId = nil
			requestedFrame = CGRect(x: x, y: y, width: width, height: height)
		} else {
			requestedFrame = nil
		}

		if let visibleFrame = requestedFrame {
			let preferredDisplay = config.windowId == nil
				? config.displayId.flatMap { displayId in availableContent.displays.first(where: { $0.displayID == displayId }) }
				: nil
			guard let display = preferredDisplay ?? Self.captureDisplay(for: visibleFrame, from: availableContent.displays) else {
				throw NSError(domain: "RecordlyCapture", code: 4, userInfo: [NSLocalizedDescriptionKey: "Window display not found"])
			}
			let scaleFactor = ScreenCaptureRecorder.scaleFactor(for: display.displayID)
			let captureRect = visibleFrame.intersection(display.frame)
			guard captureRect.width >= 2, captureRect.height >= 2 else {
				throw NSError(domain: "RecordlyCapture", code: 18, userInfo: [NSLocalizedDescriptionKey: "Capture area is outside the display"])
			}
			filter = SCContentFilter(
				display: display,
				excludingApplications: excludedApplications,
				exceptingWindows: []
			)
			// ScreenCaptureKit crops the display itself, so frames arrive at the
			// recording's size and nothing is cropped or scaled per frame.
			let sourceRect = Self.sourceRect(for: captureRect, on: display, scale: scaleFactor)
			streamConfig.sourceRect = sourceRect
			windowCropDisplayId = display.displayID
			captureDisplayId = display.displayID
			outputWidth = Int((sourceRect.width * CGFloat(scaleFactor)).rounded())
			outputHeight = Int((sourceRect.height * CGFloat(scaleFactor)).rounded())
			streamConfig.width = outputWidth
			streamConfig.height = outputHeight
		} else {
			trackedWindowId = nil
			windowCropDisplayId = nil
			let displayId = config.displayId ?? CGMainDisplayID()
			guard let display = availableContent.displays.first(where: { $0.displayID == displayId }) else {
				throw NSError(domain: "RecordlyCapture", code: 4, userInfo: [NSLocalizedDescriptionKey: "Display not found"])
			}

			filter = SCContentFilter(
				display: display,
				excludingApplications: excludedApplications,
				exceptingWindows: []
			)
			let displayBounds = CGDisplayBounds(display.displayID)
			captureDisplayId = display.displayID
			let scaleFactor = ScreenCaptureRecorder.scaleFactor(for: display.displayID)
			outputWidth = max(2, Int(displayBounds.width) * scaleFactor)
			outputHeight = max(2, Int(displayBounds.height) * scaleFactor)
			streamConfig.width = outputWidth
			streamConfig.height = outputHeight
		}

		let destinationURL: URL
		if let outputPath = config.outputPath, !outputPath.isEmpty {
			destinationURL = URL(fileURLWithPath: outputPath)
		} else {
			destinationURL = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
				.appendingPathComponent("output_\(Int(Date().timeIntervalSince1970)).mp4")
		}

		outputURL = destinationURL
		let outputFileType: AVFileType = destinationURL.pathExtension.lowercased() == "mp4" ? .mp4 : .mov
		assetWriter = try AVAssetWriter(url: destinationURL, fileType: outputFileType)
		microphoneOutputURL = nil
		firstSystemAudioSampleTime = nil
		firstMicrophoneSampleTime = nil
		lastSystemAudioPresentationTime = .invalid
		lastMicrophonePresentationTime = .invalid

		guard let assistant = AVOutputSettingsAssistant(preset: .preset3840x2160) else {
			throw NSError(domain: "RecordlyCapture", code: 5, userInfo: [NSLocalizedDescriptionKey: "Unable to create output settings assistant"])
		}

		let sourceVideoFormat = try CMVideoFormatDescription(
			videoCodecType: CMFormatDescription.MediaSubType(
				rawValue: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
			),
			width: outputWidth,
			height: outputHeight
		)
		assistant.sourceVideoFormat = sourceVideoFormat

		guard var outputSettings = assistant.videoSettings else {
			throw NSError(domain: "RecordlyCapture", code: 6, userInfo: [NSLocalizedDescriptionKey: "Output settings unavailable"])
		}

		outputSettings[AVVideoWidthKey] = outputWidth
		outputSettings[AVVideoHeightKey] = outputHeight
		// Preserve detail in small UI text before the recording reaches the editor.
		// Give Retina pixels and 60 FPS an explicit bitrate budget.
		var compression = outputSettings[AVVideoCompressionPropertiesKey] as? [String: Any] ?? [:]
		compression.merge(
			Self.videoCompressionSettings(width: outputWidth, height: outputHeight, fps: requestedFPS)
		) { _, requested in requested }
		outputSettings[AVVideoCompressionPropertiesKey] = compression

		let transferFunction: String
		if #available(macOS 15.0, *) {
			transferFunction = AVVideoTransferFunction_IEC_sRGB
		} else {
			transferFunction = AVVideoTransferFunction_ITU_R_709_2
		}
		outputSettings[AVVideoColorPropertiesKey] = [
			AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
			AVVideoTransferFunctionKey: transferFunction,
			AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
		]

		let videoInput = AVAssetWriterInput(
			mediaType: .video,
			outputSettings: outputSettings,
			sourceFormatHint: sourceVideoFormat
		)
		videoInput.expectsMediaDataInRealTime = true

		guard let assetWriter = assetWriter, assetWriter.canAdd(videoInput) else {
			throw NSError(domain: "RecordlyCapture", code: 7, userInfo: [NSLocalizedDescriptionKey: "Unable to add video writer input"])
		}

		assetWriter.add(videoInput)
		self.videoInput = videoInput
		if trackedWindowId != nil {
			try prepareWindowFrames(width: outputWidth, height: outputHeight)
		}

		// Add inline audio track directly to the video so the .mp4 always contains audio.
		// This eliminates the dependency on the post-recording ffmpeg mux step.
		if capturesSystemAudio || capturesMicrophone {
			let inlineAudio = AVAssetWriterInput(mediaType: .audio, outputSettings: Self.audioOutputSettings(bitRate: 192_000))
			inlineAudio.expectsMediaDataInRealTime = true
			if assetWriter.canAdd(inlineAudio) {
				assetWriter.add(inlineAudio)
				self.inlineAudioInput = inlineAudio
			}
		}

		if writesSystemAudioToSeparateTrack {
			guard let systemAudioOutputPath = config.systemAudioOutputPath, !systemAudioOutputPath.isEmpty else {
				throw NSError(domain: "RecordlyCapture", code: 11, userInfo: [NSLocalizedDescriptionKey: "Missing system audio output path for audio capture"])
			}

			let systemAudioURL = URL(fileURLWithPath: systemAudioOutputPath)
			let systemAudioWriter = try AVAssetWriter(url: systemAudioURL, fileType: .m4a)
			let systemAudioInput = AVAssetWriterInput(mediaType: .audio, outputSettings: Self.audioOutputSettings(bitRate: 160_000))
			systemAudioInput.expectsMediaDataInRealTime = true

			guard systemAudioWriter.canAdd(systemAudioInput) else {
				throw NSError(domain: "RecordlyCapture", code: 12, userInfo: [NSLocalizedDescriptionKey: "Unable to add system audio writer input"])
			}

			systemAudioWriter.add(systemAudioInput)
			self.systemAudioWriter = systemAudioWriter
			self.systemAudioInput = systemAudioInput

			guard systemAudioWriter.startWriting() else {
				throw NSError(domain: "RecordlyCapture", code: 13, userInfo: [NSLocalizedDescriptionKey: systemAudioWriter.error?.localizedDescription ?? "Unable to start system audio writing"])
			}

			systemAudioWriter.startSession(atSourceTime: .zero)
		}

		if writesMicrophoneToSeparateTrack {
			guard let microphoneOutputPath = config.microphoneOutputPath, !microphoneOutputPath.isEmpty else {
				throw NSError(domain: "RecordlyCapture", code: 14, userInfo: [NSLocalizedDescriptionKey: "Missing microphone output path for microphone capture"])
			}

			let microphoneURL = URL(fileURLWithPath: microphoneOutputPath)
			microphoneOutputURL = microphoneURL
			let microphoneWriter = try AVAssetWriter(url: microphoneURL, fileType: .m4a)
			let microphoneInput = AVAssetWriterInput(mediaType: .audio, outputSettings: Self.audioOutputSettings(bitRate: 128_000))
			microphoneInput.expectsMediaDataInRealTime = true

			guard microphoneWriter.canAdd(microphoneInput) else {
				throw NSError(domain: "RecordlyCapture", code: 15, userInfo: [NSLocalizedDescriptionKey: "Unable to add microphone writer input"])
			}

			microphoneWriter.add(microphoneInput)
			self.microphoneOnlyWriter = microphoneWriter
			self.microphoneOnlyInput = microphoneInput

			guard microphoneWriter.startWriting() else {
				throw NSError(domain: "RecordlyCapture", code: 16, userInfo: [NSLocalizedDescriptionKey: microphoneWriter.error?.localizedDescription ?? "Unable to start microphone audio writing"])
			}

			microphoneWriter.startSession(atSourceTime: .zero)
		}

		captureFilter = filter
		captureConfiguration = streamConfig
		let stream = try makeCaptureStream()
		self.stream = stream
		try await stream.startCapture()

		guard assetWriter.startWriting() else {
			throw NSError(domain: "RecordlyCapture", code: 8, userInfo: [NSLocalizedDescriptionKey: assetWriter.error?.localizedDescription ?? "Unable to start video writing"])
		}

		assetWriter.startSession(atSourceTime: .zero)
		sessionStarted = true
		isRecording = true
		isPaused = false
		pauseStartedHostTime = nil
		lastResumeHostTime = nil
		accumulatedPausedDuration = .zero
		frameCount = 0
		firstSampleTime = .zero
		lastVideoPresentationTime = .zero
		lastVideoDuration = .zero
		startWindowValidationIfNeeded(applied: (streamConfig.sourceRect, stream))
		startStillFrameTimer()

		// Poll independently so a quick hide and return is seen even on a static display.
		if let windowId = trackedWindowId {
			windowLeftScreen.withLock { $0 = false }
			let timer = DispatchSource.makeTimerSource(queue: windowVisibilityQueue)
			timer.schedule(deadline: .now(), repeating: .milliseconds(50))
			timer.setEventHandler { [windowLeftScreen] in
				if !Self.isWindowOnScreen(windowId) { windowLeftScreen.withLock { $0 = true } }
			}
			timer.resume()
			windowVisibilityTimer = timer
		}
	}

	func stopCapture() async throws -> String {
		let finalization = await finalizeCapture(interactive: true)
		return try finalization.outputResult.get()
	}

	func pauseCapture() async -> Bool {
		await withCheckedContinuation { continuation in
			queue.async {
				guard self.isRecording, !self.isPaused else {
					continuation.resume(returning: self.isRecording && self.isPaused)
					return
				}
				self.isPaused = true
				self.pauseStartedHostTime = CMClockGetTime(CMClockGetHostTimeClock())
				self.lastResumeHostTime = nil
				continuation.resume(returning: true)
			}
		}
	}

	func resumeCapture() async -> Bool {
		await withCheckedContinuation { continuation in
			queue.async {
				guard self.isRecording, self.isPaused else {
					continuation.resume(returning: self.isRecording && !self.isPaused)
					return
				}
				let resumedHostTime = CMClockGetTime(CMClockGetHostTimeClock())
				// Compute the pause duration from the host clock on resume instead of
				// waiting for the next changed video frame, so audio over a static
				// screen is preserved and idle time before a frame does not drift.
				if self.firstSampleTime != .zero, let pauseStartedHostTime = self.pauseStartedHostTime {
					let pauseGap = resumedHostTime - pauseStartedHostTime
					if pauseGap > .zero {
						self.accumulatedPausedDuration = self.accumulatedPausedDuration + pauseGap
					}
				}
				self.pauseStartedHostTime = nil
				self.lastResumeHostTime = resumedHostTime
				self.isPaused = false
				continuation.resume(returning: true)
			}
		}
	}

	func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
		if outputType != .screen {
			deliverAudioSampleBuffer(sampleBuffer, of: outputType, from: stream)
		} else {
			guard isRecording, stream === self.stream else { return }
			// Recovery needs proof the replacement is delivering frames, even when
			// minimization prevents a pending crop from being applied. Never write them.
			if !streamHasVideo, sessionStarted, sampleBuffer.isValid,
			   isPaused || (trackedWindowId != nil && frameCount > 0), isCompleteVideoFrame(sampleBuffer) {
				streamHasVideo = true
			}
			guard !cropUpdatePending else { return }
			// A callback queued before the OS acknowledged the new crop can arrive late.
			if let cropAppliedAt, CMTimeCompare(sampleBuffer.presentationTimeStamp, cropAppliedAt) < 0 { return }
			handleSampleBuffer(sampleBuffer, of: outputType)
		}
	}

	private func deliverAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType, from sourceStream: SCStream?) {
		// ScreenCaptureKit may send invalid or empty callbacks during a transition.
		// Discard these before reserving media time; they are not an overload.
		guard sampleBuffer.isValid, sampleBuffer.numSamples > 0 else { return }
		let bytes = sampleBuffer.dataBuffer?.dataLength ?? sampleBuffer.totalSampleSize
		let rate = sampleBuffer.formatDescription?.audioStreamBasicDescription?.mSampleRate ?? 0
		let duration = rate > 0 ? Double(sampleBuffer.numSamples) / rate : 0
		let reservation = audioDeliveryBudget.reserve(bytes: bytes, duration: duration)
		guard reservation.accepted else {
			if reservation.reportFailure {
				queue.async {
					// This budget belongs to the whole recording and stays failed after
					// overload. A replacement stream cannot resume audio, so never hide
					// the terminal failure just because its original stream is obsolete.
					guard self.isRecording else { return }
					self.interruptCapture(NSError(domain: "RecordlyCapture", code: 18, userInfo: [NSLocalizedDescriptionKey: "Audio delivery exceeded its safe recording limit"]))
				}
			}
			return
		}
		queue.async {
			defer { self.audioDeliveryBudget.release(bytes: bytes, duration: duration) }
			guard self.isRecording, sourceStream === self.stream else { return }
			self.handleSampleBuffer(sampleBuffer, of: outputType)
		}
	}

	private func handleSampleBuffer(_ sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
		guard isRecording, sessionStarted, sampleBuffer.isValid else { return }
		if let failedWriter = [assetWriter, systemAudioWriter, microphoneOnlyWriter]
			.compactMap({ $0 }).first(where: { $0.status == .failed }) {
			interruptCapture(failedWriter.error ?? unfinalizedWriterError(status: failedWriter.status))
			return
		}

		if outputType == .screen {
			guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
					  let attachment = attachments.first,
					  let statusRawValue = attachment[SCStreamFrameInfo.status] as? Int,
					  let status = SCFrameStatus(rawValue: statusRawValue),
					  status == .complete else {
				return
			}

			guard let videoInput = videoInput,
				  assetWriter?.status == .writing,
				  videoInput.isReadyForMoreMediaData else { return }

			if let id = trackedWindowId {
				guard !isPaused else { return }
				observeWindowVisibility(id)
				if isTrackedWindowHidden {
					// A live frame can resume capture even if the screenshot API fails.
					guard let returnedAt = trackedWindowReturnTime,
						  (sampleBuffer.presentationTimeStamp - returnedAt).seconds >= 2 else { return }
					isTrackedWindowHidden = false
					trackedWindowReturnTime = nil
				}
				if frameCount > 0 {
					guard let time = adjustedPresentationTime(for: sampleBuffer, outputType: outputType) else { return }
					enqueueWindowFrame(sampleBuffer, at: time)
					return
				}
			}

			// Only a complete frame that the writer can accept may establish time zero.
			guard let presentationTime = adjustedPresentationTime(for: sampleBuffer, outputType: outputType) else { return }
			if frameCount > 0 && CMTimeCompare(presentationTime, lastVideoPresentationTime) <= 0 {
				return
			}

			let accepted: CMSampleBuffer?
			if let retimed = try? retimeDisplayFrame(sampleBuffer, at: presentationTime) {
				accepted = videoInput.append(retimed) ? retimed : nil
			} else {
				accepted = nil
			}
			guard let accepted else {
				// A failed append must not leave an empty interval before the first frame.
				if frameCount == 0 { firstSampleTime = .zero }
				return
			}
			lastSampleBuffer = accepted
			streamHasVideo = true
			lastVideoPresentationTime = presentationTime
			lastVideoDuration = sampleBuffer.duration
			frameCount += 1
			if frameCount == 1 {
				// Signal readiness only after AVAssetWriter has accepted a real frame.
				print("Recording started")
				fflush(stdout)
			}
			return
		}

		guard frameCount > 0,
			  let presentationTime = adjustedPresentationTime(for: sampleBuffer, outputType: outputType) else { return }

		if outputType == .audio {
			guard let systemAudioInput else { return }
			appendAudioSampleBuffer(sampleBuffer, to: systemAudioInput, of: systemAudioWriter, firstSampleTime: &firstSystemAudioSampleTime, lastPresentationTime: &lastSystemAudioPresentationTime, presentationTime: presentationTime)
			// Also write system audio to the inline video track
			if let inlineAudioInput {
				appendAudioSampleBuffer(sampleBuffer, to: inlineAudioInput, of: assetWriter, firstSampleTime: &firstInlineAudioSampleTime, lastPresentationTime: &lastInlineAudioPresentationTime, presentationTime: presentationTime)
			}
			return
		}

		if outputType.rawValue == microphoneOutputTypeRawValue {
			if let microphoneOnlyInput {
				appendAudioSampleBuffer(sampleBuffer, to: microphoneOnlyInput, of: microphoneOnlyWriter, firstSampleTime: &firstMicrophoneSampleTime, lastPresentationTime: &lastMicrophonePresentationTime, presentationTime: presentationTime)
			}
			// Write mic to inline video track only if there's no system audio (avoids double-writing)
			if !capturesSystemAudio, let inlineAudioInput {
				appendAudioSampleBuffer(sampleBuffer, to: inlineAudioInput, of: assetWriter, firstSampleTime: &firstInlineAudioSampleTime, lastPresentationTime: &lastInlineAudioPresentationTime, presentationTime: presentationTime)
			}
			return
		}

		return
	}

	private func retimeDisplayFrame(_ sampleBuffer: CMSampleBuffer, at presentationTime: CMTime) throws -> CMSampleBuffer? {
		guard let input = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }
		let source: CVPixelBuffer
		if let windowPool, let windowTransfer {
			// sourceRect has already cropped the image. Copy only those pixels.
			var copy: CVPixelBuffer?
			guard CVPixelBufferPoolCreatePixelBuffer(nil, windowPool, &copy) == kCVReturnSuccess,
				  let copy, VTPixelTransferSessionTransferImage(windowTransfer, from: input, to: copy) == noErr else { return nil }
			source = copy
		} else {
			source = input
		}
		// ScreenCaptureKit may attach a Rec.709 transfer tag to the requested sRGB frames.
		CVBufferSetAttachment(
			source, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_sRGB, .shouldPropagate
		)
		let format = try CMVideoFormatDescription(imageBuffer: source)
		let timing = CMSampleTimingInfo(
			duration: sampleBuffer.duration,
			presentationTimeStamp: presentationTime,
			decodeTimeStamp: sampleBuffer.decodeTimeStamp
		)
		return try CMSampleBuffer(imageBuffer: source, formatDescription: format, sampleTiming: timing)
	}

	private func prepareWindowFrames(width: Int, height: Int) throws {
		let attributes: [String: Any] = [
			kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
			kCVPixelBufferWidthKey as String: width,
			kCVPixelBufferHeightKey as String: height,
			kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
		]
		guard CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &windowPool) == kCVReturnSuccess,
			  VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &windowTransfer) == noErr else {
			throw NSError(domain: "RecordlyCapture", code: 20, userInfo: [NSLocalizedDescriptionKey: "Unable to prepare window frame buffers"])
		}
		// Spread the available 420v buffers across the whole delay on large displays.
		maxPendingWindowFrames = max(1, (512 * 1024 * 1024) / (width * height * 3 / 2) - 1)
		minimumCropInterval = CMTime(seconds: Self.windowCropDelay.seconds / Double(maxPendingWindowFrames), preferredTimescale: 1_000_000)
	}

	private func markTrackedWindowHidden() {
		pendingWindowFrames.removeAll()
		isTrackedWindowHidden = true
		trackedWindowReturnTime = nil
	}

	private func observeWindowVisibility(_ id: UInt32) {
		let left = windowLeftScreen.withLock { value in defer { value = false }; return value }
		if left || !Self.isWindowOnScreen(id) { markTrackedWindowHidden() }
	}

	// The first frame goes straight to the writer to establish time zero. Subsequent
	// frames have independent storage and keep their original timeline timestamps.
	@discardableResult
	private func enqueueWindowFrame(_ sample: CMSampleBuffer, at time: CMTime) -> Bool {
		let now = CMClockGetTime(CMClockGetHostTimeClock())
		writePendingWindowFrames(now: now)
		guard captureFailure == nil, !isTrackedWindowHidden, pendingWindowFrames.count < maxPendingWindowFrames,
			  videoInput?.isReadyForMoreMediaData == true,
			  time > lastVideoPresentationTime,
			  time - lastVideoPresentationTime >= minimumCropInterval,
			  let frame = try? retimeDisplayFrame(sample, at: time) else { return false }
		pendingWindowFrames.append((frame, now))
		lastVideoPresentationTime = time
		return true
	}

	private func writePendingWindowFrames(now: CMTime) {
		guard let videoInput, assetWriter?.status == .writing else { return }
		while let frame = pendingWindowFrames.first, now - frame.received >= Self.windowCropDelay {
			guard videoInput.isReadyForMoreMediaData else { return }
			if windowLeftScreen.withLock({ $0 }) {
				markTrackedWindowHidden()
				return
			}
			guard videoInput.append(frame.sample) else {
				interruptCapture(assetWriter?.error ?? unfinalizedWriterError(status: assetWriter?.status ?? .failed))
				return
			}
			pendingWindowFrames.removeFirst()
			lastSampleBuffer = frame.sample
			lastVideoDuration = frame.sample.duration
			frameCount += 1
		}
	}

	func stream(_ stream: SCStream, didStopWithError error: Error) {
		queue.async {
			guard self.isRecording, !self.isFinalizing, self.captureFailure == nil,
				stream === self.stream else { return }
			let nativeError = error as NSError
			if nativeError.domain == SCStreamErrorDomain,
				nativeError.code == SCStreamError.Code.userStopped.rawValue || nativeError.code == SCStreamError.Code.userDeclined.rawValue {
				// A stop or permission withdrawal in macOS is not a transient fault.
				self.interruptCapture(error)
				return
			}
			self.streamFailure = error
			self.logCaptureEvent("STREAM_INTERRUPTED", error.localizedDescription)
			guard self.recoveryTask == nil else { return }
			self.recoveryTask = Task { await self.recoverStream() }
		}
	}

	private func onCaptureQueue<T>(_ operation: @escaping () -> T) async -> T {
		await withCheckedContinuation { continuation in
			queue.async { continuation.resume(returning: operation()) }
		}
	}

	private func logCaptureEvent(_ marker: String, _ detail: String) {
		let line = detail.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ")
		fputs("\(marker): \(line)\n", stderr)
		fflush(stderr)
	}

	private func isCompleteVideoFrame(_ sampleBuffer: CMSampleBuffer) -> Bool {
		guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
			let rawStatus = attachments.first?[SCStreamFrameInfo.status] as? Int else { return false }
		return SCFrameStatus(rawValue: rawStatus) == .complete
	}

	private func makeCaptureStream() throws -> SCStream {
		guard let captureFilter, let captureConfiguration else {
			throw NSError(domain: "RecordlyCapture", code: 18, userInfo: [NSLocalizedDescriptionKey: "Capture configuration is unavailable"])
		}
		let replacement = SCStream(filter: captureFilter, configuration: captureConfiguration, delegate: self)
		try replacement.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
		if capturesSystemAudio {
			try replacement.addStreamOutput(self, type: .audio, sampleHandlerQueue: audioDeliveryQueue)
		}
		if capturesMicrophone {
			guard let microphoneType = SCStreamOutputType(rawValue: microphoneOutputTypeRawValue) else {
				throw NSError(domain: "RecordlyCapture", code: 17, userInfo: [NSLocalizedDescriptionKey: "Microphone stream output type is unavailable"])
			}
			try replacement.addStreamOutput(self, type: microphoneType, sampleHandlerQueue: audioDeliveryQueue)
		}
		return replacement
	}

	private func recoverStream() async {
		// Retry each interruption, not just the first few in a long recording.
		// A new stream must actually deliver video before recovery is successful.
		var lastError: Error = await onCaptureQueue {
			self.streamFailure ?? NSError(domain: "RecordlyCapture", code: 19, userInfo: [NSLocalizedDescriptionKey: "Screen capture stopped"])
		}
		for attempt in 1...3 {
			var candidate: SCStream?
			do {
				try Task.checkCancellation()
				if attempt > 1 { try await Task.sleep(nanoseconds: UInt64(attempt - 1) * 500_000_000) }
				let creation: Result<SCStream, Error> = await onCaptureQueue {
					guard self.isRecording, !self.isFinalizing, self.captureFailure == nil else { return .failure(CancellationError()) }
					self.logCaptureEvent("STREAM_RECOVERING", "attempt \(attempt)")
					return Result {
						let replacement = try self.makeCaptureStream()
						self.stream = replacement
						self.streamHasVideo = false
						self.streamFailure = nil
						return replacement
					}
				}
				let replacement = try creation.get()
				candidate = replacement
				try await replacement.startCapture()
				for _ in 0..<50 {
					try Task.checkCancellation()
					let status: Result<Bool, Error> = await onCaptureQueue {
						guard self.isRecording, !self.isFinalizing, self.captureFailure == nil else { return .failure(CancellationError()) }
						if let error = self.streamFailure { return .failure(error) }
						guard self.stream === replacement, self.streamHasVideo else { return .success(false) }
						self.recoveryTask = nil
						self.logCaptureEvent("STREAM_RECOVERED", "continuing the same recording")
						return .success(true)
					}
					if try status.get() { return }
					try await Task.sleep(nanoseconds: 100_000_000)
				}
				throw NSError(domain: "RecordlyCapture", code: 20, userInfo: [NSLocalizedDescriptionKey: "Replacement screen stream did not deliver video"])
			} catch is CancellationError {
				// Finalization waits for this task, then stops the current candidate.
				return
			} catch {
				lastError = error
				if Task.isCancelled { return }
				// Ignore late callbacks from a failed candidate while stopping it.
				await onCaptureQueue { if self.stream === candidate { self.stream = nil } }
				if let candidate { try? await candidate.stopCapture() }
			}
		}
		await onCaptureQueue {
			self.recoveryTask = nil
			if self.isRecording, !self.isFinalizing {
				self.logCaptureEvent("STREAM_RECOVERY_FAILED", lastError.localizedDescription)
				self.interruptCapture(lastError)
			}
		}
	}


	private func interruptCapture(_ error: Error) {
		guard isRecording, captureFailure == nil else { return }
		captureFailure = error
		let partialPath = outputURL?.path ?? ""
		fputs("CAPTURE_INTERRUPTED: \(error.localizedDescription)\n", stderr)
		fflush(stderr)
		Task {
			let finalization = await self.finalizeCapture(interactive: false)
			print("Recording interrupted. Output path: \(partialPath)")
			fflush(stdout)
			if !finalization.interactiveStopParticipated { exit(1) }
		}
	}

	/// Starts one finalization operation after all previously delivered samples on
	/// the recorder queue have drained. Manual stop and automatic window-close
	/// detection join the same operation instead of racing the asset writers.
	private func finalizeCapture(interactive: Bool) async -> CaptureFinalizationResult {
		await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
			audioDeliveryQueue.async { continuation.resume() }
		}
		return await withCheckedContinuation { continuation in
			queue.async {
				if self.isFinalizing {
					self.interactiveStopParticipated = self.interactiveStopParticipated || interactive
					self.finalizationWaiters.append(continuation)
					return
				}

				guard self.isRecording else {
					continuation.resume(returning: CaptureFinalizationResult(
						outputResult: .failure(NSError(
							domain: "RecordlyCapture",
							code: 9,
							userInfo: [NSLocalizedDescriptionKey: "No recording in progress"]
						)),
						interactiveStopParticipated: interactive
					))
					return
				}

				self.isFinalizing = true
				self.interactiveStopParticipated = interactive
				self.stopTimelineTime = self.recoveryTask == nil && self.captureFailure == nil ? self.timelineTimeOfStop() : nil
				self.stillFrameTimer?.cancel()
				self.stillFrameTimer = nil
				self.isRecording = false
				let pendingRecovery = self.recoveryTask
				self.recoveryTask = nil
				pendingRecovery?.cancel()
				self.windowValidationTask?.cancel()
				self.windowValidationTask = nil
				// Kept running until the last queued crops are checked, so a window that
				// leaves during the wait at stop is still seen.
				let visibilityTimer = self.windowVisibilityTimer
				self.windowVisibilityTimer = nil
				let windowId = self.trackedWindowId
				self.trackedWindowId = nil
				self.finalizationWaiters.append(continuation)

				Task {
					await pendingRecovery?.value
					let outputResult: Result<String, Error>
					do {
						outputResult = .success(try await self.finishCapture(trackedWindowId: windowId))
					} catch {
						outputResult = .failure(error)
					}
					visibilityTimer?.cancel()

					self.queue.async {
						let finalizationResult = CaptureFinalizationResult(
							outputResult: outputResult,
							interactiveStopParticipated: self.interactiveStopParticipated
						)
						let waiters = self.finalizationWaiters
						self.finalizationWaiters.removeAll()
						self.isFinalizing = false
						self.interactiveStopParticipated = false
						for waiter in waiters {
							waiter.resume(returning: finalizationResult)
						}
					}
				}
			}
		}
	}

	private func finishCapture(trackedWindowId: UInt32?) async throws -> String {

		if let activeStream = stream {
			do {
				try await activeStream.stopCapture()
			} catch {
				// Stream may have already been stopped by the system — continue with file finalization
			}
		}
		stream = nil
		let videoEndTime = lastVideoPresentationTime + (lastSampleBuffer.map { frameDuration(for: $0) } ?? .zero)
		let endTime = stopTimelineTime.map { max($0, videoEndTime) } ?? resolvedCaptureEndTime(videoEndTime: videoEndTime)

		// A hide already under way at stop can still invalidate the pending tail.
		if let trackedWindowId, let latest = pendingWindowFrames.last, let videoInput {
			while CMClockGetTime(CMClockGetHostTimeClock()) - latest.received < Self.windowCropDelay {
				observeWindowVisibility(trackedWindowId)
				if pendingWindowFrames.isEmpty { break }
				try? await Task.sleep(nanoseconds: 5_000_000)
			}
			observeWindowVisibility(trackedWindowId)
			for frame in pendingWindowFrames {
				guard await waitUntilReady(videoInput, of: assetWriter), videoInput.append(frame.sample) else { break }
				lastSampleBuffer = frame.sample
			}
		}

		// The tail frame only gives the last captured frame its full duration, so
		// it must never put the file at risk.  Appending to an input whose encoder
		// queue is still backed up — routine after a long high-resolution capture —
		// raises an Objective-C exception that Swift cannot catch, aborting the
		// helper before `finishWriting()` and leaving an mdat with no moov atom:
		// an unplayable recording.  Wait briefly for the queue to drain, then skip
		// the frame rather than lose the recording.
		if let originalBuffer = lastSampleBuffer,
		   let videoInput = videoInput,
		   await waitUntilReady(videoInput, of: assetWriter) {
			let tailDuration = frameDuration(for: originalBuffer)
			let additionalTime = max(lastVideoPresentationTime + tailDuration, endTime - tailDuration)
			let timing = CMSampleTimingInfo(duration: tailDuration, presentationTimeStamp: additionalTime, decodeTimeStamp: originalBuffer.decodeTimeStamp)
			if let additionalSampleBuffer = try? CMSampleBuffer(copying: originalBuffer, withNewTiming: [timing]) {
				videoInput.append(additionalSampleBuffer)
			}
		}

		// No more video is appended after the tail. Close this lane before padding
		// audio: AVAssetWriter can otherwise hold audio readiness waiting for video
		// interleaving, leaving the final audio queue unable to drain.
		if assetWriter?.status == .writing { videoInput?.markAsFinished() }

		// `endSession`, `markAsFinished` and `finishWriting` all raise when the
		// writer is no longer in the `.writing` state (a mid-capture failure, for
		// example a full disk), which would abort the helper the same way.
		var audioFailure: Error?
		for samples in audioSampleQueues.values {
			if let error = await samples.finish(at: endTime) { audioFailure = audioFailure ?? error }
			if samples.silenceFrames > 0 {
				fputs("AUDIO_GAPS: silenceFramesInserted=\(samples.silenceFrames)\n", stderr)
				fflush(stderr)
			}
		}
		for input in [inlineAudioInput, systemAudioInput, microphoneOnlyInput].compactMap({ $0 }) {
			if audioSampleQueues[ObjectIdentifier(input)] == nil {
				audioFailure = audioFailure ?? NSError(domain: "RecordlyCapture", code: 19, userInfo: [NSLocalizedDescriptionKey: "Requested audio stream delivered no samples"])
			}
		}
		audioSampleQueues.removeAll()
		if let assetWriter, assetWriter.status == .writing {
			assetWriter.endSession(atSourceTime: endTime)
			inlineAudioInput?.markAsFinished()
			await assetWriter.finishWriting()
		}

		if let systemAudioWriter, systemAudioWriter.status == .writing {
			systemAudioInput?.markAsFinished()
			await systemAudioWriter.finishWriting()
		}

		if let microphoneOnlyWriter, microphoneOnlyWriter.status == .writing {
			microphoneOnlyInput?.markAsFinished()
			await microphoneOnlyWriter.finishWriting()
		}

		let finalizeFailure: Error? = [assetWriter, systemAudioWriter, microphoneOnlyWriter]
			.compactMap { $0 }
			.compactMap { writer in
				writer.status == .completed
					? nil
					: (writer.error ?? unfinalizedWriterError(status: writer.status))
			}
			.first ?? captureFailure ?? audioFailure
		let path = outputURL?.path ?? ""
		captureFailure = nil
		captureFilter = nil
		captureConfiguration = nil
		cropUpdatePending = false
		cropAppliedAt = nil
		windowPool = nil
		windowTransfer = nil
		pendingWindowFrames.removeAll()
		isTrackedWindowHidden = false
		trackedWindowReturnTime = nil
		streamFailure = nil
		streamHasVideo = false
		stopTimelineTime = nil
		assetWriter = nil
		videoInput = nil
		windowCropDisplayId = nil
		excludedProcessIds.removeAll()
		systemAudioWriter = nil
		systemAudioInput = nil
		microphoneOnlyWriter = nil
		microphoneOnlyInput = nil
		inlineAudioInput = nil
		outputURL = nil
		microphoneOutputURL = nil
		sessionStarted = false
		firstSampleTime = .zero
		firstSystemAudioSampleTime = nil
		firstMicrophoneSampleTime = nil
		lastSystemAudioPresentationTime = .invalid
		lastMicrophonePresentationTime = .invalid
		firstInlineAudioSampleTime = nil
		lastSampleBuffer = nil
		lastVideoPresentationTime = .zero
		lastVideoDuration = .zero
		lastInlineAudioPresentationTime = .invalid
		lastInlineAudioDuration = .zero
		frameCount = 0
		isPaused = false
		pauseStartedHostTime = nil
		lastResumeHostTime = nil
		accumulatedPausedDuration = .zero
		capturesSystemAudio = false
		capturesMicrophone = false
		writesSystemAudioToSeparateTrack = false
		writesMicrophoneToSeparateTrack = false

		// Report a half-written file as a failure instead of handing the editor a
		// path it cannot decode.
		if let finalizeFailure {
			throw finalizeFailure
		}

		return path
	}

	/// Waits briefly for an input's encoder queue to drain.  Returns false when the
	/// input stays backed up or its writer is no longer accepting data, in which
	/// case the caller must skip the append: `AVAssetWriterInput.append` raises an
	/// uncatchable Objective-C exception in both cases.
	private func waitUntilReady(_ input: AVAssetWriterInput, of writer: AVAssetWriter?) async -> Bool {
		guard let writer else { return false }

		var attemptsRemaining = writerReadinessPollAttempts
		while writer.status == .writing {
			if input.isReadyForMoreMediaData {
				return true
			}
			guard attemptsRemaining > 0 else { return false }
			attemptsRemaining -= 1
			do {
				try await Task.sleep(nanoseconds: writerReadinessPollInterval)
			} catch is CancellationError {
				return false
			} catch {
				return false
			}
		}

		return false
	}

	private func unfinalizedWriterError(status: AVAssetWriter.Status) -> Error {
		NSError(domain: "RecordlyCapture", code: 10, userInfo: [
			NSLocalizedDescriptionKey: "Recording could not be finalized (writer status \(status.rawValue))",
		])
	}

	private func adjustedPresentationTime(for sampleBuffer: CMSampleBuffer, outputType: SCStreamOutputType) -> CMTime? {
		if isPaused {
			return nil
		}

		let sampleTime = sampleBuffer.presentationTimeStamp
		if let lastResumeHostTime, CMTimeCompare(sampleTime, lastResumeHostTime) < 0 {
			return nil
		}

		if outputType == .screen {
			if firstSampleTime == .zero {
				firstSampleTime = sampleTime
			}
		}

		// Use video's first sample time as the common time base for ALL tracks.
		// This ensures audio files contain leading silence when audio hardware
		// delivers its first sample after the first video frame (e.g. iPhone mic
		// over Continuity Camera can lag 1-2 seconds behind).
		if firstSampleTime == .zero {
			// Video hasn't started yet — drop this audio sample to avoid
			// negative timestamps.
			return nil
		}

		let presentationTime = sampleTime - firstSampleTime - accumulatedPausedDuration
		// Audio buffers can straddle the first video frame. Preserve their signed
		// start so AudioSampleQueue trims only pre-origin samples; clamping here
		// shifts that speech forward and overlaps the next packet.
		return outputType == .screen ? max(.zero, presentationTime) : presentationTime
	}

	/// ScreenCaptureKit sends no frames while the screen does not change, so a still
	/// stretch would end the video early and cut off the audio recorded over it.
	private func startStillFrameTimer() {
		stillFrameTimer?.cancel()
		let timer = DispatchSource.makeTimerSource(queue: queue)
		timer.schedule(deadline: .now() + 1.0 / 2, repeating: 1.0 / 2)
		timer.setEventHandler { [weak self] in
			self?.appendStillFrameIfIdle()
		}
		timer.resume()
		stillFrameTimer = timer
	}

	/// Writes the last frame again once the screen has been still for a second. The
	/// repeat is stamped slightly in the past, so a real frame still on its way stays
	/// newer than it. Runs on the recorder queue.
	private func appendStillFrameIfIdle() {
		if isRecording, let id = trackedWindowId {
			observeWindowVisibility(id)
			writePendingWindowFrames(now: CMClockGetTime(CMClockGetHostTimeClock()))
			guard pendingWindowFrames.isEmpty else { return }
		}
		guard isRecording, recoveryTask == nil, captureFailure == nil, frameCount > 0, !isPaused,
			  let lastSampleBuffer,
			  let videoInput,
			  assetWriter?.status == .writing,
			  videoInput.isReadyForMoreMediaData,
			  let now = timelineTime(atHostTime: CMClockGetTime(CMClockGetHostTimeClock())) else { return }
		let repeatTime = now - CMTime(seconds: 0.1, preferredTimescale: 600)
		guard CMTimeCompare(repeatTime - lastVideoPresentationTime, CMTime(seconds: 1, preferredTimescale: 600)) >= 0 else { return }
		let timing = CMSampleTimingInfo(duration: lastSampleBuffer.duration, presentationTimeStamp: repeatTime, decodeTimeStamp: lastSampleBuffer.decodeTimeStamp)
		guard let repeated = try? CMSampleBuffer(copying: lastSampleBuffer, withNewTiming: [timing]) else { return }
		if videoInput.append(repeated) {
			lastVideoPresentationTime = repeatTime
		}
	}

	/// Where the recording ends: now, or where it was paused. Nil before the first frame.
	private func timelineTimeOfStop() -> CMTime? {
		let stopHostTime = isPaused ? pauseStartedHostTime : CMClockGetTime(CMClockGetHostTimeClock())
		return stopHostTime.flatMap { timelineTime(atHostTime: $0) }
	}

	/// Maps a host clock time onto the recording timeline, as `adjustedPresentationTime`
	/// does for sample timestamps.
	private func timelineTime(atHostTime hostTime: CMTime) -> CMTime? {
		guard firstSampleTime != .zero else { return nil }
		return max(.zero, hostTime - firstSampleTime - accumulatedPausedDuration)
	}

	private func frameDuration(for sampleBuffer: CMSampleBuffer) -> CMTime {
		if sampleBuffer.duration.isValid && sampleBuffer.duration > .zero {
			return sampleBuffer.duration
		}

		if lastVideoDuration.isValid && lastVideoDuration > .zero {
			return lastVideoDuration
		}

		return CMTime(value: 1, timescale: CMTimeScale(captureFPS))
	}

	private func latestInlineAudioEndTime() -> CMTime {
		guard lastInlineAudioPresentationTime.isValid else {
			return .invalid
		}

		if lastInlineAudioDuration.isValid && lastInlineAudioDuration > .zero {
			return lastInlineAudioPresentationTime + lastInlineAudioDuration
		}

		return lastInlineAudioPresentationTime
	}

	private func resolvedCaptureEndTime(videoEndTime: CMTime) -> CMTime {
		let inlineAudioEndTime = latestInlineAudioEndTime()
		guard inlineAudioEndTime.isValid else {
			return videoEndTime
		}

		if CMTimeCompare(inlineAudioEndTime, videoEndTime) <= 0 {
			return videoEndTime
		}

		// Prevent a stray inline-audio timestamp from forcing finishWriting
		// to finalize an arbitrarily long tail.
		let tailExtension = CMTimeSubtract(inlineAudioEndTime, videoEndTime)
		return videoEndTime + CMTimeMinimum(tailExtension, maxInlineAudioTailExtension)
	}

	private func appendAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer, to input: AVAssetWriterInput, of writer: AVAssetWriter?, firstSampleTime: inout CMTime?, lastPresentationTime: inout CMTime, presentationTime: CMTime) {
		guard let writer else { return }
		guard writer.status == .writing else {
			interruptCapture(writer.error ?? unfinalizedWriterError(status: writer.status))
			return
		}
		guard !lastPresentationTime.isValid || CMTimeCompare(presentationTime, lastPresentationTime) > 0 else { return }
		let key = ObjectIdentifier(input)
		let samples: AudioSampleQueue
		if let existing = audioSampleQueues[key] {
			samples = existing
		} else {
			samples = AudioSampleQueue(
				isReady: { [weak writer] in writer?.status == .writing && input.isReadyForMoreMediaData },
				canWrite: { [weak writer] in writer?.status == .writing },
				append: { [weak writer] sample in
					guard writer?.status == .writing, input.isReadyForMoreMediaData else { return false }
					return input.append(sample)
				})
			audioSampleQueues[key] = samples
		}
		samples.enqueue(sampleBuffer, at: presentationTime)
		if let error = samples.failure { interruptCapture(error) }
		if firstSampleTime == nil { firstSampleTime = presentationTime }
		// Track offered time, including queued samples, when calculating the MP4 tail.
		lastPresentationTime = presentationTime
		if input === inlineAudioInput { lastInlineAudioDuration = sampleBuffer.duration }
	}

	static func videoCompressionSettings(width: Int, height: Int, fps: Int) -> [String: Any] {
		let pixelsPerSecond = Double(width) * Double(height) * Double(fps)
		return [
			AVVideoAverageBitRateKey: max(8_000_000, Int((pixelsPerSecond * 0.15).rounded())),
			AVVideoExpectedSourceFrameRateKey: fps,
			AVVideoMaxKeyFrameIntervalDurationKey: 2,
		]
	}

	private static func audioOutputSettings(bitRate: Int) -> [String: Any] {
		[
			AVFormatIDKey: kAudioFormatMPEG4AAC,
			AVSampleRateKey: 48_000,
			AVNumberOfChannelsKey: 2,
			AVEncoderBitRateKey: bitRate,
		]
	}

	private static func resolveMicrophoneCaptureDeviceID(config: CaptureConfig) -> String? {
		matchMicrophoneCaptureDeviceID(label: config.microphoneLabel, deviceId: config.microphoneDeviceId,
			devices: AVCaptureDevice.devices(for: .audio).map { (name: $0.localizedName, uniqueID: $0.uniqueID) })
	}

	private func supportsNativeMicrophoneCapture(streamConfig: SCStreamConfiguration) -> Bool {
		let supportsConfigSelector = streamConfig.responds(to: Selector(("setCaptureMicrophone:")))
		let supportsDeviceSelector = streamConfig.responds(to: Selector(("setMicrophoneCaptureDeviceID:")))
		let supportsOutputType = SCStreamOutputType(rawValue: microphoneOutputTypeRawValue) != nil
		return supportsConfigSelector && supportsDeviceSelector && supportsOutputType
	}

	func updateHudExclusions(_ processIds: [Int32]) async throws {
		// Finish any in-flight display migration before replacing its filter.
		let validation = windowValidationTask
		validation?.cancel()
		await validation?.value
		defer { if isRecording { startWindowValidationIfNeeded() } }
		guard isRecording, let displayId = windowCropDisplayId ?? captureDisplayId else {
			throw NSError(domain: "RecordlyCapture", code: 19, userInfo: [NSLocalizedDescriptionKey: "No active capture display"])
		}
		let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
		guard let display = content.displays.first(where: { $0.displayID == displayId }) else {
			throw NSError(domain: "RecordlyCapture", code: 20, userInfo: [NSLocalizedDescriptionKey: "Capture display unavailable"])
		}
		let exclusions = Set(processIds)
		let filter = SCContentFilter(display: display, excludingApplications: content.applications.filter {
			exclusions.contains($0.processID)
		}, exceptingWindows: [])
		// Publish the desired filter before awaiting the OS update. A stream
		// replaced in the meantime must inherit the current HUD exclusions.
		let activeStream = await onCaptureQueue { () -> SCStream? in
			guard self.isRecording, !self.isFinalizing else { return nil }
			self.captureFilter = filter
			self.excludedProcessIds = exclusions
			return self.stream
		}
		if let activeStream { try await activeStream.updateContentFilter(filter) }
	}

	private static func isWindowOnScreen(_ windowId: UInt32) -> Bool {
		let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowId) as? [[String: Any]]
		return info?.first?[kCGWindowIsOnscreen as String] as? Bool ?? false
	}

	// A restored static window may produce no more stream callbacks after its
	// animation. Wait for it to settle, then sample the same display and crop.
	private func refreshRestoredWindow(_ id: UInt32) async {
		let request = await onCaptureQueue { () -> (SCStream, SCContentFilter, SCStreamConfiguration, CMTime)? in
			guard self.isRecording, !self.isFinalizing, !self.isPaused, !self.cropUpdatePending,
				  self.recoveryTask == nil, let stream = self.stream, let filter = self.captureFilter,
				  let config = self.captureConfiguration else { return nil }
			self.observeWindowVisibility(id)
			guard self.isTrackedWindowHidden, Self.isWindowOnScreen(id) else { return nil }
			let now = CMClockGetTime(CMClockGetHostTimeClock())
			guard let returnedAt = self.trackedWindowReturnTime else {
				self.trackedWindowReturnTime = now
				return nil
			}
			guard self.frameCount > 0, (now - returnedAt).seconds >= 2 else { return nil }
			let snapshot = SCStreamConfiguration()
			snapshot.width = config.width
			snapshot.height = config.height
			snapshot.sourceRect = config.sourceRect
			snapshot.pixelFormat = config.pixelFormat
			snapshot.colorSpaceName = config.colorSpaceName
			snapshot.colorMatrix = config.colorMatrix
			snapshot.showsCursor = false
			return (stream, filter, snapshot, returnedAt)
		}
		guard let (stream, filter, snapshot, returnedAt) = request,
			  let sample = try? await SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: snapshot),
			  !Task.isCancelled else { return }
		await onCaptureQueue {
			guard self.isRecording, !self.isFinalizing, !self.isPaused, !self.cropUpdatePending,
				  self.isTrackedWindowHidden, self.recoveryTask == nil, self.stream === stream, self.captureFilter === filter,
				  self.trackedWindowReturnTime == returnedAt, self.captureConfiguration?.sourceRect == snapshot.sourceRect,
				  !self.windowLeftScreen.withLock({ $0 }), Self.isWindowOnScreen(id),
				  let time = self.timelineTime(atHostTime: CMClockGetTime(CMClockGetHostTimeClock())) else { return }
			self.isTrackedWindowHidden = false
			if self.enqueueWindowFrame(sample, at: time) {
				self.trackedWindowReturnTime = nil
			} else {
				self.isTrackedWindowHidden = true
			}
		}
	}

	/// `applied` is the crop a stream is known to use, and that stream. Without it, the first
	/// poll applies the current crop, since an earlier update may have failed.
	private func startWindowValidationIfNeeded(applied startingCrop: (sourceRect: CGRect, stream: SCStream)? = nil) {
		guard let trackedWindowId else {
			windowValidationTask?.cancel()
			windowValidationTask = nil
			return
		}

		windowValidationTask?.cancel()
		windowValidationTask = Task.detached(priority: .utility) { [weak self] in
			guard let self else { return }
			// A crop counts as applied only while the stream it went to is the live one.
			// Recovery builds a replacement from the shared configuration, which can hold
			// a crop whose update failed, so a replacement always gets the current crop.
			var appliedSourceRect = startingCrop?.sourceRect
			weak var appliedStream: SCStream? = startingCrop?.stream
			while !Task.isCancelled {
				try? await Task.sleep(nanoseconds: 500_000_000)
				if Task.isCancelled { return }
				guard self.isRecording else { return }

				let availableContent: SCShareableContent
				do {
					availableContent = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
				} catch {
					continue
				}

				guard !Task.isCancelled else { return }
				// Only a closed window ends the recording. A minimized window or one on
				// another Space is still listed, just not on screen.
				guard let window = availableContent.windows.first(where: { $0.windowID == trackedWindowId }) else {
					print("WINDOW_UNAVAILABLE")
					fflush(stdout)
					let finalization = await self.finalizeCapture(interactive: false)
					if finalization.interactiveStopParticipated {
						return
					}
					do {
						let outputPath = try finalization.outputResult.get()
						print("Recording stopped. Output path: \(outputPath)")
						fflush(stdout)
						exit(0)
					} catch {
						fputs("Error stopping capture: \(error.localizedDescription)\n", stderr)
						fflush(stderr)
						exit(1)
					}
					return
				}

				// An off-screen window keeps its last frame, so leave the crop as it is.
				guard window.isOnScreen else {
					await self.onCaptureQueue {
						if self.isRecording { self.markTrackedWindowHidden() }
					}
					continue
				}

				guard let display = Self.captureDisplay(for: window.frame, from: availableContent.displays) else {
					continue
				}
				let captureRect = window.frame.intersection(display.frame)
				guard captureRect.width > 0, captureRect.height > 0 else { continue }
				let sourceRect = Self.sourceRect(
					for: captureRect,
					on: display,
					scale: Self.scaleFactor(for: display.displayID)
				)

				let cropMoved = appliedSourceRect.map { !Self.rect(sourceRect, isCloseTo: $0) } ?? true
				let lastStream = appliedStream
				let update = await self.onCaptureQueue { () -> (SCStream, SCStreamConfiguration, SCContentFilter?)? in
					guard self.isRecording, !self.isFinalizing,
						  let configuration = self.captureConfiguration,
						  let activeStream = self.stream else { return nil }
					// Retry both operations after a failure, even if the window moved back.
					let needsFilter = self.cropUpdatePending || self.windowCropDisplayId != display.displayID
					guard needsFilter || cropMoved || activeStream !== lastStream else { return nil }
					self.cropUpdatePending = true
					// Frames received since the last poll may show the previous location.
					if needsFilter || !Self.rect(configuration.sourceRect, isCloseTo: sourceRect) {
						self.pendingWindowFrames.removeAll()
						self.trackedWindowReturnTime = nil
					}
					let filter = needsFilter ? SCContentFilter(
						display: display,
						excludingApplications: availableContent.applications.filter {
							self.excludedProcessIds.contains($0.processID)
						},
						exceptingWindows: []
					) : nil
					// Recovery must inherit a matched filter and crop, never half an update.
					if let filter { self.captureFilter = filter }
					self.windowCropDisplayId = display.displayID
					configuration.sourceRect = sourceRect
					return (activeStream, configuration, filter)
				}
				if let (activeStream, configuration, filter) = update {
					do {
						if let filter { try await activeStream.updateContentFilter(filter) }
						try await activeStream.updateConfiguration(configuration)
						await self.onCaptureQueue {
							guard self.stream === activeStream else { return }
							self.cropAppliedAt = CMClockGetTime(CMClockGetHostTimeClock())
							self.cropUpdatePending = false
						}
						appliedSourceRect = sourceRect
						appliedStream = activeStream
					} catch {
						// Keep repeating the last safe frame until a complete update succeeds.
						continue
					}
				}
				await self.refreshRestoredWindow(trackedWindowId)
			}
		}
	}

	/// `sourceRect` is in points from the display's top-left corner. Its edges sit on
	/// whole pixels and its size is an even number of pixels, so the recording holds the
	/// screen's own pixels instead of a resampled copy.
	private static func sourceRect(for captureRect: CGRect, on display: SCDisplay, scale: Int) -> CGRect {
		let pixelsPerPoint = CGFloat(scale)
		let local = captureRect.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
		let left = (local.minX * pixelsPerPoint).rounded()
		let top = (local.minY * pixelsPerPoint).rounded()
		let width = max(2, Int((local.maxX * pixelsPerPoint).rounded() - left) & ~1)
		let height = max(2, Int((local.maxY * pixelsPerPoint).rounded() - top) & ~1)
		return CGRect(
			x: left / pixelsPerPoint,
			y: top / pixelsPerPoint,
			width: CGFloat(width) / pixelsPerPoint,
			height: CGFloat(height) / pixelsPerPoint
		)
	}

	private static func rect(_ lhs: CGRect, isCloseTo rhs: CGRect) -> Bool {
		abs(lhs.minX - rhs.minX) < 0.25 && abs(lhs.minY - rhs.minY) < 0.25
			&& abs(lhs.width - rhs.width) < 0.25 && abs(lhs.height - rhs.height) < 0.25
	}

	private static func captureDisplay(for frame: CGRect, from displays: [SCDisplay]) -> SCDisplay? {
		let midpoint = CGPoint(x: frame.midX, y: frame.midY)
		return displays.first(where: { $0.frame.contains(midpoint) })
			?? displays.filter { $0.frame.intersects(frame) }.max {
				$0.frame.intersection(frame).width * $0.frame.intersection(frame).height
					< $1.frame.intersection(frame).width * $1.frame.intersection(frame).height
			}
	}

	private static func scaleFactor(for displayId: CGDirectDisplayID) -> Int {
		guard let mode = CGDisplayCopyDisplayMode(displayId) else {
			return 1
		}
		return max(1, mode.pixelWidth / max(1, mode.width))
	}
}

final class RecorderService {
	private let recorder = ScreenCaptureRecorder()
	private let queue = DispatchQueue(label: "recordly.screencapturekit.commands")
	private let completionGroup = DispatchGroup()
	private var succeeded = true
	// Accessed only by serialized command operations.
	private var captureStarted = false

	private func enqueue(_ operation: @escaping () async -> Void) {
		queue.async {
			let semaphore = DispatchSemaphore(value: 0)
			Task {
				await operation()
				semaphore.signal()
			}
			semaphore.wait()
		}
	}

	func start(configJSON: String) {
		completionGroup.enter()
		enqueue {
			do {
				try await self.recorder.startCapture(configJSON: configJSON)
				self.captureStarted = true
			} catch {
				self.succeeded = false
				fputs("Error starting capture: \(error.localizedDescription)\n", stderr)
				fflush(stderr)
				self.completionGroup.leave()
			}
		}
	}

	func stop() {
		enqueue {
			// Failed startup already releases completionGroup. EOF must not do it again.
			guard self.captureStarted else { return }
			self.captureStarted = false
			do {
				let outputPath = try await self.recorder.stopCapture()
				print("Recording stopped. Output path: \(outputPath)")
				fflush(stdout)
				self.completionGroup.leave()
			} catch {
				self.succeeded = false
				fputs("Error stopping capture: \(error.localizedDescription)\n", stderr)
				fflush(stderr)
				self.completionGroup.leave()
			}
		}
	}

	func pause() {
		enqueue {
			if await self.recorder.pauseCapture() {
				print("Recording paused")
				fflush(stdout)
			}
		}
	}

	func resume() {
		enqueue {
			if await self.recorder.resumeCapture() {
				print("Recording resumed")
				fflush(stdout)
			}
		}
	}

	func waitUntilFinished() -> Bool {
		completionGroup.wait()
		return succeeded
	}

	func updateHudExclusions(_ processIds: [Int32], commandId: String? = nil) {
		enqueue {
			do {
				try await self.recorder.updateHudExclusions(processIds)
				print("HUD capture filter updated" + (commandId.map { " " + $0 } ?? ""))
				fflush(stdout)
			} catch {
				fputs("Error updating HUD capture filter: \(error.localizedDescription)\n", stderr)
				fflush(stderr)
			}
		}
	}
}

guard CommandLine.arguments.count >= 2 else {
	fputs("Missing config JSON\n", stderr)
	fflush(stderr)
	exit(1)
}

// Force CoreGraphics Services initialization on the main thread.
// ScreenCaptureKit still requires CoreGraphics Services to be initialized in a CLI tool.
let _ = CGMainDisplayID()

// Pre-flight check: ensure screen recording permission is granted before
// attempting capture. On macOS 15+, a one-session grant may expire after the
// parent app restarts.  CGRequestScreenCaptureAccess() will trigger the
// system-level permission dialog (or open System Settings) when not yet granted.
if !CGPreflightScreenCaptureAccess() {
	let granted = CGRequestScreenCaptureAccess()
	if !granted {
		fputs("SCREEN_RECORDING_PERMISSION_DENIED\n", stderr)
		fflush(stderr)
		exit(1)
	}
}

// Pre-flight check for microphone access when mic capture is requested.
if let configData = CommandLine.arguments[1].data(using: .utf8),
   let config = try? JSONDecoder().decode(CaptureConfig.self, from: configData),
   config.capturesMicrophone == true {
	switch AVCaptureDevice.authorizationStatus(for: .audio) {
	case .authorized:
		break
	case .notDetermined:
		let sem = DispatchSemaphore(value: 0)
		AVCaptureDevice.requestAccess(for: .audio) { _ in sem.signal() }
		sem.wait()
		if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
			fputs("MICROPHONE_PERMISSION_DENIED\n", stderr)
			fflush(stderr)
			exit(1)
		}
	default:
		fputs("MICROPHONE_PERMISSION_DENIED\n", stderr)
		fflush(stderr)
		exit(1)
	}
}

let service = RecorderService()
service.start(configJSON: CommandLine.arguments[1])

struct HudExclusionCommand: Decodable {
	let commandId: String
	let processIds: [Int32]
}

DispatchQueue.global(qos: .utility).async {
	while let rawInput = readLine(strippingNewline: true) {
		let input = rawInput.lowercased()
		if input.hasPrefix("hud-exclusions "),
		   let data = String(rawInput.dropFirst("hud-exclusions ".count)).data(using: .utf8) {
			if let command = try? JSONDecoder().decode(HudExclusionCommand.self, from: data),
			   UUID(uuidString: command.commandId) != nil {
				service.updateHudExclusions(command.processIds, commandId: command.commandId)
			} else if let processIds = try? JSONDecoder().decode([Int32].self, from: data) {
				service.updateHudExclusions(processIds)
			}
			continue
		}
		if input == "pause" {
			service.pause()
			continue
		}

		if input == "resume" {
			service.resume()
			continue
		}

		if input == "stop" {
			break
		}
	}
	// EOF means the Electron parent exited or restarted. Finalize and release
	// capture devices just as we do for an explicit stop command.
	service.stop()
}

if !service.waitUntilFinished() {
	exit(1)
}
