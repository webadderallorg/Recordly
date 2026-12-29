import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioRegion, SpeedRegion, ZoomRegion } from "@/components/video-editor/types";
import {
	computePaddedLayout,
	scalePreviewBorderRadius,
} from "@/components/video-editor/videoPlayback/layoutUtils";
import { METAL_FRAME_FLOATS } from "@/shared/metalFrame";
import { getNativeStaticLayoutSkipReasons } from "./modernNativeStaticEligibility";
import { ModernVideoExporter } from "./modernVideoExporter";
import { exporterInternals } from "./modernVideoExporter.testSupport";
import { NativeStaticLayoutBackgroundAssets } from "./nativeStaticLayoutBackground";
import { roundNativeStaticLayoutContentSize } from "./nativeStaticLayoutGeometry";
import type { DecodedVideoInfo } from "./streamingDecoder";

const telemetryLayout = computePaddedLayout({
	width: 1920,
	height: 1080,
	padding: 0,
	cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	videoWidth: 1920,
	videoHeight: 1080,
});
const videoInfo: DecodedVideoInfo = {
	width: 1920,
	height: 1080,
	duration: 60,
	streamDuration: 60,
	frameRate: 30,
	codec: "h264",
	hasAudio: true,
	audioCodec: "aac",
	audioSampleRate: 48000,
};
function createExporter(overrides: Record<string, unknown> = {}) {
	vi.stubGlobal("window", {
		electronAPI: {
			nativeStaticLayoutExport: vi.fn(),
			nativeStaticLayoutExportCancel: vi.fn(),
		},
	});
	return new ModernVideoExporter({
		videoUrl: "file:///recording.mp4",
		width: 1920,
		height: 1080,
		frameRate: 30,
		bitrate: 8000000,
		wallpaper: "#101010",
		padding: 0,
		borderRadius: 0,
		backgroundBlur: 0,
		shadowIntensity: 0,
		showShadow: false,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		experimentalNativeExport: true,
		...overrides,
	} as never);
}
afterEach(() => {
	vi.unstubAllGlobals();
});
describe("ModernVideoExporter native static-layout eligibility", () => {
	it("discards completed native output when cancellation wins the handoff", async () => {
		const exporter = createExporter({ nativeMetalExport: true });
		const { session, operations } = exporterInternals(exporter);
		const discard = vi.fn().mockResolvedValue({ success: true });
		Object.assign(window.electronAPI, {
			metalExportEnabled: true,
			discardExportedTemp: discard,
		});
		vi.mocked(window.electronAPI.nativeStaticLayoutExport).mockImplementationOnce(async () => {
			session.cancelled = true;
			return { success: true, tempPath: "/tmp/finished.mp4" };
		});
		await expect(
			operations.tryExportNativeStaticLayout(videoInfo, { audioMode: "none" }, 60, 1800),
		).resolves.toMatchObject({ success: false, error: "Export cancelled" });
		expect(discard).toHaveBeenCalledExactlyOnceWith("/tmp/finished.mp4");
	});

	it.each([
		"details",
		"no-error",
		"missing-path",
	] as const)("retains a safe unavailable native-attempt reason for %s", async (mode) => {
		const onDiagnostic = vi.fn();
		const exporter = createExporter({ nativeMetalExport: true, onDiagnostic });
		Object.assign(window.electronAPI, { metalExportEnabled: true });
		const { session, operations } = exporterInternals(exporter);
		const initialEncoder = {
			encodeBackend: session.metrics.encodeBackend,
			encoderName: session.metrics.encoderName,
			diagnosticEncoder: session.metrics.diagnosticEncoder,
			diagnosticMuxer: session.metrics.diagnosticMuxer,
		};
		const privateError =
			"Native layout failed for /Users/example/private-source.mov\nAuthorization: Bearer fixture-token\napi_key=fixture-key\n" +
			"x".repeat(450);
		const nativeExport = vi.mocked(window.electronAPI.nativeStaticLayoutExport);
		nativeExport.mockResolvedValue({
			success: mode === "missing-path",
			error: mode === "details" ? privateError : undefined,
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			await expect(
				operations.tryExportNativeStaticLayout(videoInfo, { audioMode: "none" }, 60, 1800),
			).resolves.toBeNull();
			expect(nativeExport).toHaveBeenCalledOnce();
			const reason = session.native.nativeStaticLayoutSkipReason;
			expect(reason).toBeTruthy();
			expect(session.native.nativeStaticLayoutSkipReasons).toEqual([reason]);
			const diagnostics = session.metrics.buildDiagnosticSnapshot();
			expect(diagnostics.attempts.at(-1)).toMatchObject({
				route: "native-static-layout",
				status: "unavailable",
				reason,
			});
			expect(session.metrics.buildExportMetrics().nativeStaticLayoutSkipReasons).toEqual([
				reason,
			]);
			if (mode === "details") {
				expect(reason).toHaveLength(300);
				expect(reason).toContain("[local path]");
				expect(reason).toContain("[redacted]");
			} else expect(reason).toBe("native-static-export-unavailable");
			expect(onDiagnostic).toHaveBeenCalledWith(
				"metal-export-fallback",
				expect.objectContaining({ reason }),
			);
			const recorded = JSON.stringify({
				events: onDiagnostic.mock.calls,
				diagnostics,
				reasons: session.native.nativeStaticLayoutSkipReasons,
			});
			for (const privateValue of [
				"/Users/example",
				"private-source.mov",
				"fixture-token",
				"fixture-key",
			])
				expect(recorded).not.toContain(privateValue);
			expect({
				encodeBackend: session.metrics.encodeBackend,
				encoderName: session.metrics.encoderName,
				diagnosticEncoder: session.metrics.diagnosticEncoder,
				diagnosticMuxer: session.metrics.diagnosticMuxer,
			}).toEqual(initialEncoder);
			expect(session.native.nativeStaticLayoutSessionId).toBeNull();
		} finally {
			warn.mockRestore();
		}
	});

	it.each([
		{ name: "a full frame", sourceWidth: 1920, sourceHeight: 1080, padding: 0 },
		{
			name: "a near-full frame before even rounding",
			sourceWidth: 1919,
			sourceHeight: 1080,
			padding: 0,
		},
		{ name: "a letterboxed video", sourceWidth: 1440, sourceHeight: 1080, padding: 0 },
		{ name: "a padded video", sourceWidth: 1920, sourceHeight: 1080, padding: 20 },
	])("preserves preview corner treatment for $name", async ({
		sourceWidth,
		sourceHeight,
		padding,
	}) => {
		const exporter = createExporter({ borderRadius: 5, padding });
		const nativeExport = vi.mocked(window.electronAPI.nativeStaticLayoutExport);
		nativeExport.mockResolvedValue({ success: true, tempPath: "/tmp/export.mp4" });
		const source = { ...videoInfo, width: sourceWidth, height: sourceHeight };
		const result = await exporterInternals(exporter).operations.tryExportNativeStaticLayout(
			source,
			{ audioMode: "none" },
			60,
			1800,
		);
		expect(result?.success).toBe(true);
		expect(nativeExport).toHaveBeenCalledTimes(1);
		const request = nativeExport.mock.calls[0][0];
		const layout = computePaddedLayout({
			width: 1920,
			height: 1080,
			padding,
			cropRegion: { x: 0, y: 0, width: 1, height: 1 },
			videoWidth: sourceWidth,
			videoHeight: sourceHeight,
		});
		const encodedSize = roundNativeStaticLayoutContentSize({
			width: layout.croppedDisplayWidth,
			height: layout.croppedDisplayHeight,
		});
		expect({ width: request.contentWidth, height: request.contentHeight }).toEqual(encodedSize);
		const previewRadius = scalePreviewBorderRadius(
			layout.croppedDisplayWidth,
			layout.croppedDisplayHeight,
			5,
			{ width: 1920, height: 1080 },
		);
		if (padding === 0 && sourceWidth >= 1919) {
			expect(previewRadius).toBe(0);
			expect(request.borderRadius).toBe(0);
			if (sourceWidth === 1919) expect(encodedSize).toEqual({ width: 1918, height: 1080 });
		} else {
			expect(previewRadius).toBeGreaterThan(0);
			// The inset radius stays proportional to the even content actually encoded.
			expect(request.borderRadius).toBeCloseTo(
				Math.min(encodedSize.width, encodedSize.height) * 0.05,
			);
		}
	});
	it("uses rendered frames for cursor idle fades while preserving native eligibility when disabled", () => {
		const options = {
			showCursor: true,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 3000, cx: 0.5, cy: 0.5 },
			],
		};
		const idle = exporterInternals(createExporter(options));
		expect(
			idle.operations.getNativeStaticLayoutSkipReason({ audioMode: "none" }, videoInfo, 60),
		).toBe("unsupported-cursor-idle-fade");
		for (const override of [
			{ cursorIdleHide: { enabled: false } },
			{ showCursor: false },
			{
				cursorTelemetry: [
					{ timeMs: 0, cx: 0.1, cy: 0.5 },
					{ timeMs: 3000, cx: 0.9, cy: 0.5 },
				],
			},
		]) {
			const exporter = exporterInternals(createExporter({ ...options, ...override }));
			expect(
				exporter.operations.getNativeStaticLayoutSkipReason(
					{ audioMode: "none" },
					videoInfo,
					60,
				),
			).toBeNull();
		}
	});
	it.each([
		false,
		true,
	])("preserves camera blur with experimental GPU enabled=%s", (experimentalNvidiaCudaExport) => {
		const exporter = createExporter({
			experimentalNvidiaCudaExport,
			zoomMotionBlur: 1,
			zoomRegions: [
				{
					id: "zoom",
					startMs: 0,
					endMs: 4000,
					depth: 2,
					focus: { cx: 0.5, cy: 0.5 },
					mode: "manual",
				},
			],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{ audioMode: "none" },
				videoInfo,
				60,
			),
		).toBe("native-zoom-motion-blur-mismatch");
	});
	it("uses rendered frames when the cursor grows with zoom and keeps native export otherwise", () => {
		const zoomRegions: ZoomRegion[] = [
			{
				id: "zoom",
				startMs: 0,
				endMs: 4000,
				depth: 2,
				focus: { cx: 0.5, cy: 0.5 },
				mode: "manual",
			},
		];
		const options = {
			zoomMotionBlur: 0,
			zoomRegions,
			showCursor: true,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.1, cy: 0.5 },
				{ timeMs: 3000, cx: 0.9, cy: 0.5 },
			],
		};
		const skipReasons = (override: Record<string, unknown>) => {
			const { session, operations } = exporterInternals(
				createExporter({ ...options, ...override }),
			);
			return getNativeStaticLayoutSkipReasons(
				session,
				operations,
				{ audioMode: "none" },
				videoInfo,
				60,
			);
		};

		expect(skipReasons({ cursorZoomScaling: 0.5 })).toContain(
			"native-cursor-zoom-scaling-mismatch",
		);
		expect(skipReasons({ cursorZoomScaling: 1 })).toContain(
			"native-cursor-zoom-scaling-mismatch",
		);
		expect(skipReasons({})).toContain("native-cursor-zoom-scaling-mismatch");
		for (const override of [
			{ cursorZoomScaling: 0 },
			{ cursorZoomScaling: 0.5, showCursor: false },
			{ cursorZoomScaling: 0.5, zoomRegions: [] },
			{ cursorZoomScaling: 0.5, cursorTelemetry: [] },
		]) {
			expect(skipReasons(override)).not.toContain("native-cursor-zoom-scaling-mismatch");
		}
	});
	it("centers a source click in a cropped native export", () => {
		const exporter = createExporter({
			cropRegion: { x: 0.5, y: 0.2, width: 0.5, height: 0.6 },
			zoomClassicMode: true,
			zoomInDurationMs: 200,
			zoomOutDurationMs: 300,
			zoomRegions: [
				{
					id: "zoom",
					startMs: 0,
					endMs: 4000,
					depth: 6,
					focus: { cx: 0.6, cy: 0.4 },
					mode: "auto",
				},
			],
		});
		const samples = exporterInternals(exporter).operations.getNativeStaticLayoutZoomTelemetry(
			{
				...telemetryLayout,
				centerOffsetX: 0,
				centerOffsetY: 0,
				croppedDisplayWidth: 1920,
				croppedDisplayHeight: 1080,
			},
			91,
		);
		const frame = samples![75];
		expect(frame.scale).toBe(5);
		expect(frame.x + 0.2 * 1920 * frame.scale).toBeCloseTo(960);
		expect(frame.y + (1 / 3) * 1080 * frame.scale).toBeCloseTo(540);
	});
	it("follows source telemetry in cropped native exports even with the cursor hidden", () => {
		const options = {
			cropRegion: { x: 0.5, y: 0, width: 0.5, height: 1 },
			zoomSmoothness: 0,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.75, cy: 0.5 },
				{ timeMs: 1000, cx: 0.85, cy: 0.5 },
			],
			zoomRegions: [
				{
					id: "zoom",
					startMs: 0,
					endMs: 5000,
					depth: 6,
					focus: { cx: 0.75, cy: 0.5 },
					mode: "auto",
				},
			],
		};
		const layout = {
			...telemetryLayout,
			centerOffsetX: 0,
			centerOffsetY: 0,
			croppedDisplayWidth: 1920,
			croppedDisplayHeight: 1080,
		};
		const hidden = exporterInternals(
			createExporter({
				...options,
				showCursor: false,
			}),
		).operations.getNativeStaticLayoutZoomTelemetry(layout, 91);
		const visible = exporterInternals(
			createExporter({
				...options,
				showCursor: true,
			}),
		).operations.getNativeStaticLayoutZoomTelemetry(layout, 91);
		expect(hidden).toEqual(visible);
		const frame = hidden![90];
		const clickX = (frame.x + 0.7 * 1920 * frame.scale) / 1920;
		expect(clickX).toBeGreaterThanOrEqual(0.25);
		expect(clickX).toBeLessThanOrEqual(0.75);
	});
	it("uses configured zoom transition durations for native telemetry", () => {
		const zoomRegions: ZoomRegion[] = [
			{
				id: "zoom-1",
				startMs: 0,
				endMs: 4000,
				depth: 2,
				focus: { cx: 0.5, cy: 0.5 },
				mode: "manual",
			},
		];
		const layout = {
			...telemetryLayout,
			centerOffsetX: 0,
			centerOffsetY: 0,
			croppedDisplayWidth: 1920,
			croppedDisplayHeight: 1080,
		};
		const fastExporter = createExporter({ zoomRegions, zoomInDurationMs: 100 });
		const slowExporter = createExporter({ zoomRegions, zoomInDurationMs: 2000 });
		const fastSamples = exporterInternals(
			fastExporter,
		).operations.getNativeStaticLayoutZoomTelemetry(layout, 60);
		const slowSamples = exporterInternals(
			slowExporter,
		).operations.getNativeStaticLayoutZoomTelemetry(layout, 60);
		expect(fastSamples?.[30].scale).toBeGreaterThan(slowSamples?.[30].scale ?? 0);
	});
	it("allows native static-layout eligibility for VP9/WebM sources so main can proxy them", () => {
		const exporter = createExporter();
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{ audioMode: "none" },
				{
					...videoInfo,
					codec: "vp9 (Profile 0)",
					audioCodec: "opus",
				},
				60,
			),
		).toBeNull();
	});
	it("carries embedded audio codec into native mux options", () => {
		const exporter = createExporter();
		expect(
			exporterInternals(exporter).operations.buildNativeAudioPlan({
				...videoInfo,
				codec: "vp9 (Profile 0)",
				audioCodec: "opus",
			}),
		).toMatchObject({
			audioMode: "copy-source",
			audioSourceCodec: "opus",
		});
	});
	it("allows native static-layout for H.264 source metadata", () => {
		const exporter = createExporter();
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{ audioMode: "none" },
				{ ...videoInfo, codec: "avc1.640034" },
				60,
			),
		).toBeNull();
	});
	it("uses FFmpeg filtergraph audio for speed edits with a single external source track", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({
			speedRegions,
			sourceAudioFallbackPaths: ["C:\\recordly\\recording.system.wav"],
		});
		expect(
			exporterInternals(exporter).operations.buildNativeAudioPlan({
				...videoInfo,
				hasAudio: false,
				audioCodec: undefined,
				audioSampleRate: undefined,
			}),
		).toMatchObject({
			audioMode: "edited-track",
			strategy: "filtergraph-fast-path",
			audioSourcePath: "C:\\recordly\\recording.system.wav",
			audioSourceSampleRate: 48000,
			editedTrackSegments: [
				{ startMs: 0, endMs: 1000, speed: 1 },
				{ startMs: 1000, endMs: 4000, speed: 1.5 },
				{ startMs: 4000, endMs: 60000, speed: 1 },
			],
		});
	});
	it("mixes companion sidecar audio when the source MP4 also has an audio track", () => {
		const videoPath = "C:\\recordly\\recording.mp4";
		const micPath = "C:\\recordly\\recording.mic.wav";
		const exporter = createExporter({
			videoUrl: `file:///${videoPath.replace(/\\/g, "/")}`,
			sourceAudioFallbackPaths: [micPath],
		});
		expect(
			exporterInternals(exporter).operations.buildNativeAudioPlan(videoInfo),
		).toMatchObject({
			audioMode: "edited-track",
			strategy: "offline-render-fallback",
			sourceAudioFallbackPaths: [expect.stringMatching(/recording\.mp4$/), micPath],
		});
	});
	it("keeps timed companion audio on the offline render path", () => {
		const audioPath = "C:\\recordly\\recording.system.wav";
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({
			speedRegions,
			sourceAudioFallbackPaths: [audioPath],
			sourceAudioFallbackStartDelayMsByPath: { [audioPath]: 250 },
		});
		expect(
			exporterInternals(exporter).operations.buildNativeAudioPlan({
				...videoInfo,
				hasAudio: false,
				audioCodec: undefined,
				audioSampleRate: undefined,
			}),
		).toMatchObject({
			audioMode: "edited-track",
			strategy: "offline-render-fallback",
			sourceAudioFallbackPaths: [audioPath],
		});
	});
	it("allows native video when only the audio track needs offline editing", () => {
		const audioRegions: AudioRegion[] = [
			{
				id: "audio-1",
				audioPath: "file:///overlay.wav",
				startMs: 1000,
				endMs: 4000,
				volume: 0.85,
			},
		];
		const exporter = createExporter({ audioRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				60,
			),
		).toBeNull();
	});
	it("allows cursor overlay native static-layout without the experimental native flag", () => {
		const exporter = createExporter({
			experimentalNativeExport: false,
			showCursor: true,
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.25, cy: 0.35 },
				{ timeMs: 1000, cx: 0.5, cy: 0.55 },
			],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBeNull();
	});
	it("preserves the cursor-to-video ratio at every native static-layout size", () => {
		const exporter = createExporter({ cursorSize: 3, cursorStyle: "tahoe" });
		// Native sizing includes texture padding; the visible Golden Gate body
		// occupies 859 of its 958 pixels. Compare visible height with the viewport.
		const bodyFraction = 859 / 958;
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutCursorSize(1920) *
				bodyFraction,
		).toBeCloseTo(84, 6);
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutCursorSize(960) *
				bodyFraction,
		).toBeCloseTo(42, 6);
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutCursorSize(480) *
				bodyFraction,
		).toBeCloseTo(21, 6);
	});
	it("skips native static-layout when cursor click effects are enabled", () => {
		const exporter = createExporter({
			showCursor: true,
			cursorClickEffect: "echo",
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.25, cy: 0.35 },
				{ timeMs: 1000, cx: 0.5, cy: 0.55, interactionType: "click" },
			],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBe("unsupported-cursor-click-effect");
	});
	it("skips native static-layout when a frame style is set", () => {
		const exporter = createExporter({ frameStyle: "glass-light" });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBe("unsupported-frame-style");
	});
	it("does not block native static-layout for the default frame style", () => {
		const exporter = createExporter({ frameStyle: "default" });
		expect(
			getNativeStaticLayoutSkipReasons(
				exporterInternals(exporter).session,
				exporterInternals(exporter).operations,
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).not.toContain("unsupported-frame-style");
	});
	it("skips native static-layout when click effects are enabled and cursor is hidden", () => {
		const exporter = createExporter({
			showCursor: false,
			cursorClickEffect: "echo",
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.25, cy: 0.35 },
				{ timeMs: 1000, cx: 0.5, cy: 0.55, interactionType: "click" },
			],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBe("unsupported-cursor-click-effect");
	});
	it("skips native static-layout when a right or middle click has its own effect or bounce", () => {
		const right = {
			effect: "none" as const,
			color: "#EF4444",
			scale: 1,
			opacity: 1,
			durationMs: 600,
			bounce: 2.5,
			bounceDurationMs: 230,
		};
		const skipReason = (
			buttons: Record<string, typeof right>,
			enabled = true,
		): string | null => {
			const exporter = createExporter({
				showCursor: true,
				cursorClickBounce: 2.5,
				cursorClickBounceDuration: 230,
				cursorPerButtonClickEffects: { enabled, buttons },
				cursorTelemetry: [
					{ timeMs: 0, cx: 0.25, cy: 0.35 },
					{ timeMs: 1000, cx: 0.5, cy: 0.55, interactionType: "right-click" },
				],
			});
			return exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{ audioMode: "copy-source", audioSourcePath: "recording.mp4" },
				videoInfo,
				60,
			);
		};
		expect(skipReason({ right: { ...right, effect: "burst" } })).toBe(
			"unsupported-per-button-click-effects",
		);
		expect(skipReason({ middle: { ...right, bounce: 0 } })).toBe(
			"unsupported-per-button-click-effects",
		);
		// Turned off, or matching what the native route draws, stays eligible.
		expect(skipReason({ right: { ...right, effect: "burst" } }, false)).toBeNull();
		expect(skipReason({ right })).toBeNull();
	});
	it("allows native static-layout with background blur", () => {
		const exporter = createExporter({ backgroundBlur: 12 });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBeNull();
	});
	it("uses the edited duration and independent webcam clock for reordered Metal clips", async () => {
		const { operations } = exporterInternals(
			createExporter({
				nativeMetalExport: true,
				frameRate: 10,
				clipRegions: [
					{ id: "late", startMs: 0, endMs: 500, sourceStartMs: 3000, speed: 2 },
					{ id: "early", startMs: 600, endMs: 1000, sourceStartMs: 0, speed: 0.5 },
				],
				webcam: {
					enabled: true,
					sourcePath: "file:///camera.mp4",
					loop: true,
					hideAfterMs: 900,
				},
			}),
		);
		Object.assign(window.electronAPI, { metalExportEnabled: true });
		const duration = operations.getNativeStaticLayoutEffectiveDuration(videoInfo);
		expect(duration).toBe(1);
		const render = vi.mocked(window.electronAPI.nativeStaticLayoutExport);
		render.mockResolvedValueOnce({ success: true, tempPath: "/tmp/export.mp4" });
		await operations.tryExportNativeStaticLayout(
			videoInfo,
			{ audioMode: "none" },
			duration,
			10,
		);
		expect(render).toHaveBeenCalledOnce();
		const payload = render.mock.calls[0][0];
		expect(payload.timelineSegments).toBeUndefined();
		expect(payload.webcamInputPath).toBe("/camera.mp4");
		const frame = (i: number) =>
			payload.metalFrames!.subarray(i * METAL_FRAME_FLOATS, (i + 1) * METAL_FRAME_FLOATS);
		// Source time starts at 3s, but the webcam ends at 900ms on the edited timeline.
		expect(frame(0)[14]).toBeGreaterThan(0);
		expect(frame(9)[14]).toBe(0);
		expect(frame(5)[2]).toBe(0);
		expect(frame(6)[14]).toBeGreaterThan(0);
		expect(frame(8)[53]).toBeCloseTo(0.1);
		expect(frame(8)[55]).toBe(1);
	});
	it("skips Metal preparation for unsupported crops", async () => {
		const { session, operations } = exporterInternals(
			createExporter({ cropRegion: { x: 0.2, y: 0, width: 0.8, height: 1 } }),
		);
		Object.assign(window.electronAPI, { metalExportEnabled: true });
		session.config.nativeMetalExport = true;
		const prepare = vi.spyOn(operations, "getNativeStaticLayoutAudioOptions");
		await expect(
			operations.tryExportNativeStaticLayout(videoInfo, { audioMode: "none" }, 60, 1800),
		).resolves.toBeNull();
		expect(session.native.nativeStaticLayoutSkipReasons).toContain(
			"unsupported-metal-source-crop",
		);
		expect(prepare).not.toHaveBeenCalled();
	});
	it("allows non-default crop when native source crop coordinates are valid", () => {
		const exporter = createExporter({
			cropRegion: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "copy-source",
					audioSourcePath: "recording.mp4",
				},
				videoInfo,
				60,
			),
		).toBeNull();
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSourceCrop(videoInfo),
		).toEqual({
			x: 192,
			y: 108,
			width: 1536,
			height: 864,
		});
	});
	it("uses the default wallpaper for native static-layout when the project has no wallpaper", async () => {
		const exporter = createExporter({ wallpaper: "" });
		const electronAPI = window.electronAPI as typeof window.electronAPI & {
			getAssetBasePath: () => Promise<string>;
			listAssetDirectory: () => Promise<{
				success: true;
				files: string[];
			}>;
		};
		electronAPI.getAssetBasePath = vi.fn(async () => "file:///C:/Recordly/resources/");
		electronAPI.listAssetDirectory = vi.fn(async () => ({
			success: true as const,
			files: ["tahoe-light.jpg"],
		}));
		await expect(
			exporterInternals(exporter).operations.resolveNativeStaticLayoutBackground(),
		).resolves.toEqual({
			backgroundColor: "#101010",
			backgroundImagePath: "C:/Recordly/resources/wallpapers/tahoe-light.jpg",
		});
	});
	it("reports video backgrounds while speed can use native timeline maps", () => {
		const exporter = createExporter({
			wallpaper: "file:///C:/Recordly/background.webm",
			speedRegions: [{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 }],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				59,
			),
		).toBe("unsupported-background-video");
	});
	it("collects every native static-layout blocker for beta diagnostics", () => {
		const exporter = createExporter({
			width: 1921,
			wallpaper: "file:///C:/Recordly/background.webm",
			speedRegions: [{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 }],
			annotationRegions: [{ id: "annotation-1", startMs: 0, endMs: 1000 }],
			autoCaptions: [{ id: "caption-1", text: "hello", startMs: 0, endMs: 1000 }],
			webcam: { enabled: true },
			cropRegion: { x: 0.1, y: 0, width: 0.9, height: 1 },
		});
		expect(
			getNativeStaticLayoutSkipReasons(
				exporterInternals(exporter).session,
				exporterInternals(exporter).operations,
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				59,
			),
		).toEqual([
			"odd-output-dimensions",
			"unsupported-background-video",
			"unsupported-annotation-overlay",
			"unsupported-caption-overlay",
			"native-webcam-style-mismatch",
			"unsupported-webcam-source",
		]);
	});
	it("reports invalid crop geometry instead of passing native export bad coordinates", () => {
		const exporter = createExporter({
			cropRegion: { x: 0, y: 0, width: 0, height: 1 },
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{ audioMode: "none" },
				videoInfo,
				60,
			),
		).toBe("invalid-crop-region");
	});
	it("materializes uploaded data-url image backgrounds for native static-layout", async () => {
		const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
		const dataUrl = `data:image/jpeg;base64,${Buffer.from(jpegBytes).toString("base64")}`;
		const exporter = createExporter({ wallpaper: dataUrl });
		const electronAPI = window.electronAPI as typeof window.electronAPI & {
			openExportStream: ReturnType<typeof vi.fn>;
			writeExportStreamChunk: ReturnType<typeof vi.fn>;
			closeExportStream: ReturnType<typeof vi.fn>;
		};
		electronAPI.openExportStream = vi.fn(async () => ({
			success: true,
			streamId: "background-stream",
			tempPath: "C:/Temp/unused.jpg",
		}));
		electronAPI.writeExportStreamChunk = vi.fn(async () => ({ success: true }));
		electronAPI.closeExportStream = vi.fn(async () => ({
			success: true,
			tempPath: "C:/Temp/recordly-background.jpg",
			bytesWritten: jpegBytes.byteLength,
		}));
		await expect(
			exporterInternals(exporter).operations.resolveNativeStaticLayoutBackground(),
		).resolves.toEqual({
			backgroundColor: "#101010",
			backgroundImagePath: "C:/Temp/recordly-background.jpg",
			temporaryPath: "C:/Temp/recordly-background.jpg",
		});
		expect(electronAPI.openExportStream).toHaveBeenCalledWith({ extension: "jpg" });
		expect(electronAPI.writeExportStreamChunk).toHaveBeenCalledTimes(1);
		const [, position, chunk] = electronAPI.writeExportStreamChunk.mock.calls[0];
		expect(position).toBe(0);
		expect(Array.from(chunk as Uint8Array)).toEqual(Array.from(jpegBytes));
		expect(electronAPI.closeExportStream).toHaveBeenCalledWith("background-stream");
	});
	it("parses rgba color stops in native gradient backgrounds", () => {
		const backgrounds = new NativeStaticLayoutBackgroundAssets({
			wallpaper: "#101010",
			width: 1920,
			height: 1080,
		});
		const gradient = { addColorStop: vi.fn() };
		const ctx = {
			createLinearGradient: vi.fn(() => gradient),
			createRadialGradient: vi.fn(() => gradient),
		} as unknown as CanvasRenderingContext2D;
		const result = backgrounds.createGradient(
			ctx,
			"linear-gradient( 111.6deg,  rgba(114,167,232,1) 9.4%, rgba(253,129,82,1) 43.9%, rgba(249,202,86,1) 86.3% )",
		);
		expect(result).toBe(gradient);
		expect(gradient.addColorStop).toHaveBeenCalledTimes(3);
		expect(gradient.addColorStop).toHaveBeenNthCalledWith(1, 0.094, "rgba(114,167,232,1)");
		expect(gradient.addColorStop).toHaveBeenNthCalledWith(2, 0.439, "rgba(253,129,82,1)");
		expect(gradient.addColorStop).toHaveBeenNthCalledWith(3, 0.863, "rgba(249,202,86,1)");
	});
	it("allows non-tail trim timelines with native static-layout", () => {
		const exporter = createExporter({
			trimRegions: [{ id: "trim-1", startMs: 10000, endMs: 12000 }],
		});
		const effectiveDuration =
			exporterInternals(exporter).operations.getNativeStaticLayoutEffectiveDuration(
				videoInfo,
			);
		expect(effectiveDuration).toBeCloseTo(58, 3);
		expect(
			exporterInternals(exporter).operations.buildNativeStaticLayoutVideoTimelineSegments(
				videoInfo,
			),
		).toEqual([
			{
				sourceStartMs: 0,
				sourceEndMs: 10000,
				outputStartMs: 0,
				outputEndMs: 10000,
				speed: 1,
			},
			{
				sourceStartMs: 12000,
				sourceEndMs: 60000,
				outputStartMs: 10000,
				outputEndMs: 58000,
				speed: 1,
			},
		]);
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "trim-source",
					audioSourcePath: "recording.mp4",
					trimSegments: [
						{ startMs: 0, endMs: 10000 },
						{ startMs: 12000, endMs: 60000 },
					],
				},
				videoInfo,
				effectiveDuration,
			),
		).toBeNull();
	});
	it("requires the Windows GPU compositor for non-tail trim timelines", () => {
		const exporter = createExporter({
			experimentalNativeExport: false,
			trimRegions: [{ id: "trim-1", startMs: 10000, endMs: 12000 }],
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "trim-source",
					audioSourcePath: "recording.mp4",
					trimSegments: [
						{ startMs: 0, endMs: 10000 },
						{ startMs: 12000, endMs: 60000 },
					],
				},
				videoInfo,
				58,
			),
		).toBe("native-timeline-requires-windows-gpu");
	});
	it("requires the Windows GPU compositor for speed timelines", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({ experimentalNativeExport: false, speedRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				59,
			),
		).toBe("native-timeline-requires-windows-gpu");
	});
	it("uses speed timeline duration during native static-layout preflight", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutEffectiveDuration(
				videoInfo,
			),
		).toBeCloseTo(59, 3);
	});
	it("builds native timeline maps for the editor speed range endpoints", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 2000, speed: 0.25 },
			{ id: "speed-2", startMs: 4000, endMs: 5000, speed: 30 as SpeedRegion["speed"] },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter)
				.operations.buildNativeStaticLayoutVideoTimelineSegments(videoInfo)
				.map((segment) => segment.speed),
		).toEqual([1, 0.25, 1, 30, 1]);
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				63.033,
			),
		).toBeNull();
	});
	it("allows native speed timelines through the Windows GPU timeline map", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter).operations.buildNativeStaticLayoutVideoTimelineSegments(
				videoInfo,
			),
		).toEqual([
			{
				sourceStartMs: 0,
				sourceEndMs: 1000,
				outputStartMs: 0,
				outputEndMs: 1000,
				speed: 1,
			},
			{
				sourceStartMs: 1000,
				sourceEndMs: 4000,
				outputStartMs: 1000,
				outputEndMs: 3000,
				speed: 1.5,
			},
			{
				sourceStartMs: 4000,
				sourceEndMs: 60000,
				outputStartMs: 3000,
				outputEndMs: 59000,
				speed: 1,
			},
		]);
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				60,
			),
		).toBeNull();
	});
	it("rejects native static-layout when speed edits are outside the editor speed range", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 31 as SpeedRegion["speed"] },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				58,
			),
		).toBe("unsupported-native-speed-timeline");
	});
	it("allows speed-only projects when audio and video share filtergraph segments", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "filtergraph-fast-path",
					audioSourcePath: "recording.mp4",
					audioSourceSampleRate: 48000,
					editedTrackSegments: [
						{ startMs: 0, endMs: 1000, speed: 1 },
						{ startMs: 1000, endMs: 4000, speed: 1.5 },
						{ startMs: 4000, endMs: 60000, speed: 1 },
					],
				},
				videoInfo,
				59,
			),
		).toBeNull();
	});
	it("allows slow-speed timelines through native frame duplication", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 0.5 },
		];
		const exporter = createExporter({ speedRegions });
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "filtergraph-fast-path",
					audioSourcePath: "recording.mp4",
					audioSourceSampleRate: 48000,
					editedTrackSegments: [
						{ startMs: 0, endMs: 1000, speed: 1 },
						{ startMs: 1000, endMs: 4000, speed: 0.5 },
						{ startMs: 4000, endMs: 60000, speed: 1 },
					],
				},
				videoInfo,
				63,
			),
		).toBeNull();
	});
	it("uses the shared renderer for slow-speed webcam timelines", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 0.5 },
		];
		const exporter = createExporter({
			speedRegions,
			webcam: {
				enabled: true,
				sourcePath: "C:\\recordly\\webcam.mp4",
			},
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				63,
			),
		).toBe("native-webcam-style-mismatch");
	});
	it("uses the shared renderer for rectangular webcam overlays", () => {
		const exporter = createExporter({
			webcam: {
				enabled: true,
				sourcePath: "C:\\recordly\\webcam.mp4",
				width: 60,
				height: 35,
			},
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "offline-render-fallback",
				},
				videoInfo,
				60,
			),
		).toBe("native-webcam-style-mismatch");
	});
	it("uses the shared renderer for native speed timelines with a webcam", () => {
		const speedRegions: SpeedRegion[] = [
			{ id: "speed-1", startMs: 1000, endMs: 4000, speed: 1.5 },
		];
		const exporter = createExporter({
			speedRegions,
			webcam: {
				enabled: true,
				sourcePath: "C:\\recordly\\webcam.mp4",
			},
		});
		expect(
			exporterInternals(exporter).operations.getNativeStaticLayoutSkipReason(
				{
					audioMode: "edited-track",
					strategy: "filtergraph-fast-path",
					audioSourcePath: "recording.mp4",
					audioSourceSampleRate: 48000,
					editedTrackSegments: [
						{ startMs: 0, endMs: 1000, speed: 1 },
						{ startMs: 1000, endMs: 4000, speed: 1.5 },
						{ startMs: 4000, endMs: 60000, speed: 1 },
					],
				},
				videoInfo,
				59,
			),
		).toBe("native-webcam-style-mismatch");
	});
});
