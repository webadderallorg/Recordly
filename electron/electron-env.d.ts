/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
	interface ProcessEnv {
		/**
		 * The built directory structure
		 *
		 * ```tree
		 * ├─┬─┬ dist
		 * │ │ └── index.html
		 * │ │
		 * │ ├─┬ dist-electron
		 * │ │ ├── main.js
		 * │ │ └── preload.js
		 * │
		 * ```
		 */
		APP_ROOT: string;
		/** /dist/ or /public/ */
		VITE_PUBLIC: string;
	}
}

interface NativePreviewBackend {
	backend: "ffmpeg-vaapi" | "ffmpeg-cpu";
	fallback?: "vaapi-unavailable" | "vaapi-failed" | "vaapi-incompatible";
}

// Used in Renderer process, expose in `preload.ts`
interface NativeCaptureDiagnostics {
	backend: "windows-wgc" | "mac-screencapturekit" | "browser-store" | "ffmpeg";
	phase: "availability" | "start" | "stop" | "mux";
	timestamp: string;
	sourceId?: string | null;
	sourceType?: "screen" | "window" | "unknown";
	displayId?: number | null;
	displayBounds?: { x: number; y: number; width: number; height: number } | null;
	windowHandle?: number | null;
	helperPath?: string | null;
	outputPath?: string | null;
	systemAudioPath?: string | null;
	microphonePath?: string | null;
	osRelease?: string;
	supported?: boolean;
	helperExists?: boolean;
	fileSizeBytes?: number | null;
	processOutput?: string;
	error?: string;
}

interface UpdateToastState {
	version: string;
	detail: string;
	phase: "available" | "downloading" | "ready" | "error";
	delayMs: number;
	isPreview?: boolean;
	isExperimental?: boolean;
	progressPercent?: number;
	transferredBytes?: number;
	totalBytes?: number;
	remainingBytes?: number;
	bytesPerSecond?: number;
	primaryAction?: "install-and-restart" | "retry-check";
	preparing?: boolean;
	restartAfterDownload?: boolean;
}

interface UpdateStatusSummary {
	status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "ready" | "error";
	currentVersion: string;
	availableVersion: string | null;
	progressPercent?: number;
	detail?: string;
	preparing?: boolean;
	restartAfterDownload?: boolean;
}

type RendererRecordingSessionData = import("./ipc/types").RecordingSessionData;

interface RendererFfmpegAudioMuxMetrics {
	tempVideoWriteMs?: number;
	tempEditedAudioWriteMs?: number;
	ffmpegExecMs?: number;
	muxedVideoReadMs?: number;
	tempVideoBytes?: number;
	tempEditedAudioBytes?: number;
	muxedVideoBytes?: number;
}

interface RendererWindowsGpuExportSummary {
	success?: boolean;
	width?: number;
	height?: number;
	fps?: number;
	seconds?: number;
	mediaMs?: number;
	frames?: number;
	gpuDecodeSurface?: boolean;
	webcamOverlay?: boolean;
	cursorOverlay?: boolean;
	zoomOverlay?: boolean;
	surfacePoolSize?: number;
	adapterIndex?: number;
	adapterVendorId?: number;
	adapterDeviceId?: number;
	adapterDedicatedVideoMemoryMB?: number;
	encoderBackend?: string;
	encoderTuningApplied?: boolean;
	nvencOutputBytes?: number;
	initializeMs?: number;
	initCoInitializeMs?: number;
	initMfStartupMs?: number;
	initD3DDeviceMs?: number;
	initSourceReaderMs?: number;
	initWebcamReaderMs?: number;
	initVideoProcessorMs?: number;
	initTexturesMs?: number;
	initShaderPipelineMs?: number;
	initSinkWriterMs?: number;
	totalMs?: number;
	readMs?: number;
	clearMs?: number;
	videoProcessMs?: number;
	writeSampleMs?: number;
	finalizeMs?: number;
	realtimeMultiplier?: number;
}

interface RendererNativeStaticLayoutChunkMetric {
	index: number;
	startSec: number;
	durationSec: number;
	backend:
		| "cuda-overlay"
		| "cuda-scale-cpu-pad"
		| "cuda-static-composite"
		| "nvidia-cuda-compositor"
		| "macos-metal-compositor"
		| "windows-d3d11-compositor";
	elapsedMs: number;
	outputBytes: number;
	fallbackReason?: string;
	windowsGpuSummary?: RendererWindowsGpuExportSummary;
}

interface RendererNativeStaticLayoutMetrics extends RendererFfmpegAudioMuxMetrics {
	chunkCount: number;
	chunkDurationSec: number;
	chunkExecMs: number;
	concatExecMs?: number;
	staticAssetExecMs?: number;
	fallbackChunkCount: number;
	videoOnlyBytes?: number;
	chunks: RendererNativeStaticLayoutChunkMetric[];
}

interface RendererNativeStaticLayoutProgress {
	sessionId?: string;
	backend?: RendererNativeStaticLayoutChunkMetric["backend"];
	nvidiaCudaFailed?: boolean;
	stage?: "preparing" | "finalizing";
	elapsedMs?: number;
	averageFps?: number;
	instantFps?: number;
	intervalMs?: number;
	intervalFrames?: number;
	intervalDecodeWallMs?: number;
	intervalEncodeMs?: number;
	intervalPipelineWaitMs?: number;
	intervalCompositeMs?: number;
	intervalNvencMs?: number;
	intervalPacketWriteMs?: number;
	intervalWebcamDecodeMs?: number;
	intervalWebcamCopyMs?: number;
	intervalRoiCompositeFrames?: number;
	intervalMonolithicCompositeFrames?: number;
	intervalCopyCompositeFrames?: number;
	currentFrame: number;
	totalFrames: number;
	percentage: number;
}

interface RendererNativeVideoMetadataProbe {
	width: number;
	height: number;
	duration: number;
	mediaStartTime?: number;
	streamStartTime?: number;
	streamDuration?: number;
	frameRate: number;
	frameRateSource?: "metadata" | "fallback";
	codec: string;
	hasAudio: boolean;
	audioCodec?: string;
	audioSampleRate?: number;
}

interface RendererNativeExportCapabilities {
	platform: NodeJS.Platform;
	nvidiaCuda: {
		available: boolean;
		skipReason: string | null;
		hasNvidiaGpu: boolean | null;
		hasWrapper: boolean;
		explicitEnabled: boolean;
		explicitDisabled: boolean;
		userOptInRequired: boolean;
	};
}

interface RendererExportRuntimeInfo {
	appVersion: string;
	platform: NodeJS.Platform;
	/** Architecture of the Electron process, including translated builds. */
	arch: string;
	/** Native host OS product version from Electron, when available. */
	osVersion?: string;
	/** Kernel release from node:os, distinct from macOS product version. */
	kernelRelease: string;
	versions: { electron?: string; chromium?: string; node?: string; v8?: string };
}

interface RendererExportHardwareInfo {
	platform: NodeJS.Platform;
	release: string;
	arch: string;
	cpuModel: string | null;
	logicalProcessors: number;
	totalMemoryGb: number;
	machineModel: string | null;
	gpus: Array<{
		name: string;
		vendor: string | null;
		active: boolean | null;
	}>;
	gpuFeatures: {
		videoDecode: string | null;
		videoEncode: string | null;
		webgl: string | null;
		webgpu: string | null;
	};
}

interface Window {
	electronAPI: {
		metalExportEnabled?: boolean;
		setAppLocale: (locale: string) => Promise<boolean>;
		optimizeGif: (
			requestId: string,
			data: ArrayBuffer,
		) => Promise<{ success: boolean; data?: Uint8Array; error?: string }>;
		cancelGifOptimization: (requestId: string) => Promise<{ success: boolean }>;
		writeClipboardText: (text: string) => Promise<{ success: boolean }>;
		authStorageAvailable: () => Promise<boolean>;
		authStorageMigrate: (items: Record<string, string>) => Promise<void>;
		authStorageGetItem: (key: string, forSignIn?: boolean) => Promise<string | null>;
		authStorageSetItem: (key: string, value: string) => Promise<void | false>;
		authStorageRemoveItem: (key: string) => Promise<void>;
		iosCapture: import("../src/shared/iosCaptureAPI").IOSCaptureAPI;
		hudOverlaySetIgnoreMouse: (ignore: boolean) => void;
		hudOverlaySetPopoverOpen: (open: boolean) => void;
		hudOverlaySetSourceSelectionActive: (active: boolean) => void;
		hudOverlayDrag: (phase: "start" | "move" | "end", screenX: number, screenY: number) => void;
		hudOverlayHide: () => void;
		hudOverlayClose: () => void;
		getEditorMode: () => Promise<boolean>;
		onEditorModeChanged: (callback: (inEditor: boolean) => void) => () => void;
		onHudOverlayShown?: (
			callback: (
				dockIcon: import("../src/components/launch/skydive/flight").Rect | null,
			) => void,
		) => () => void;
		hudOverlayRendererReady: () => void;
		hudOverlaySetWebcamPreviewVisible: (visible: boolean) => void;
		hudOverlaySetInteractiveBounds: (
			bounds: Array<{
				left: number;
				top: number;
				right: number;
				bottom: number;
				shape?: "ellipse";
			}> | null,
			recordingShape?: import("./hudOverlayBounds").HudOverlayRegion[],
		) => void;
		getHudOverlayCaptureProtection: () => Promise<{ success: boolean; enabled: boolean }>;
		getHudOverlayMousePassthroughSupported: () => Promise<{
			success: boolean;
			supported: boolean;
			dragX11Window?: boolean;
		}>;
		setHudOverlayCaptureProtection: (
			enabled: boolean,
		) => Promise<{ success: boolean; enabled: boolean }>;
		getAssetBasePath: () => Promise<string | null>;
		getSources: (opts: Electron.SourcesOptions) => Promise<ProcessedDesktopSource[]>;
		showProjectDashboard: () => Promise<void>;
		openLoadingRecordingEditor: () => Promise<{ success: boolean }>;
		waitForRecordingEditor: () => Promise<{ error?: string }>;
		finishRecordingEditor: (error?: string) => Promise<void>;
		switchToEditor: () => Promise<void>;
		openSourceSelector: () => Promise<void>;
		isWaylandScreenCastMissing: () => Promise<boolean>;
		selectSource: (source: ProcessedDesktopSource) => Promise<ProcessedDesktopSource>;
		showSourceHighlight: (source: ProcessedDesktopSource) => Promise<{ success: boolean }>;
		/** Opens the capture picker on every display and resolves when it closes. */
		pickCaptureTarget: () => Promise<{
			success: boolean;
			canceled?: boolean;
			record?: boolean;
			source?: ProcessedDesktopSource;
			message?: string;
		}>;
		completeCapturePick: (pick: CapturePick | null) => Promise<void>;
		resizeCaptureWindow: (input: {
			windowId: string;
			width: number;
			height: number;
		}) => Promise<
			{ success: true; window: CapturePickerWindow } | { success: false; error: string }
		>;
		onCapturePickerWindowResized: (
			callback: (window: CapturePickerWindow) => void,
		) => () => void;
		getCapturePickerContext: (displayId: number) => Promise<{
			displayBounds: CaptureArea | null;
			lastArea: CaptureArea | null;
			allowArea: boolean;
			/** Windows across displays, front to back; the picker clips them locally. */
			windows: CapturePickerWindow[];
			cursor: { x: number; y: number } | null;
		}>;
		/** Reveals the picker window once it has painted its first state. */
		capturePickerReady: () => void;
		getSelectedSource: () => Promise<ProcessedDesktopSource | null>;
		getSelectedWindowIcon: (sourceId: string) => Promise<string | null>;
		onSelectedSourceChanged: (
			callback: (source: ProcessedDesktopSource | null) => void,
		) => () => void;
		startNativeScreenRecording: (
			source: ProcessedDesktopSource,
			options?: {
				capturesSystemAudio?: boolean;
				capturesMicrophone?: boolean;
				microphoneDeviceId?: string;
				microphoneLabel?: string;
				startLinuxCapturePaused?: boolean;
			},
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
			userNotified?: boolean;
			captureCancelled?: boolean;
			windowUnavailable?: boolean;
			displayChanged?: boolean;
			microphoneFallbackRequired?: boolean;
			systemAudioCaptureUnavailable?: boolean;
		}>;
		recoverRecordingOwner: () => Promise<void>;
		reserveRecordingSession: () => Promise<{
			success: boolean;
			message: string;
			token: string;
		}>;
		releaseRecordingStartup: (token: string) => void;
		stopNativeScreenRecording: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		recoverNativeScreenRecording: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getLastNativeCaptureDiagnostics: () => Promise<{
			success: boolean;
			diagnostics?: NativeCaptureDiagnostics | null;
		}>;
		pauseNativeScreenRecording: () => Promise<{
			success: boolean;
			message?: string;
			error?: string;
		}>;
		resumeNativeScreenRecording: () => Promise<{
			success: boolean;
			message?: string;
			error?: string;
		}>;
		pauseCursorCapture: (pausedAtMs?: number) => Promise<{
			success: boolean;
			message?: string;
			error?: string;
		}>;
		resumeCursorCapture: (resumedAtMs?: number) => Promise<{
			success: boolean;
			message?: string;
			error?: string;
		}>;
		beginWindowsRecordingCursorCapture?: () => Promise<void>;
		startFfmpegRecording: (
			source: ProcessedDesktopSource,
		) => Promise<{ success: boolean; path?: string; message?: string; error?: string }>;
		stopFfmpegRecording: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		openRecordingFileStream: (
			fileName: string,
			mimeType: string,
			timeOffsetMs?: number,
		) => Promise<{
			success: boolean;
			streamId?: string;
			path?: string;
			error?: string;
		}>;
		appendRecordingFileStream: (
			streamId: string,
			chunk: ArrayBuffer,
		) => Promise<{
			success: boolean;
			error?: string;
		}>;
		closeRecordingFileStream: (
			streamId: string,
			durationMs?: number,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		discardRecordingFileStream: (
			streamId: string,
		) => Promise<{ success: boolean; error?: string }>;
		storeRecordedVideo: (
			videoData: ArrayBuffer,
			fileName: string,
		) => Promise<{ success: boolean; path?: string; message?: string }>;
		storeMicrophoneSidecar: (
			audioData: ArrayBuffer,
			videoPath: string,
			options?: {
				startDelayMs?: number;
				browserMicrophoneProfile?: string;
				requestedBrowserMicrophoneProfile?: string | null;
				requestedConstraints?: unknown;
				mediaTrackSettings?: Record<string, boolean | number | string>;
				audioInputDevices?: Array<{
					deviceId: string;
					groupId?: string;
					label: string;
				}>;
				mediaRecorder?: {
					mimeType?: string;
					audioBitsPerSecond?: number;
					timesliceMs?: number;
				};
				chunkEvents?: Array<{
					index: number;
					size: number;
					elapsedMs: number;
					deltaMs: number | null;
					recordedElapsedMs?: number;
					recordedDeltaMs?: number | null;
				}>;
				pauseIntervals?: Array<{
					startElapsedMs: number;
					endElapsedMs?: number;
					durationMs?: number;
				}>;
			},
		) => Promise<{ success: boolean; path?: string; error?: string }>;
		getRecordedVideoPath: () => Promise<{ success: boolean; path?: string; message?: string }>;
		listAssetDirectory: (relativeDir: string) => Promise<{
			success: boolean;
			files?: string[];
			error?: string;
		}>;
		getDesktopWallpaper: () => Promise<{ success: boolean; path?: string; error?: string }>;
		readLocalFile: (
			filePath: string,
		) => Promise<{ success: boolean; data?: Uint8Array; error?: string }>;
		generateWallpaperThumbnail: (
			filePath: string,
		) => Promise<{ success: boolean; data?: Uint8Array; error?: string }>;
		probeNativeVideoMetadata: (filePath: string) => Promise<{
			success: boolean;
			metadata?: RendererNativeVideoMetadataProbe;
			error?: string;
		}>;
		getNativeExportCapabilities: () => Promise<{
			success: boolean;
			capabilities?: RendererNativeExportCapabilities;
			error?: string;
		}>;
		getExportHardwareInfo: () => Promise<{
			success: boolean;
			hardware?: RendererExportHardwareInfo;
			error?: string;
		}>;
		nativeStaticLayoutExport: (options: {
			sessionId?: string;
			inputPath: string;
			width: number;
			height: number;
			frameRate: number;
			bitrate: number;
			encodingMode: "fast" | "balanced" | "quality";
			durationSec: number;
			contentWidth: number;
			contentHeight: number;
			offsetX: number;
			offsetY: number;
			sourceCropX?: number;
			sourceCropY?: number;
			sourceCropWidth?: number;
			sourceCropHeight?: number;
			backgroundColor: string;
			backgroundImagePath?: string | null;
			backgroundBlurPx?: number;
			borderRadius?: number;
			shadowIntensity?: number;
			webcamInputPath?: string | null;
			webcamLeft?: number;
			webcamTop?: number;
			webcamSize?: number;
			webcamRadius?: number;
			webcamShadowIntensity?: number;
			webcamMirror?: boolean;
			webcamTimeOffsetMs?: number;
			cursorTelemetry?: Array<{
				timeMs: number;
				cx: number;
				cy: number;
				cursorTypeIndex?: number;
				bounceScale?: number;
				visible?: boolean;
			}>;
			cursorSize?: number;
			cursorAtlasPngDataUrl?: string | null;
			cursorAtlasEntries?: Array<{
				index: number;
				x: number;
				y: number;
				width: number;
				height: number;
				anchorX: number;
				anchorY: number;
				aspectRatio: number;
			}>;
			metalFrames?: Float32Array;
			metalClicks?: string;
			metalWallpaper?: string;
			backgroundVideoPath?: string | null;
			metalLayers?: import("../src/shared/metalFrame").MetalLayers;
			metalShadow?: string;
			metalShadowPadding?: number;
			zoomTelemetry?: Array<{ timeMs: number; scale: number; x: number; y: number }>;
			timelineSegments?: Array<{
				sourceStartMs: number;
				sourceEndMs: number;
				outputStartMs: number;
				outputEndMs: number;
				speed: number;
			}>;
			chunkDurationSec?: number;
			experimentalWindowsGpuCompositor?: boolean;
			experimentalNvidiaCudaExport?: boolean;
			audioOptions?: {
				audioMode?: "none" | "copy-source" | "trim-source" | "edited-track";
				audioSourcePath?: string | null;
				audioSourceCodec?: string | null;
				audioSourceSampleRate?: number;
				outputDurationSec?: number;
				trimSegments?: Array<{ startMs: number; endMs: number }>;
				editedTrackStrategy?: "filtergraph-fast-path" | "offline-render-fallback";
				editedTrackSegments?: Array<{ startMs: number; endMs: number; speed: number }>;
				editedAudioData?: ArrayBuffer;
				editedAudioPath?: string;
				editedAudioMimeType?: string | null;
			};
		}) => Promise<{
			success: boolean;
			tempPath?: string;
			encoderName?: string;
			error?: string;
			metrics?: RendererNativeStaticLayoutMetrics;
		}>;
		nativeStaticLayoutExportCancel: (sessionId: string) => Promise<{
			success: boolean;
		}>;
		onNativeStaticLayoutExportProgress: (
			callback: (progress: RendererNativeStaticLayoutProgress) => void,
		) => () => void;
		nativeVideoExportStart: (options: {
			width: number;
			height: number;
			frameRate: number;
			bitrate: number;
			encodingMode: "fast" | "balanced" | "quality";
			inputMode?: "rawvideo" | "h264-stream";
			deliveryProfile?: "cloud";
		}) => Promise<{
			success: boolean;
			sessionId?: string;
			encoderName?: string;
			error?: string;
		}>;
		nativeVideoExportWriteFrame: (
			sessionId: string,
			frameData: Uint8Array,
		) => Promise<{ success: boolean; error?: string }>;
		nativeVideoExportWriteFrames: (
			sessionId: string,
			frameDataList: Uint8Array[],
		) => Promise<{ success: boolean; error?: string }>;
		nativeVideoExportFinish: (
			sessionId: string,
			options?: {
				audioMode?: "none" | "copy-source" | "trim-source" | "edited-track";
				audioSourcePath?: string | null;
				audioSourceCodec?: string | null;
				audioSourceSampleRate?: number;
				outputDurationSec?: number;
				trimSegments?: Array<{ startMs: number; endMs: number }>;
				editedTrackStrategy?: "filtergraph-fast-path" | "offline-render-fallback";
				editedTrackSegments?: Array<{ startMs: number; endMs: number; speed: number }>;
				editedAudioData?: ArrayBuffer;
				editedAudioPath?: string;
				editedAudioMimeType?: string | null;
			},
		) => Promise<{
			success: boolean;
			tempPath?: string;
			encoderName?: string;
			error?: string;
			metrics?: RendererFfmpegAudioMuxMetrics;
		}>;
		nativeVideoExportCancel: (
			sessionId: string,
		) => Promise<{ success: boolean; error?: string }>;
		muxExportedVideoAudio: (
			videoData: ArrayBuffer,
			options?: {
				audioMode?: "none" | "copy-source" | "trim-source" | "edited-track";
				audioSourcePath?: string | null;
				audioSourceCodec?: string | null;
				audioSourceSampleRate?: number;
				outputDurationSec?: number;
				trimSegments?: Array<{ startMs: number; endMs: number }>;
				editedTrackStrategy?: "filtergraph-fast-path" | "offline-render-fallback";
				editedTrackSegments?: Array<{ startMs: number; endMs: number; speed: number }>;
				editedAudioData?: ArrayBuffer;
				editedAudioPath?: string;
				editedAudioMimeType?: string | null;
			},
		) => Promise<{
			success: boolean;
			tempPath?: string;
			error?: string;
			metrics?: RendererFfmpegAudioMuxMetrics;
		}>;
		muxExportedVideoAudioFromPath: (
			videoPath: string,
			options?: {
				audioMode?: "none" | "copy-source" | "trim-source" | "edited-track";
				audioSourcePath?: string | null;
				audioSourceCodec?: string | null;
				audioSourceSampleRate?: number;
				outputDurationSec?: number;
				trimSegments?: Array<{ startMs: number; endMs: number }>;
				editedTrackStrategy?: "filtergraph-fast-path" | "offline-render-fallback";
				editedTrackSegments?: Array<{ startMs: number; endMs: number; speed: number }>;
				editedAudioData?: ArrayBuffer;
				editedAudioPath?: string;
				editedAudioMimeType?: string | null;
			},
		) => Promise<{
			success: boolean;
			tempPath?: string;
			error?: string;
			metrics?: RendererFfmpegAudioMuxMetrics;
		}>;
		openExportStream: (options?: { extension?: string }) => Promise<{
			success: boolean;
			streamId?: string;
			tempPath?: string;
			error?: string;
		}>;
		writeExportStreamChunk: (
			streamId: string,
			position: number,
			chunk: Uint8Array,
		) => Promise<{ success: boolean; error?: string }>;
		closeExportStream: (
			streamId: string,
			options?: { abort?: boolean },
		) => Promise<{
			success: boolean;
			tempPath?: string;
			bytesWritten?: number;
			error?: string;
		}>;
		finalizeExportedVideo: (payload: {
			tempPath: string;
			fileName: string;
			outputPath?: string | null;
			captionSidecar?: {
				format: "srt" | "vtt" | "both";
				cues: Array<{
					startMs: number;
					endMs: number;
					text: string;
				}>;
			};
		}) => Promise<{
			success: boolean;
			path?: string;
			canceled?: boolean;
			message?: string;
			captionSidecarFailed?: boolean;
			error?: string;
		}>;
		discardExportedTemp: (tempPath: string) => Promise<{ success: boolean; error?: string }>;
		getVideoAudioFallbackPaths: (videoPath: string) => Promise<{
			success: boolean;
			paths: string[];
			startDelayMsByPath?: Record<string, number>;
			error?: string;
		}>;
		canTrackPortalFrame: (frame: { width: number; height: number }) => Promise<boolean>;
		setRecordingState: (
			recording: boolean,
			startedAtMs?: number,
			portalFrame?: { width: number; height: number },
			screenStreamId?: string,
		) => Promise<void>;
		scanMaskRegions: (
			request: import("./ipc/register/visionMasks").ScanRequest,
		) => Promise<import("./ipc/register/visionMasks").ScanFrame[]>;
		cancelMaskTracking: () => Promise<void>;
		getCursorTelemetry: (videoPath?: string) => Promise<{
			success: boolean;
			samples: CursorTelemetryPoint[];
			shortcutMarkers?: import("../src/shared/recordingShortcuts").ShortcutMarker[];
			recordingZoomMarkers?: Pick<CursorTelemetryPoint, "timeMs" | "cx" | "cy">[];
			message?: string;
			error?: string;
		}>;
		setCursorTelemetry: (
			videoPath: string | undefined,
			samples: CursorTelemetryPoint[],
		) => Promise<{
			success: boolean;
			samples: CursorTelemetryPoint[];
			message?: string;
			error?: string;
		}>;
		getSystemCursorAssets: () => Promise<{
			success: boolean;
			cursors: Record<string, SystemCursorAsset>;
			error?: string;
		}>;
		onStopRecordingFromTray: (callback: () => void) => () => void;
		onRecordingStateChanged: (
			callback: (state: { recording: boolean; sourceName: string }) => void,
		) => () => void;
		onRecordingSessionChanged: (
			callback: (session: RendererRecordingSessionData | null) => void,
		) => () => void;
		onRecordingInterrupted: (
			callback: (state: { reason: string; message: string }) => void,
		) => () => void;
		onCursorStateChanged: (
			callback: (state: { cursorType: CursorTelemetryPoint["cursorType"] }) => void,
		) => () => void;
		openExternalUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
		getAccessibilityPermissionStatus: () => Promise<{
			success: boolean;
			trusted: boolean;
			prompted: boolean;
			error?: string;
		}>;
		requestAccessibilityPermission: () => Promise<{
			success: boolean;
			trusted: boolean;
			prompted: boolean;
			error?: string;
		}>;
		getScreenRecordingPermissionStatus: () => Promise<{
			success: boolean;
			status: string;
			error?: string;
		}>;
		getMediaPermissionStatus: (inspectWindowsCamera?: boolean) => Promise<{
			success: boolean;
			microphone: string;
			camera: string;
			error?: string;
		}>;
		requestMediaPermission: (
			device: "microphone" | "camera",
		) => Promise<{ success: boolean; granted?: boolean; error?: string }>;
		openMediaPermissionPreferences: (device: "microphone" | "camera") => Promise<{
			success: boolean;
			error?: string;
		}>;
		openScreenRecordingPreferences: (
			preview?: boolean,
		) => Promise<{ success: boolean; error?: string }>;
		preloadPermissionAccessories: (
			permissions: ("screen" | "accessibility")[],
		) => Promise<void>;
		requestRecordingPermissionPrompt: (
			permission: "screen" | "accessibility",
		) => Promise<{ success: boolean; error?: string }>;
		startPermissionAccessoryDrag: () => Promise<{ success: boolean }>;
		closePermissionAccessory: () => Promise<{ success: boolean }>;
		openAccessibilityPreferences: (
			preview?: boolean,
		) => Promise<{ success: boolean; error?: string }>;
		suggestExportFileName?: (
			fileName: string,
			sidecarFormat?: "srt" | "vtt" | "both",
		) => Promise<string | null>;
		saveExportedVideo: (
			videoData: ArrayBuffer,
			fileName: string,
			captionSidecar?: {
				format: "srt" | "vtt" | "both";
				cues: Array<{
					startMs: number;
					endMs: number;
					text: string;
				}>;
			},
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			captionSidecarFailed?: boolean;
			error?: string;
			canceled?: boolean;
		}>;
		writeExportedVideoToPath: (
			videoData: ArrayBuffer,
			outputPath: string,
			captionSidecar?: {
				format: "srt" | "vtt" | "both";
				cues: Array<{
					startMs: number;
					endMs: number;
					text: string;
				}>;
			},
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			captionSidecarFailed?: boolean;
			error?: string;
			canceled?: boolean;
		}>;
		importWallpaperVideo: (file: File) => Promise<{ success: boolean; path?: string }>;
		searchUnsplashWallpapers: (
			query: string | undefined,
			token: string,
			feed?: boolean,
		) => Promise<import("../src/lib/unsplashWallpapers").UnsplashSearchResult>;
		trackUnsplashWallpaper: (downloadLocation: string) => Promise<boolean>;
		saveUnsplashWallpaperCopy: (imageUrl: string, downloadLocation: string) => Promise<boolean>;
		findUnsplashWallpaperCopy: (imageUrl: string) => Promise<string | null>;
		openVideoFilePicker: (options?: {
			includeProjects?: boolean;
			preserveProjectPath?: boolean;
		}) => Promise<{
			success: boolean;
			kind?: "media" | "project";
			path?: string;
			project?: unknown;
			recovered?: boolean;
			extension?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		openAudioFilePicker: () => Promise<{ success: boolean; path?: string; canceled?: boolean }>;
		openWhisperExecutablePicker: () => Promise<{
			success: boolean;
			path?: string;
			canceled?: boolean;
			error?: string;
		}>;
		openWhisperModelPicker: () => Promise<{
			success: boolean;
			path?: string;
			canceled?: boolean;
			error?: string;
		}>;
		getWhisperSmallModelStatus: () => Promise<{
			success: boolean;
			exists: boolean;
			path?: string | null;
			error?: string;
		}>;
		downloadWhisperSmallModel: () => Promise<{
			success: boolean;
			path?: string;
			alreadyDownloaded?: boolean;
			error?: string;
		}>;
		deleteWhisperSmallModel: () => Promise<{ success: boolean; error?: string }>;
		onWhisperSmallModelDownloadProgress: (
			callback: (state: {
				status: "idle" | "downloading" | "downloaded" | "error";
				progress: number;
				path?: string | null;
				error?: string;
			}) => void,
		) => () => void;
		getCaptionModelStatus: (
			modelId: import("../src/shared/captionModels").CaptionModelId,
		) => Promise<{ success: boolean; exists: boolean; path?: string | null; error?: string }>;
		downloadCaptionModel: (
			modelId: import("../src/shared/captionModels").CaptionModelId,
		) => Promise<{ success: boolean; path?: string; error?: string }>;
		deleteCaptionModel: (
			modelId: import("../src/shared/captionModels").CaptionModelId,
		) => Promise<{ success: boolean; error?: string }>;
		onCaptionModelDownloadProgress: (
			callback: (
				state: import("../src/shared/captionModels").CaptionModelDownloadProgress,
			) => void,
		) => () => void;

		getParakeetModelStatus: () => Promise<{
			success: boolean;
			exists: boolean;
			path?: string | null;
			error?: string;
		}>;
		downloadParakeetModel: () => Promise<{
			success: boolean;
			path?: string;
			alreadyDownloaded?: boolean;
			error?: string;
		}>;
		deleteParakeetModel: () => Promise<{ success: boolean; error?: string }>;
		onParakeetModelDownloadProgress: (
			callback: (state: {
				status: "idle" | "downloading" | "downloaded" | "error";
				progress: number;
				path?: string | null;
				error?: string;
			}) => void,
		) => () => void;
		generateAutoCaptions: (options: {
			captionModelId?: import("../src/shared/captionModels").CaptionModelId;
			videoPath: string;
			whisperExecutablePath?: string;
			whisperModelPath?: string;
			engine?: "parakeet" | "whisper";
			parakeetModelPath?: string;
			language?: string;
		}) => Promise<{
			success: boolean;
			cues?: AutoCaptionCue[];
			message?: string;
			error?: string;
		}>;
		prepareCheckpointMedia: (media: {
			captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
			videoPath: string;
			webcamPath?: string | null;
			timeOffsetMs?: number;
		}) => Promise<
			| { success: false }
			| {
					success: true;
					token: string;
					session: {
						captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
						hideOverlayCursorByDefault?: boolean;
					};
			  }
		>;
		commitCheckpointMedia: (token: string) => boolean;
		setCurrentVideoPath: (
			path: string,
			options?: {
				preserveProjectPath?: boolean;
				captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
				hideOverlayCursorByDefault?: boolean;
				captureSourceKind?: "screen" | "window";
			},
		) => Promise<{ success: boolean; webcamPath: string | null }>;
		setCurrentRecordingSession: (
			session: {
				captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
				videoPath: string;
				webcamPath?: string | null;
				timeOffsetMs?: number;
				hideOverlayCursorByDefault?: boolean;
				captureSourceKind?: "screen" | "window";
			},
			options?: { preserveProjectPath?: boolean; supplemental?: boolean },
		) => Promise<{ success: boolean }>;
		getRecordingCaptureMetadata: (filePath: string) => Promise<{
			success: boolean;
			captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
		}>;
		getCurrentRecordingSession: () => Promise<{
			success: boolean;
			session?: {
				captureMetadata?: import("../src/shared/iosCapture").CaptureMetadata;
				videoPath: string;
				webcamPath?: string | null;
				timeOffsetMs?: number;
				hideOverlayCursorByDefault?: boolean;
				captureSourceKind?: "screen" | "window";
			};
		}>;
		getCurrentVideoPath: () => Promise<{ success: boolean; path?: string }>;
		clearCurrentVideoPath: () => Promise<{ success: boolean }>;
		getRecordingThumbnail: (
			filePath: string,
		) => Promise<import("../src/types/recordingLibrary").LibraryResult<string>>;
		finishRecordingImport: (
			keepPath: string,
			commit?: boolean,
		) => Promise<{ success: boolean; error?: string }>;
		cancelRecordingImport: () => Promise<{ success: boolean }>;
		cacheProjectThumbnail: (
			projectPath: string,
			revision: string,
			dataUrl: string,
		) => Promise<import("../src/types/recordingLibrary").LibraryResult<string | null>>;
		getProjectPreview: (
			projectPath: string,
		) => Promise<
			import("../src/types/recordingLibrary").LibraryResult<
				import("../src/types/projectPreview").ProjectPreviewData
			>
		>;
		findDuplicateRecordingSources: () => Promise<
			import("../src/types/recordingLibrary").LibraryResult<string[][]>
		>;
		listRecordings: (
			includeSources?: boolean,
		) => Promise<
			import("../src/types/recordingLibrary").LibraryResult<
				import("../src/types/recordingLibrary").RecordingLibraryEntry[]
			>
		>;
		setRecordingsRemoved: (
			paths: string[],
			removed: boolean,
		) => Promise<import("../src/types/recordingLibrary").LibraryResult<null>>;
		trashRecordingSources: (
			paths: string[],
			protectedSources?: string[],
		) => Promise<
			import("../src/types/recordingLibrary").LibraryResult<{
				deleted: string[];
				errors: string[];
			}>
		>;
		importRecording: (
			currentPath: string,
			recordingPath: string,
			webcam?: import("../src/types/recordingLibrary").RecordingWebcamSource,
		) => Promise<
			import("../src/types/recordingLibrary").LibraryResult<
				import("../src/types/recordingLibrary").RecordingImportResult
			>
		>;
		deleteRecordingFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;
		getLocalMediaUrl: (
			filePath: string,
		) => Promise<{ success: true; url: string } | { success: false }>;
		openPreviewProxy?: (
			sourcePath: string,
			regenerate?: boolean,
			profile?: import("../src/lib/preview-proxy/profile").PreviewProxyProfile,
		) => Promise<{
			id: string;
			sourceUrl: string;
			/** A hit has no open writer; only misses must be finished or discarded. */
			url?: string;
		}>;
		writePreviewProxy?: (id: string, position: number, chunk: Uint8Array) => Promise<void>;
		onPreviewProxyInvalidated?: (callback: (id: string) => void) => () => void;
		releasePreviewProxy?: (id: string) => Promise<void>;
		finishPreviewProxy?: (id: string, keep: boolean) => Promise<{ url?: string }>;
		transcodeNativePreviewProxy?: (id: string) => Promise<NativePreviewBackend>;
		getPreviewProxyProgress?: (id: string) => Promise<number>;
		inspectMediaPreview?: (previewUrl: string) => Promise<
			| {
					success: true;
					evidence: import("../src/shared/previewDiagnostics").PreviewSourceDiagnostics;
			  }
			| { success: false }
		>;
		saveProjectFile: (
			projectData: unknown,
			suggestedName?: string,
			existingProjectPath?: string,
			thumbnailDataUrl?: string | null,
		) => Promise<{
			success: boolean;
			path?: string;
			warning?: string;
			projectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		saveProjectFileNamed: (
			projectData: unknown,
			projectName: string,
			thumbnailDataUrl?: string | null,
			mode?: "rename" | "copy",
		) => Promise<{
			success: boolean;
			path?: string;
			warning?: string;
			projectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadProjectFile: () => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			recovered?: boolean;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadCurrentProjectFile: () => Promise<{
			success: boolean;
			path?: string;
			missingRecordingPath?: string | null;
			project?: unknown;
			recovered?: boolean;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		getProjectsDirectory: () => Promise<{
			success: boolean;
			path?: string;
			error?: string;
		}>;
		showRecordingPermissions: () => Promise<void>;
		showRecordingHud: (options?: { hideEditor?: boolean }) => Promise<void>;
		showOnboardingWindow: (options?: { preview?: boolean }) => Promise<boolean>;
		replayOnboardingIntro?: () => Promise<boolean>;
		closeOnboardingWindow: () => Promise<boolean>;
		resolveStartupOnboarding: (action: "show" | "continue" | "restart") => Promise<boolean>;
		reportOnboardingIntro: (stage: "ready" | "finished" | "skipped") => void;
		onOnboardingIntroShown: (callback: () => void) => () => void;
		waitForOnboardingBanner: () => Promise<void>;
		onOnboardingSoundtrackStart: (callback: () => void) => () => void;
		onOnboardingSoundtrackStop: (callback: () => Promise<void>) => () => void;
		createProjectFile: (
			data: unknown,
			thumbnail?: string | null,
		) => Promise<{
			success: boolean;
			path?: string;
			warning?: string;
			projectId?: string;
			message?: string;
			canceled?: boolean;
		}>;
		duplicateLibraryProject: (
			path: string,
		) => Promise<{ success: boolean; path?: string; error?: string; warning?: string }>;
		renameLibraryProject: (
			path: string,
			name: string,
		) => Promise<{ success: boolean; path?: string; error?: string }>;
		reviewProjectDeletion: (
			paths: string[],
			protectedSources?: string[],
		) => Promise<{
			success: boolean;
			sourceCount?: number;
			preservedSourceCount?: number;
			error?: string;
		}>;
		trashProjectFiles: (
			paths: string[],
			options?: { includeSources?: boolean; protectedSources?: string[] },
		) => Promise<{
			success: boolean;
			deleted: string[];
			errors: string[];
			sourcesDeleted?: string[];
			sourcesKept?: string[];
		}>;
		onProjectThumbnailReady: (
			callback: (ready: { path: string; thumbnailPath: string; updatedAt: number }) => void,
		) => () => void;
		listProjectFiles: () => Promise<{
			success: boolean;
			projectsDir?: string | null;
			warning?: string;
			entries: Array<{
				path: string;
				name: string;
				createdAt?: number;
				updatedAt: number;
				thumbnailPath: string | null;
				isCurrent: boolean;
				isInProjectsDirectory: boolean;
			}>;
			error?: string;
		}>;
		openProjectFileAtPath: (
			filePath: string,
			source?: "agent",
		) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			recovered?: boolean;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		relinkProjectRecording: (filePath: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			recovered?: boolean;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		openProjectsDirectory: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		installDownloadedUpdate: () => Promise<{
			success: boolean;
			message?: string;
			code?: "restart-blocked";
		}>;
		downloadAvailableUpdate: (
			installAfterDownload?: boolean,
		) => Promise<{ success: boolean; message?: string }>;
		deferDownloadedUpdate: (delayMs?: number) => Promise<{
			success: boolean;
			message?: string;
		}>;
		dismissUpdateToast: () => Promise<{ success: boolean }>;
		skipUpdateVersion: () => Promise<{ success: boolean; message?: string }>;
		getCurrentUpdateToastPayload: () => Promise<UpdateToastState | null>;
		listReleaseVersions: () => Promise<{
			success: boolean;
			versions: { tag: string; version: string; prerelease: boolean; publishedAt: string }[];
		}>;
		downloadReleaseVersion: (tag: string) => Promise<{ success: boolean }>;
		getUpdateStatusSummary: () => Promise<UpdateStatusSummary>;
		isOfficialRelease: () => Promise<boolean>;
		getExperimentalUpdatesEnabled: () => Promise<boolean | null>;
		getAutomaticUpdateDownloadsEnabled: () => Promise<boolean>;
		setAutomaticUpdateDownloadsEnabled: (
			enabled: boolean,
		) => Promise<{ success: boolean; enabled: boolean; error?: string }>;
		getApplicationPreferences: () => Promise<{
			success: boolean;
			showInDock: boolean;
			hideWhileRecording: boolean;
			dimOutsideRecording: boolean;
			launchAtLogin: boolean;
			launchAtLoginSupported: boolean;
			platform: string;
			error?: string;
		}>;
		setApplicationPreferences: (patch: {
			showInDock?: boolean;
			hideWhileRecording?: boolean;
			dimOutsideRecording?: boolean;
			launchAtLogin?: boolean;
		}) => ReturnType<Window["electronAPI"]["getApplicationPreferences"]>;
		setExperimentalUpdatesEnabled: (enabled: boolean) => Promise<{
			success: boolean;
			enabled: boolean;
			error?: string;
		}>;
		previewUpdateToast: () => Promise<{ success: boolean }>;
		checkForAppUpdates: () => Promise<{ success: boolean; logPath: string }>;
		onUpdateToastStateChanged: (
			callback: (payload: UpdateToastState | null) => void,
		) => () => void;
		onUpdateReadyToast: (
			callback: (payload: {
				version: string;
				detail: string;
				delayMs: number;
				isPreview?: boolean;
			}) => void,
		) => () => void;
		agentCheckpoint: (
			request: import("../src/shared/editorAgent").CheckpointRequest,
		) => Promise<unknown>;
		detectAgents?: () => Promise<import("../src/shared/editorAgent").AgentClient[]>;
		agentSettings?: (
			action?: import("../src/shared/editorAgent").AgentAction,
		) => Promise<import("../src/shared/editorAgent").AgentStatus>;
		agentCaptureReceipt?: (receipt: { recordingId: string; fileName: string }) => void;
		onAgentRequest?: (
			callback: import("../src/shared/editorAgent").EditorListener,
		) => () => void;
		onMenuLoadProject: (callback: () => void) => () => void;
		onMenuSaveProject: (callback: () => void) => () => void;
		onMenuSaveProjectAs: (callback: () => void) => () => void;
		getWindowChrome: () => Promise<{
			trafficLightsVisible: boolean;
			customControls?: boolean;
			maximized?: boolean;
		}>;
		windowControl: (action: "minimize" | "maximize" | "close") => Promise<{ success: boolean }>;
		onWindowChromeChanged: (
			callback: (chrome: {
				trafficLightsVisible: boolean;
				customControls?: boolean;
				maximized?: boolean;
			}) => void,
		) => () => void;
		getPlatform: () => Promise<string>;
		isWindowFullscreen: () => Promise<boolean>;
		onWindowFullscreenChanged: (callback: (isFullscreen: boolean) => void) => () => void;
		getLinuxWindowSystem: () => Promise<"wayland" | "x11" | null>;
		ackAuthCallbackUrl: (url: string) => Promise<void>;
		getPendingAuthCallbackUrl: () => Promise<string | null>;
		onAuthCallbackUrl: (callback: (url: string) => void) => () => void;
		revealInFolder: (
			filePath: string,
		) => Promise<{ success: boolean; error?: string; message?: string }>;
		cloudShareBeginExport?: (input: {
			endpoint: string;
			token: string;
			title: string;
			uploadId: string;
		}) => Promise<{ success: boolean }>;
		cloudShareUpload: (input: {
			filePath: string;
			endpoint: string;
			token?: string;
			title?: string;
			notes?: string;
			uploadId?: string;
		}) => Promise<{
			success: boolean;
			uploadId?: string;
			shareUrl?: string;
			canceled?: boolean;
			error?: string;
		}>;
		cloudShareManage: (input: {
			endpoint: string;
			token: string;
			action: "list" | "delete";
			shareCode?: string;
			cursor?: string;
		}) => Promise<{
			success: boolean;
			error?: string;
			httpStatus?: number;
			resourceMissing?: boolean;
			videos?: Array<{
				code: string;
				createdAt?: string;
				title: string;
				size: number;
				ready: boolean;
				url: string;
			}>;
			nextCursor?: string;
		}>;
		desktopLicense: (
			input: import("../src/types/desktopLicense").LicenseInput,
		) => Promise<import("../src/types/desktopLicense").LicenseResult>;
		cloudBilling: (
			input: import("../src/types/cloudBilling").CloudBillingInput,
		) => Promise<import("../src/types/cloudBilling").CloudBillingResult>;
		cloudBillingCancel: () => Promise<{ success: boolean }>;
		cloudShareUpdateToken: (input: {
			uploadId: string;
			token: string;
		}) => Promise<{ success: boolean }>;
		cloudShareCancel: (uploadId: string) => Promise<{ success: boolean }>;
		onCloudShareProgress: (
			callback: (progress: {
				uploadId: string;
				uploadedBytes: number;
				totalBytes: number;
			}) => void,
		) => () => void;
		openRecordingsFolder: () => Promise<{ success: boolean; error?: string; message?: string }>;
		getRecordingsDirectory: () => Promise<{
			success: boolean;
			path: string;
			isDefault: boolean;
			error?: string;
		}>;
		chooseRecordingsDirectory: () => Promise<{
			success: boolean;
			canceled?: boolean;
			path?: string;
			isDefault?: boolean;
			message?: string;
			error?: string;
		}>;
		getShortcuts: () => Promise<Record<string, unknown> | null>;
		saveShortcuts: (shortcuts: unknown) => Promise<{ success: boolean; error?: string }>;
		getEditorStartupView: () => "home" | "editor";
		getAppSetting: (key: string) => unknown;
		getAppSettingWithStatus: (
			key: string,
		) => { success: true; found: boolean; value: unknown } | { success: false; value: null };
		setAppSetting: (
			key: string,
			value: unknown,
			expected?: { found: boolean; value: unknown },
		) => boolean;
		setHasUnsavedChanges: (hasChanges: boolean) => void;
		notifyCliRenderProgress: () => void;
		setExportInProgress: (active: boolean) => void;
		onRequestSaveBeforeClose: (callback: () => Promise<boolean>) => () => void;
		isNativeWindowsCaptureAvailable: () => Promise<{ available: boolean }>;
		isNativeLinuxPortalCaptureAvailable: () => Promise<{ available: boolean }>;
		muxNativeWindowsRecording: (expectedDurationMs?: number) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		/** Returns the app version from package.json */
		getAppVersion: () => Promise<string>;
		appendExportDiagnostic: (entry: string) => Promise<{ success: boolean }>;
		getExportDiagnostics: () => Promise<{ success: boolean; logs: string[] }>;
		appendAppDiagnostics: (entries: string[]) => Promise<{ success: boolean }>;
		recordOperationDiagnostic: (
			event: import("../src/shared/operationDiagnostics").OperationEvent,
		) => void;
		getAppDiagnostics: () => Promise<{
			success: boolean;
			logs: string[];
			operations?: import("../src/shared/operationDiagnostics").OperationEvent[];
			nativeCaptures?: import("../src/lib/feedback/nativeCaptureDiagnostics").NativeCaptureSupportEvent[];
			appRunId?: string;
			windowId?: number;
		}>;
		getSupportDeviceInfo: () => Promise<{
			success: boolean;
			device?: import("./supportDeviceInfo").SupportDeviceInfo;
		}>;
		getExportRuntimeInfo: () => Promise<{
			success: boolean;
			runtime?: RendererExportRuntimeInfo;
		}>;
		/** Returns the configured remote announcement feed, or null when unavailable. */
		getAnnouncements: () => Promise<unknown | null>;
		/** Hide the OS cursor before browser capture starts. */
		hideOsCursor: () => Promise<{ success: boolean }>;
		/** Recording preferences (mic, system audio, webcam) */
		getRecordingPreferences: () => Promise<{
			success: boolean;
			microphoneEnabled: boolean;
			microphoneDeviceId?: string;
			microphoneDeviceLabel?: string;
			systemAudioEnabled: boolean;
			webcamEnabled: boolean;
			webcamDeviceId?: string;
			webcamDeviceLabel?: string;
			floatingWebcamPreviewVisible: boolean;
		}>;
		getRecordingAudioLabConfig: () => Promise<{
			browserMicrophoneProfile: string;
			requestedBrowserMicrophoneProfile: string | null;
		}>;
		setRecordingPreferences: (prefs: {
			microphoneEnabled?: boolean;
			microphoneDeviceId?: string;
			microphoneDeviceLabel?: string;
			systemAudioEnabled?: boolean;
			webcamEnabled?: boolean;
			webcamDeviceId?: string;
			webcamDeviceLabel?: string;
			floatingWebcamPreviewVisible?: boolean;
		}) => Promise<{ success: boolean; error?: string }>;
		/** Countdown timer before recording */
		getCountdownDelay: () => Promise<{ success: boolean; delay: number }>;
		setCountdownDelay: (delay: number) => Promise<{ success: boolean; error?: string }>;
		finishRecordingStartup: () => Promise<void>;
		startCountdown: (seconds: number) => Promise<{ success: boolean; cancelled?: boolean }>;
		cancelCountdown: () => Promise<{ success: boolean }>;
		getActiveCountdown: () => Promise<{ success: boolean; seconds: number | null }>;
		onCountdownTick: (callback: (seconds: number) => void) => () => void;
	};
}

/** A rectangle in global display points (top-left origin). */
interface CaptureArea {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A window the capture picker can highlight, framed in global display points. */
interface CapturePickerWindow extends CaptureArea {
	/** The window's source id, `window:<windowId>:0`. */
	id: string;
	appName: string;
	title: string;
	display_id?: string;
}

/**
 * What the capture picker reports when the user confirms: an area they drew, a
 * window they clicked, or a whole screen. `record` starts recording right away.
 */
type CapturePick =
	| (CaptureArea & { kind: "area"; displayId: number; record: boolean })
	| { kind: "window"; windowId: string; displayId: number; record: boolean }
	| { kind: "screen"; displayId: number; record: boolean };

interface ProcessedDesktopSource {
	id: string;
	name: string;
	display_id: string;
	thumbnail: string | null;
	appIcon: string | null;
	originalName?: string;
	sourceType?: "screen" | "window" | "area";
	appName?: string;
	windowTitle?: string;
	/** For area sources, the recorded part of the display. */
	area?: CaptureArea;
}

interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
	/** Compositor visibility transition. Missing values retain the current state. */
	cursorVisible?: boolean;
	pressure?: number;
	interactionType?:
		| "move"
		| "click"
		| "double-click"
		| "right-click"
		| "middle-click"
		| "mouseup";
	cursorType?: import("../src/shared/cursorVisualTypes").CursorVisualType;
}

interface SystemCursorAsset {
	dataUrl: string;
	hotspotX: number;
	hotspotY: number;
	width: number;
	height: number;
}

interface AutoCaptionCue {
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	words?: Array<{
		text: string;
		startMs: number;
		endMs: number;
		leadingSpace?: boolean;
	}>;
}
