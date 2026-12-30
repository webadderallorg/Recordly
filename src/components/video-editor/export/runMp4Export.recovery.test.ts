import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportProgress, ExportResult } from "@/lib/exporter/types";
import { resolveExportProgressUpdate } from "../exportProgressState";
import type { ExportBranchContext } from "./exportBranchContext";
import { runGifExport } from "./runGifExport";
import { runMp4Export } from "./runMp4Export";

const mocks = vi.hoisted(() => ({
	modernExport: vi.fn(),
	modernConstruct: vi.fn(),
	legacyExport: vi.fn(),
	legacyConstruct: vi.fn(),
	saveBlob: vi.fn(),
	streamBlob: vi.fn(),
	gifExport: vi.fn(),
}));
vi.mock("@/lib/exporter/gifExporter", () => ({
	GifExporter: class {
		export = mocks.gifExport;
		cancel() {}
	},
}));
vi.mock("@/components/ui/toast", () => ({
	toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/i18n/runtime", () => ({ translate: (_key: string, fallback: string) => fallback }));
vi.mock("@/lib/exporter/modernVideoExporter", () => ({
	ModernVideoExporter: class {
		constructor(config: unknown) {
			mocks.modernConstruct(config);
		}
		export = mocks.modernExport;
		cancel() {}
	},
}));
vi.mock("@/lib/exporter/videoExporter", () => ({
	VideoExporter: class {
		constructor(config: unknown) {
			mocks.legacyConstruct(config);
		}
		export = mocks.legacyExport;
		cancel() {}
	},
}));
vi.mock("./buildExportRenderOptions", () => ({
	buildExportRenderOptions: ({
		onProgress,
	}: {
		onProgress: (progress: ExportProgress) => void;
	}) => ({
		onProgress,
		wallpaper: "#101010",
		zoomRegions: [],
		showShadow: false,
		shadowIntensity: 0,
		backgroundBlur: 0,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
	}),
}));
vi.mock("./exportPersistence", () => ({
	saveExportBlob: mocks.saveBlob,
	streamExportBlobToTempFile: mocks.streamBlob,
	writeSmokeExportReport: vi.fn(),
}));
vi.mock("./exportRunnerSupport", async (importOriginal) => ({
	...(await importOriginal<typeof import("./exportRunnerSupport")>()),
	showExportErrorToast: vi.fn(),
}));

import { toast } from "@/components/ui/toast";

function context(destination: "download" | "share" = "download") {
	let cancelled = false;
	const input = {
		projectName: "Product Walkthrough",
		videoPath: "file:///recording.mp4",
		appearance: {},
		timeline: { audioRegions: [], selectedClipId: null },
		audio: { sourceAudioFallbackPaths: [], activeSourceAudioTrackSettings: {} },
		smokeExportConfig: { enabled: false },
		effectiveSpeedRegions: [],
		effectiveZoomRegions: [],
		effectiveCursorTelemetry: [],
		effectiveShowCursor: false,
		ensureSupportedMp4SourceDimensions: vi.fn(async () => ({
			width: 320,
			height: 180,
			encoderPath: null,
		})),
		exportSettings: {
			exportQuality: "medium",
			exportEncodingMode: "balanced",
			exportBackendPreference: "auto",
			exportPipelineModel: "modern",
			mp4FrameRate: 30,
		},
		exportSession: {
			setExportProgress: vi.fn(),
			setExportError: vi.fn(),
			setExportedFilePath: vi.fn(),
			setHasPendingExportSave: vi.fn(),
			exporterRef: { current: null },
			pendingExportSaveRef: { current: null },
			markExportAsSaving: vi.fn(),
		},
	};
	const value = {
		input,
		settings: { format: "mp4", quality: "medium", encodingMode: "balanced", mp4FrameRate: 30 },
		options: { destination },
		billingRef: { current: null },
		exportWasCancelled: () => cancelled,
		diagnostics: {
			record: vi.fn(),
			result: vi.fn(),
			progress: vi.fn(),
			stage: vi.fn(),
			beginAttempt: vi.fn(),
			backend: vi.fn(),
		},
		previewWidth: 320,
		previewHeight: 180,
		effectiveShadowIntensity: 0,
		recordSmokeProgress: vi.fn(),
		smokeExportStartedAt: null,
		discardCancelledTemp: vi.fn(async () => {}),
		smokeProgressSamples: [],
		recordSuccessfulExport: vi.fn(),
	};
	return {
		value: value as unknown as ExportBranchContext,
		input,
		cancel: () => {
			cancelled = true;
		},
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.modernExport.mockResolvedValue({
		success: false,
		error: "WebGL texture upload failed",
		failureStage: "renderer",
	} satisfies ExportResult);
	mocks.legacyExport.mockResolvedValue({
		success: true,
		blob: new Blob(["mp4"]),
	} satisfies ExportResult);
	mocks.saveBlob.mockResolvedValue({
		saveResult: { success: true, path: "/saved/export.mp4" },
		pendingSave: { fileName: "export.mp4" },
	});
	mocks.streamBlob.mockResolvedValue("/tmp/share.mp4");
	mocks.gifExport.mockResolvedValue({ success: true, blob: new Blob(["gif"]) });
});

it("shows one NVIDIA fallback warning and saves when the fallback succeeds", async () => {
	const { value, input } = context();
	mocks.modernExport.mockImplementationOnce(async () => {
		const config = mocks.modernConstruct.mock.calls[0][0] as {
			onProgress: (progress: ExportProgress) => void;
		};
		const progress = {
			currentFrame: 0,
			totalFrames: 30,
			percentage: 0,
			estimatedTimeRemaining: 0,
		};
		config.onProgress({ ...progress, phase: "preparing" });
		expect(toast.warning).not.toHaveBeenCalled();
		config.onProgress({ ...progress, phase: "preparing", nvidiaCudaFailed: true });
		config.onProgress({
			...progress,
			phase: "extracting",
			currentFrame: 15,
			percentage: 50,
			nvidiaCudaFailed: true,
		});
		return { success: true, blob: new Blob(["mp4"]) };
	});
	await runMp4Export(value);
	expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
		"NVIDIA CUDA export failed. Recordly is trying another export path.",
	);
	expect(input.exportSession.setExportedFilePath).toHaveBeenCalledWith("/saved/export.mp4");
});

describe("omitted webcam layer", () => {
	const webcamOmitted =
		"The webcam recording couldn't be read, so this export doesn't include the webcam overlay.";
	const omitWebcam = () => {
		const config = mocks.modernConstruct.mock.calls.at(-1)?.[0] as {
			onDiagnostic: (event: string, details: Record<string, unknown>) => void;
		};
		config.onDiagnostic("renderer-layer-omitted", { asset: "webcam" });
		config.onDiagnostic("renderer-layer-omitted", { asset: "webcam" });
	};

	it("tells the user once when a successful export left the webcam out", async () => {
		const { value, input } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			omitWebcam();
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(toast.warning).toHaveBeenCalledExactlyOnceWith(webcamOmitted, {
			duration: Infinity,
		});
		expect(value.diagnostics.record).toHaveBeenCalledWith("renderer-layer-omitted", {
			asset: "webcam",
		});
		expect(input.exportSession.setExportedFilePath).toHaveBeenCalledWith("/saved/export.mp4");
	});

	it("does not warn when only a replaced attempt lost the webcam", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			omitWebcam();
			return {
				success: false,
				error: "WebGL texture upload failed",
				failureStage: "renderer",
			};
		});
		await runMp4Export(value);
		expect(mocks.legacyExport).toHaveBeenCalledOnce();
		expect(toast.warning).not.toHaveBeenCalled();
	});

	it("does not warn about an export that failed", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			omitWebcam();
			return {
				success: false,
				error: "[VIDEO_DECODE_FAILED] stalled",
				failureStage: "pipeline",
			};
		});
		await runMp4Export(value);
		expect(toast.warning).not.toHaveBeenCalled();
	});
});

describe("missing or substituted cursor", () => {
	const cursorOmitted =
		"The cursor images couldn't be loaded, so this export doesn't show the cursor.";
	const cursorSubstituted =
		"Some cursor images couldn't be loaded, so parts of this export may show a different cursor.";
	const report = (...events: string[]) => {
		const config = mocks.modernConstruct.mock.calls.at(-1)?.[0] as {
			onDiagnostic: (event: string, details: Record<string, unknown>) => void;
		};
		for (const event of events) config.onDiagnostic(event, { asset: "cursor" });
	};

	it("tells the user when a successful export has no cursor", async () => {
		const { value, input } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			report("renderer-layer-omitted");
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(toast.warning).toHaveBeenCalledExactlyOnceWith(cursorOmitted, {
			duration: Infinity,
		});
		expect(value.diagnostics.record).toHaveBeenCalledWith("renderer-layer-omitted", {
			asset: "cursor",
		});
		expect(input.exportSession.setExportedFilePath).toHaveBeenCalledWith("/saved/export.mp4");
	});

	it("tells the user when the export may show a different cursor", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			report("renderer-layer-substituted");
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(toast.warning).toHaveBeenCalledExactlyOnceWith(cursorSubstituted, {
			duration: Infinity,
		});
		expect(value.diagnostics.record).toHaveBeenCalledWith("renderer-layer-substituted", {
			asset: "cursor",
		});
	});

	it("only mentions the missing cursor when both happened", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			report("renderer-layer-substituted", "renderer-layer-omitted");
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(toast.warning).toHaveBeenCalledExactlyOnceWith(cursorOmitted, {
			duration: Infinity,
		});
	});

	it("does not warn when only a replaced attempt lost the cursor", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			report("renderer-layer-omitted");
			return {
				success: false,
				error: "WebGL texture upload failed",
				failureStage: "renderer",
			};
		});
		await runMp4Export(value);
		expect(mocks.legacyExport).toHaveBeenCalledOnce();
		expect(toast.warning).not.toHaveBeenCalled();
	});
});

describe("project-named output", () => {
	it("exports project defaults and all clip audio overrides regardless of selection", async () => {
		const { value } = context();
		const defaults = { mixed: { volume: 0.8, normalize: false } };
		const overrides = {
			a: { mixed: { volume: 0.2, normalize: false } },
			b: { mixed: { volume: 1, normalize: true } },
		};
		Object.assign(value.input.timeline, {
			defaultSourceAudioTrackSettings: defaults,
			sourceAudioTrackSettingsByClip: overrides,
			clipRegions: [
				{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
				{ id: "b", startMs: 1000, endMs: 2000, speed: 1 },
			],
		});
		for (const selectedClipId of ["a", "b", null]) {
			Object.assign(value.input.timeline, { selectedClipId });
			Object.assign(value.input.audio, {
				selectedClipSourceAudioTrackSettings: selectedClipId
					? overrides[selectedClipId as "a" | "b"]
					: defaults,
				activeSourceAudioTrackSettings: overrides.b,
			});
			await runMp4Export(value);
			for (const construct of [mocks.modernConstruct, mocks.legacyConstruct]) {
				expect(construct).toHaveBeenLastCalledWith(
					expect.objectContaining({
						sourceAudioTrackSettings: defaults,
						sourceAudioTrackSettingsByClip: overrides,
					}),
				);
			}
		}
	});

	it.each([
		"mp4",
		"gif",
	] as const)("passes the project title to the %s save dialog", async (format) => {
		const { value } = context();
		value.settings = {
			...value.settings,
			format,
			gifConfig: { width: 320, height: 180, frameRate: 15, loop: true, sizePreset: "medium" },
		};
		await (format === "mp4" ? runMp4Export(value) : runGifExport(value));
		expect(mocks.saveBlob).toHaveBeenCalledWith(
			expect.any(Blob),
			`Product Walkthrough.${format}`,
			null,
			undefined,
			value.diagnostics,
		);
	});
	it("keeps the project filename for a canceled disk-backed MP4 save", async () => {
		const { value, input } = context();
		mocks.modernExport.mockResolvedValue({ success: true, tempFilePath: "/tmp/finished.mp4" });
		const finalize = vi.fn(async () => ({ success: false, canceled: true }));
		vi.stubGlobal("window", { electronAPI: { finalizeExportedVideo: finalize } });
		try {
			await runMp4Export(value);
			expect(finalize).toHaveBeenCalledWith(
				expect.objectContaining({ fileName: "Product Walkthrough.mp4" }),
			);
			expect(input.exportSession.pendingExportSaveRef.current).toMatchObject({
				fileName: "Product Walkthrough.mp4",
				tempFilePath: "/tmp/finished.mp4",
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("MP4 recovery has one persistence boundary", () => {
	it("preserves displayed progress while a compatibility retry prepares", async () => {
		const { value, input } = context();
		let progress: ExportProgress | null = {
			currentFrame: 42,
			totalFrames: 100,
			percentage: 42,
			estimatedTimeRemaining: 10,
			phase: "extracting",
		};
		input.exportSession.setExportProgress.mockImplementation((update) => {
			progress = resolveExportProgressUpdate(
				progress,
				typeof update === "function" ? update(progress) : update,
			);
		});
		mocks.legacyExport.mockImplementationOnce(async () => {
			expect(progress).toMatchObject({ percentage: 42, phase: "preparing" });
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(progress).toMatchObject({ percentage: 42, phase: "preparing" });
	});
	it.each([
		"download",
		"share",
	] as const)("preserves %s bitrate through compatibility recovery", async (destination) => {
		const { value, input } = context(destination);
		input.ensureSupportedMp4SourceDimensions.mockResolvedValue({
			width: 1920,
			height: 1080,
			encoderPath: null,
		});
		await runMp4Export(value);
		expect(mocks.legacyConstruct).toHaveBeenCalledWith(
			expect.objectContaining({
				bitrate: destination === "share" ? 4_000_000 : 6_400_000,
			}),
		);
	});
	it("saves exactly once after a modern failure and compatibility success", async () => {
		const { value, input } = context();
		await expect(runMp4Export(value)).resolves.toEqual({ exit: false });
		expect(mocks.modernExport).toHaveBeenCalledOnce();
		expect(mocks.legacyExport).toHaveBeenCalledOnce();
		expect(mocks.saveBlob).toHaveBeenCalledOnce();
		expect(input.exportSession.markExportAsSaving).toHaveBeenCalledOnce();
		expect(input.exportSession.setExportedFilePath).toHaveBeenCalledWith("/saved/export.mp4");
		expect(value.diagnostics.record).toHaveBeenCalledWith("pipeline-completed", {
			pipelineModel: "legacy",
			recovery: "compatibility",
			success: true,
		});
	});
	it("prepares one share output from the successful recovery without saving the failed attempt", async () => {
		const { value } = context("share");
		await expect(runMp4Export(value)).resolves.toEqual({ exit: true, path: "/tmp/share.mp4" });
		expect(mocks.streamBlob).toHaveBeenCalledOnce();
		expect(mocks.saveBlob).not.toHaveBeenCalled();
		expect(mocks.modernExport).toHaveBeenCalledOnce();
		expect(mocks.legacyExport).toHaveBeenCalledOnce();
	});
	it("does not create another exporter or save when cancellation arrives at the recovery handoff", async () => {
		const { value, input, cancel } = context();
		input.exportSession.setExportProgress.mockImplementation(cancel);
		await expect(runMp4Export(value)).resolves.toEqual({ exit: true });
		expect(mocks.modernExport).toHaveBeenCalledOnce();
		expect(mocks.legacyConstruct).not.toHaveBeenCalled();
		expect(mocks.legacyExport).not.toHaveBeenCalled();
		expect(mocks.saveBlob).not.toHaveBeenCalled();
		expect(mocks.streamBlob).not.toHaveBeenCalled();
	});
});

describe("local caption-file exports", () => {
	const sidecar = { format: "both" as const, cues: [{ startMs: 0, endMs: 1000, text: "Hello" }] };
	function withCaptionFiles(
		state: "active" | "free" | "loading" | "signed-out" | "expired" | "needs-sign-in",
	) {
		const { value } = context();
		value.settings.includeCaptionSidecar = true;
		value.input.captionSidecarPayload = sidecar;
		value.billingRef.current = {
			user: state === "signed-out" ? null : { id: "caption-user" },
			loading: state === "loading",
			needsSignIn: state === "needs-sign-in",
			status: {
				billing: {
					plan: state === "free" ? "free" : "pro",
					subscriptionStatus: state === "expired" ? "canceled" : "active",
				},
			},
		} as NonNullable<ExportBranchContext["billingRef"]["current"]>;
		return value;
	}
	it.each([
		"free",
		"loading",
		"signed-out",
		"expired",
		"needs-sign-in",
	] as const)("saves both caption files for %s accounts with a saved opt-in", async (state) => {
		await runMp4Export(withCaptionFiles(state));
		expect(mocks.saveBlob).toHaveBeenCalledWith(
			expect.any(Blob),
			expect.any(String),
			null,
			sidecar,
			expect.any(Object),
		);
	});
	it("passes both caption formats to the save for an active Plus account", async () => {
		await runMp4Export(withCaptionFiles("active"));
		expect(mocks.saveBlob).toHaveBeenCalledWith(
			expect.any(Blob),
			expect.any(String),
			null,
			sidecar,
			expect.any(Object),
		);
	});
	it("keeps captions when the account changes during rendering", async () => {
		const value = withCaptionFiles("active");
		mocks.legacyExport.mockImplementationOnce(async () => {
			value.billingRef.current = null;
			return { success: true, blob: new Blob(["mp4"]) };
		});
		await runMp4Export(value);
		expect(mocks.saveBlob).toHaveBeenCalledWith(
			expect.any(Blob),
			expect.any(String),
			null,
			sidecar,
			expect.any(Object),
		);
	});
});

describe("caption-file partial success feedback", () => {
	it.each([
		"disk",
		"blob",
	] as const)("keeps a %s video saved and warns only for failed caption files", async (storage) => {
		for (const captionSidecarFailed of [undefined, false, true]) {
			vi.clearAllMocks();
			const { value, input } = context();
			const saveResult = {
				success: true,
				path: "/saved/export.mp4",
				captionSidecarFailed,
				message: "EACCES: /private/captions/transcript.vtt",
			};
			if (storage === "disk") {
				mocks.modernExport.mockResolvedValueOnce({
					success: true,
					tempFilePath: "/tmp/export.mp4",
				});
				vi.stubGlobal("window", {
					electronAPI: { finalizeExportedVideo: vi.fn(async () => saveResult) },
				});
			} else {
				mocks.saveBlob.mockResolvedValueOnce({
					saveResult,
					pendingSave: { fileName: "export.mp4" },
				});
			}
			try {
				await expect(runMp4Export(value)).resolves.toEqual({ exit: false });
				expect(value.recordSuccessfulExport).toHaveBeenCalledOnce();
				expect(input.exportSession.setExportedFilePath).toHaveBeenCalledWith(
					saveResult.path,
				);
				expect(toast.error).not.toHaveBeenCalled();
				if (captionSidecarFailed) {
					expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
						"Video saved, but some caption files could not be saved.",
						{ duration: Infinity },
					);
				} else {
					expect(toast.warning).not.toHaveBeenCalled();
				}
			} finally {
				vi.unstubAllGlobals();
			}
		}
	});
});

it.each([
	["download", true, true],
	["download", false, false],
	["share", true, false],
] as const)("routes %s exports with the Metal checkbox set to %s", async (destination, checked, expected) => {
	const { value } = context(destination);
	value.input.exportSettings.nativeMetalExport = checked;
	mocks.modernExport.mockResolvedValueOnce({ success: true, blob: new Blob(["mp4"]) });
	await runMp4Export(value);
	expect(mocks.modernConstruct).toHaveBeenCalledWith(
		expect.objectContaining({ nativeMetalExport: expected }),
	);
});

it("applies the new compression profile exclusively to cloud shares", async () => {
	const download = context("download");
	await runMp4Export(download.value);
	expect(mocks.modernConstruct).toHaveBeenLastCalledWith(
		expect.not.objectContaining({ deliveryProfile: "cloud" }),
	);
	vi.clearAllMocks();
	const share = context("share");
	await runMp4Export(share.value);
	expect(mocks.modernConstruct).toHaveBeenCalledWith(
		expect.objectContaining({
			deliveryProfile: "cloud",
			encodingMode: "balanced",
			backendPreference: "breeze",
		}),
	);
	expect(share.input.ensureSupportedMp4SourceDimensions).toHaveBeenCalledWith(30, "source", 720, {
		pipelineModel: "modern",
		backendPreference: "breeze",
	});
});

it.each([
	{
		name: "default native auto",
		settings: {},
		smoke: {},
		expected: { pipelineModel: "modern", backendPreference: "auto" },
	},
	{
		name: "legacy",
		settings: { pipelineModel: "legacy" },
		smoke: {},
		expected: { pipelineModel: "legacy", backendPreference: "webcodecs" },
	},
	{
		name: "browser-only smoke",
		settings: {},
		smoke: { enabled: true, useNativeExport: false },
		expected: { pipelineModel: "modern", backendPreference: "webcodecs" },
	},
	{
		name: "native smoke",
		settings: {},
		smoke: { enabled: true, useNativeExport: true },
		expected: { pipelineModel: "modern", backendPreference: "breeze" },
	},
] as const)("validates download dimensions using the $name export route", async ({
	settings,
	smoke,
	expected,
}) => {
	const { value, input } = context();
	Object.assign(value.settings, settings);
	Object.assign(input.smokeExportConfig, smoke);
	input.ensureSupportedMp4SourceDimensions.mockRejectedValueOnce(
		new Error("dimension validation"),
	);
	await expect(runMp4Export(value)).rejects.toThrow("dimension validation");
	expect(input.ensureSupportedMp4SourceDimensions).toHaveBeenCalledWith(
		30,
		"medium",
		undefined,
		expected,
	);
});
describe("local exports without a Plus subscription", () => {
	it.each([
		"high",
		"source",
		"custom",
	] as const)("exports %s at 4K while signed out, on Free, or while billing is loading", async (quality) => {
		for (const state of ["signed-out", "free", "loading"] as const) {
			vi.clearAllMocks();
			const { value, input } = context();
			const openPricing = vi.fn();
			value.settings.quality = quality;
			value.billingRef.current =
				state === "signed-out"
					? null
					: ({
							loading: state === "loading",
							status: { billing: { plan: "free" } },
							openPricing,
						} as unknown as NonNullable<ExportBranchContext["billingRef"]["current"]>);
			input.ensureSupportedMp4SourceDimensions.mockResolvedValue({
				width: 3840,
				height: 2160,
				encoderPath: null,
			});
			await expect(runMp4Export(value)).resolves.toEqual({ exit: false });
			expect(mocks.modernConstruct).toHaveBeenCalledWith(
				expect.objectContaining({ width: 3840, height: 2160 }),
			);
			expect(mocks.saveBlob).toHaveBeenCalledOnce();
			expect(openPricing).not.toHaveBeenCalled();
		}
	});
});

describe("webcam background blur fallback", () => {
	it.each([
		"modern",
		"compatibility",
	])("withholds unblurred cloud output on the %s path", async (route) => {
		const { value, input } = context("share");
		const modern = route === "modern";
		const run = modern ? mocks.modernExport : mocks.legacyExport;
		const construct = modern ? mocks.modernConstruct : mocks.legacyConstruct;
		run.mockImplementationOnce(async () => {
			construct.mock.calls[0][0].onWebcamBackgroundBlurWarning?.();
			return { success: true, blob: new Blob(["unblurred"]) };
		});
		await expect(runMp4Export(value)).resolves.toEqual({ exit: false });
		expect(input.exportSession.setExportError).toHaveBeenCalledWith(
			expect.stringContaining("Background blur is unavailable."),
		);
		expect(mocks.streamBlob).not.toHaveBeenCalled();
		expect(mocks.saveBlob).not.toHaveBeenCalled();
		expect(toast.warning).not.toHaveBeenCalled();
	});
	it.each(["agent", "cli"])("blocks unblurred MP4 output for %s", async (destination) => {
		const { value, input } = context();
		if (destination === "agent") value.options = { agentOutputPath: "/tmp/agent.mp4" };
		else {
			input.smokeExportConfig.enabled = true;
			vi.stubGlobal("window", { close: vi.fn() });
		}
		try {
			mocks.modernExport.mockImplementationOnce(async () => {
				mocks.modernConstruct.mock.calls[0][0].onWebcamBackgroundBlurWarning();
				return { success: true, blob: new Blob(["unblurred"]) };
			});
			await runMp4Export(value);
			expect(input.exportSession.setExportError).toHaveBeenCalledWith(
				expect.stringContaining("Background blur is unavailable."),
			);
			expect(mocks.saveBlob).not.toHaveBeenCalled();
			expect(value.recordSuccessfulExport).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("keeps the local fallback and warns only once across recovery", async () => {
		const { value } = context();
		mocks.modernExport.mockImplementationOnce(async () => {
			mocks.modernConstruct.mock.calls[0][0].onWebcamBackgroundBlurWarning();
			return {
				success: false,
				error: "WebGL texture upload failed",
				failureStage: "renderer",
			};
		});
		mocks.legacyExport.mockImplementationOnce(async () => {
			mocks.legacyConstruct.mock.calls[0][0].onWebcamBackgroundBlurWarning();
			return { success: true, blob: new Blob(["local"]) };
		});
		await runMp4Export(value);
		expect(mocks.saveBlob).toHaveBeenCalledOnce();
		expect(toast.warning).toHaveBeenCalledOnce();
	});
});
