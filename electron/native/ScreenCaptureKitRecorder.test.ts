import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const recorderSource = readFileSync(
	fileURLToPath(new URL("./ScreenCaptureKitRecorder.swift", import.meta.url)),
	"utf8",
);

describe("ScreenCaptureKitRecorder finalization coordination", () => {
	it("finalizes on parent pipe closure as well as an explicit stop, exactly once", () => {
		const loopStart = recorderSource.search(/while let [A-Za-z_]\w* = readLine\(/);
		expect(loopStart).toBeGreaterThanOrEqual(0);
		const commandLoop = recorderSource.slice(loopStart);
		expect(commandLoop).toMatch(
			/if input == "stop"\s*\{\s*break\s*\}\s*\}\s*\/\/.*?service\.stop\(\)/s,
		);
		expect(commandLoop.match(/service\.stop\(\)/g)).toHaveLength(1);
	});

	it("marks manual stops as participants in the shared finalization", () => {
		expect(recorderSource).toContain("finalizeCapture(interactive: true)");
		expect(recorderSource).toContain("finalization.outputResult.get()");
		expect(recorderSource).toContain(
			"self.interactiveStopParticipated = self.interactiveStopParticipated || interactive",
		);
	});

	it("does not let automatic window-close exit preempt a joined manual stop", () => {
		expect(recorderSource).toContain("self.finalizeCapture(interactive: false)");
		expect(recorderSource).toMatch(
			/if finalization\.interactiveStopParticipated\s*\{\s*return\s*\}/,
		);
	});
});

describe("ScreenCaptureKitRecorder resume timing", () => {
	it("computes pause duration on resume, rejects pre-resume samples, and anchors audio to first video frame", () => {
		expect(recorderSource).toContain(
			"let resumedHostTime = CMClockGetTime(CMClockGetHostTimeClock())",
		);
		expect(recorderSource).toContain(
			"if let lastResumeHostTime, CMTimeCompare(sampleTime, lastResumeHostTime) < 0",
		);
		expect(recorderSource).toContain("if firstSampleTime == .zero");
		expect(recorderSource).not.toContain("pendingResumeAdjustment");
	});

	it("drops non-monotonic video and audio samples", () => {
		expect(recorderSource).toContain(
			"CMTimeCompare(presentationTime, lastVideoPresentationTime) <= 0",
		);
		expect(recorderSource).toContain(
			"CMTimeCompare(presentationTime, lastPresentationTime) > 0",
		);
	});
});

describe("ScreenCaptureKitRecorder colour metadata", () => {
	it("asks ScreenCaptureKit for BT.709-compatible video-range frames", () => {
		expect(recorderSource).toContain(
			"streamConfig.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange",
		);
		expect(recorderSource).toContain("streamConfig.colorSpaceName = CGColorSpace.sRGB");
		expect(recorderSource).toContain(
			"streamConfig.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2",
		);
		expect(recorderSource).toContain("kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange");
		expect(recorderSource).toContain("sourceFormatHint: sourceVideoFormat");
		expect(recorderSource).not.toContain("videoCodecType: .h264");
	});

	it("writes sRGB transfer on macOS 15 and up, with Rec.709 transfer on older builds", () => {
		expect(recorderSource).toContain("AVVideoColorPropertiesKey");
		expect(recorderSource).toContain("AVVideoColorPrimaries_ITU_R_709_2");
		expect(recorderSource).toMatch(
			/if #available\(macOS 15\.0, \*\) \{\s*transferFunction = AVVideoTransferFunction_IEC_sRGB\s*\} else \{\s*transferFunction = AVVideoTransferFunction_ITU_R_709_2/,
		);
		expect(recorderSource).toContain("AVVideoTransferFunctionKey: transferFunction");
		expect(recorderSource).toContain("AVVideoYCbCrMatrix_ITU_R_709_2");
	});

	it("describes captured sRGB pixels before handing them to the writer", () => {
		const display = recorderSource.slice(
			recorderSource.indexOf("private func retimeDisplayFrame("),
			recorderSource.indexOf("func stream(_ stream: SCStream, didStopWithError"),
		);
		expect(display).toContain(
			"source, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_sRGB",
		);
		expect(display).toContain("CMVideoFormatDescription(imageBuffer: source)");
		expect(display).toContain("CMSampleBuffer(imageBuffer: source, formatDescription: format");
		expect(recorderSource).toContain("accepted = videoInput.append(retimed) ? retimed : nil");
		expect(recorderSource).toContain("lastSampleBuffer = accepted");
	});
});

describe("ScreenCaptureKitRecorder window capture", () => {
	it("records the display and has ScreenCaptureKit crop it to the selected window bounds", () => {
		expect(recorderSource).not.toContain("desktopIndependentWindow");
		expect(recorderSource).not.toContain("CIContext");
		expect(recorderSource).toContain(
			"requestedFrame = CGRect(x: x, y: y, width: width, height: height)",
		);
		expect(recorderSource).toContain(
			"let captureRect = visibleFrame.intersection(display.frame)",
		);
		expect(recorderSource).toContain(
			"let sourceRect = Self.sourceRect(for: captureRect, on: display, scale: scaleFactor)",
		);
		expect(recorderSource).toContain("streamConfig.sourceRect = sourceRect");
	});

	it("crops on whole pixels to an even size, so nothing is scaled", () => {
		expect(recorderSource).toMatch(/let width = max\(2, Int\(.*\) & ~1\)/);
		expect(recorderSource).toMatch(/let height = max\(2, Int\(.*\) & ~1\)/);
		expect(recorderSource).toContain(
			"outputWidth = Int((sourceRect.width * CGFloat(scaleFactor)).rounded())",
		);
	});

	it("records a fixed area of a display through the same crop", () => {
		expect(recorderSource).toContain("let regionX: Double?");
		expect(recorderSource).toContain("} else if let x = config.regionX,");
	});

	it("refreshes the crop and capture display while the window moves or resizes", () => {
		expect(recorderSource).toContain(
			"guard let display = Self.captureDisplay(for: window.frame",
		);
		expect(recorderSource).toContain("try await activeStream.updateContentFilter(filter)");
		expect(recorderSource).toContain("configuration.sourceRect = sourceRect");
		expect(recorderSource).toContain(
			"try await activeStream.updateConfiguration(configuration)",
		);
	});

	it("holds video through failed display migrations and rejects late frames", () => {
		const migration = recorderSource.slice(recorderSource.indexOf("let cropMoved ="));
		expect(migration).toMatch(
			/cropUpdatePending = true.*updateContentFilter.*updateConfiguration.*guard self.stream === activeStream.*cropAppliedAt = CMClockGetTime.*cropUpdatePending = false.*catch/s,
		);
		expect(migration).toContain("self.cropUpdatePending || self.windowCropDisplayId");
		expect(recorderSource).toMatch(
			/stream === self.stream.*guard !cropUpdatePending.*CMTimeCompare\(sampleBuffer.presentationTimeStamp, cropAppliedAt\) < 0.*handleSampleBuffer/s,
		);
	});

	it("re-applies the crop to a stream that recovery replaced", () => {
		expect(recorderSource).toContain(
			"startWindowValidationIfNeeded(applied: (streamConfig.sourceRect, stream))",
		);
		expect(recorderSource).toContain(
			"guard needsFilter || cropMoved || activeStream !== lastStream else { return nil }",
		);
		expect(recorderSource).toContain("appliedStream = activeStream");
	});
	it("stops only when the window closes, not when it is minimized or on another Space", () => {
		const validation = recorderSource.slice(
			recorderSource.indexOf("private func startWindowValidationIfNeeded"),
		);
		expect(validation).toContain(
			"SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)",
		);
		expect(validation).not.toContain("onScreenWindowsOnly: true");
		expect(validation).toMatch(
			/guard window.isOnScreen else .*markTrackedWindowHidden.*continue/s,
		);
	});

	it("uses the same crop for a static restore and rejects an obsolete result", () => {
		const refresh = recorderSource.slice(
			recorderSource.indexOf("private func refreshRestoredWindow"),
			recorderSource.indexOf("private func startWindowValidationIfNeeded"),
		);
		expect(refresh).toContain("snapshot.sourceRect = config.sourceRect");
		expect(refresh).toMatch(
			/SCScreenshotManager.captureSampleBuffer.*stream === stream.*captureFilter === filter.*trackedWindowReturnTime == returnedAt.*sourceRect == snapshot.sourceRect.*windowLeftScreen.*isWindowOnScreen.*enqueueWindowFrame/s,
		);
		expect(recorderSource).toContain("await self.refreshRestoredWindow(trackedWindowId)");
	});

	it("watches for hides during still periods and through the final drain", () => {
		expect(recorderSource).toContain(
			"DispatchSource.makeTimerSource(queue: windowVisibilityQueue)",
		);
		expect(recorderSource).toContain("[.optionIncludingWindow], windowId");
		expect(recorderSource).toMatch(/try await self.finishCapture.*visibilityTimer\?\.cancel/s);
		const finish = recorderSource.slice(recorderSource.indexOf("private func finishCapture"));
		expect(finish).toMatch(
			/while .*latest.received.*observeWindowVisibility.*for frame in pendingWindowFrames.*if let originalBuffer = lastSampleBuffer/s,
		);
	});
});

describe("ScreenCaptureKitRecorder first frame timing", () => {
	const callback = recorderSource.slice(
		recorderSource.indexOf("func stream(_ stream:"),
		recorderSource.indexOf("private func retimeDisplayFrame("),
	);
	it("validates a complete frame and writer readiness before setting time zero", () => {
		const clock = callback.indexOf("adjustedPresentationTime(for:");
		expect(clock).toBeGreaterThan(callback.indexOf("status == .complete"));
		expect(clock).toBeGreaterThan(callback.indexOf("videoInput.isReadyForMoreMediaData"));
	});
	it("resets the origin after a rejected first frame and gates audio on accepted video", () => {
		expect(callback).toMatch(
			/guard let accepted else \{[\s\S]*?if frameCount == 0\s*\{\s*firstSampleTime = \.zero/,
		);
		const audioGuard = callback.indexOf("guard frameCount > 0,");
		expect(audioGuard).toBeGreaterThan(0);
		expect(audioGuard).toBeLessThan(callback.indexOf("if outputType == .audio"));
	});
});
