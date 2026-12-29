import type { CursorVisualType } from "../../src/shared/cursorVisualTypes";

export type { CursorVisualType };

/** A rectangle in global display points (top-left origin). */
export type CaptureArea = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type SelectedSource = {
	id?: string;
	name: string;
	display_id?: string;
	sourceType?: "screen" | "window" | "area";
	appName?: string;
	windowTitle?: string;
	/** For area sources, the recorded part of the display. */
	area?: CaptureArea;
	[key: string]: unknown;
};

/** A window the capture picker can highlight, framed in global display points. */
export type CapturePickerWindow = CaptureArea & {
	/** The window's source id, `window:<windowId>:0`. */
	id: string;
	appName: string;
	title: string;
	display_id?: string;
};

/**
 * What the capture picker reports when the user confirms: an area they drew, a
 * window they clicked, or a whole screen. `record` starts recording right away.
 */
export type CapturePick =
	| (CaptureArea & { kind: "area"; displayId: number; record: boolean })
	| { kind: "window"; windowId: string; displayId: number; record: boolean }
	| { kind: "screen"; displayId: number; record: boolean };

export type AreaCapturePick = Extract<CapturePick, { kind: "area" }>;

export type NativeMacRecordingOptions = {
	capturesSystemAudio?: boolean;
	capturesMicrophone?: boolean;
	microphoneDeviceId?: string;
	microphoneLabel?: string;
	startLinuxCapturePaused?: boolean;
};

export type WindowBounds = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type NativeCaptureDiagnostics = {
	backend: "windows-wgc" | "mac-screencapturekit" | "linux-portal" | "browser-store" | "ffmpeg";
	phase: "availability" | "start" | "stop" | "mux";
	timestamp: string;
	sourceId?: string | null;
	sourceType?: SelectedSource["sourceType"] | "unknown";
	displayId?: number | null;
	displayBounds?: WindowBounds | null;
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
	stopStage?:
		| "request-helper-stop"
		| "wait-for-helper"
		| "move-recording"
		| "validate-recording"
		| "recover-recording"
		| "complete";
	stopElapsedMs?: number;
	helperClosed?: boolean;
	helperKillRequested?: boolean;
	helperExitCode?: number | null;
	helperSignal?: NodeJS.Signals | null;
	recovery?: "waiting-for-close" | "recovered" | "unrecoverable";
};

export type RecordingSessionData = {
	videoPath: string;
	webcamPath?: string | null;
	timeOffsetMs?: number;
	hideOverlayCursorByDefault?: boolean;
	/** Display/area captures are "screen"; editor padding defaults differ per kind. */
	captureSourceKind?: "screen" | "window";
};

export type PauseSegment = {
	startMs: number;
	endMs: number;
};

export type RecordingSessionManifest = {
	version: 1 | 2;
	videoFileName: string;
	webcamFileName?: string | null;
	timeOffsetMs?: number;
	captureSourceKind?: RecordingSessionData["captureSourceKind"];
};

export type ProjectLibraryEntry = {
	path: string;
	name: string;
	createdAt?: number;
	updatedAt: number;
	thumbnailPath: string | null;
	isCurrent: boolean;
	isInProjectsDirectory: boolean;
};

export type SystemCursorAsset = {
	dataUrl: string;
	hotspotX: number;
	hotspotY: number;
	width: number;
	height: number;
};

export type CursorInteractionType =
	| "move"
	| "click"
	| "double-click"
	| "right-click"
	| "middle-click"
	| "mouseup"
	| "manual-zoom";

export interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
	/** Compositor visibility transition. Missing values retain the current state. */
	cursorVisible?: boolean;
	interactionType?: CursorInteractionType;
	/** Button whose down/up transition this sample records. */
	mouseButton?: 1 | 2 | 3;
	cursorType?: CursorVisualType;
}

/**
 * One keystroke, recorded WITHOUT the character and WITHOUT the raw key code.
 *
 * Storing either would let the telemetry be replayed into text on a known
 * keyboard layout, so both are discarded at capture time. The coarse
 * `keyClass` plus the cursor position is the full set of signals the
 * auto-zoom-on-typing heuristic consumes.
 */
export interface TypingTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
	keyClass: TypingKeyClass;
}

export type TypingKeyClass =
	| "printable"
	| "space"
	| "enter"
	| "backspace"
	| "delete"
	| "tab"
	| "escape"
	| "arrow"
	| "navigation"
	| "shortcut"
	| "other";

export type NativeMacWindowSource = {
	id: string;
	name: string;
	display_id?: string;
	appName?: string;
	windowTitle?: string;
	bundleId?: string;
	appIcon?: string | null;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	/** Process that owns the window. */
	ownerPid?: number;
};

export type HookEventName = "mousedown" | "mouseup" | "mousemove" | "keydown" | "keyup";

export type HookMouseEvent = {
	button?: number;
	mouseButton?: number;
	x?: number;
	y?: number;
	screenX?: number;
	screenY?: number;
	data?: {
		button?: number;
		mouseButton?: number;
		x?: number;
		y?: number;
		screenX?: number;
		screenY?: number;
	};
};

export type HookEventListener = (event: HookMouseEvent) => void;

/**
 * uiohook-napi's keyboard payload is a FLAT object (not nested under `data`,
 * unlike the mouse payload we defensively unwrap). `keycode` is a raw
 * layout-dependent scan code and is consumed transiently by
 * `classifyTypingKey` — it is never persisted.
 */
export type HookKeyboardEvent = {
	type?: number;
	time?: number;
	keycode?: number;
	altKey?: boolean;
	ctrlKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
	data?: {
		keycode?: number;
		altKey?: boolean;
		ctrlKey?: boolean;
		metaKey?: boolean;
		shiftKey?: boolean;
	};
};

export type HookKeyboardEventListener = (event: HookKeyboardEvent) => void;

export type UiohookLike = {
	// The hook is a single native emitter serving both mouse and keyboard
	// events, so the listener is typed as accepting the union of both payloads.
	on: (eventName: HookEventName, listener: HookEventListener | HookKeyboardEventListener) => void;
	off?: (
		eventName: HookEventName,
		listener: HookEventListener | HookKeyboardEventListener,
	) => void;
	removeListener?: (
		eventName: HookEventName,
		listener: HookEventListener | HookKeyboardEventListener,
	) => void;
	start: () => void;
	stop?: () => void;
};

export type UiohookModuleNamespace = {
	uIOhook?: UiohookLike;
	uiohook?: UiohookLike;
	Uiohook?: UiohookLike;
	default?: UiohookLike | UiohookModuleNamespace;
};

export type AudioSyncAdjustment = {
	mode: "none" | "tempo" | "delay" | "pad";
	delayMs: number;
	tempoRatio: number;
	durationDeltaMs: number;
};

export type CompanionAudioCandidate = {
	platform: "mac" | "win";
	systemPath: string;
	micPath: string;
	usablePaths: string[];
};

export type CaptionWordPayload = {
	text: string;
	startMs: number;
	endMs: number;
	leadingSpace?: boolean;
};

export type CaptionCuePayload = {
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	words?: CaptionWordPayload[];
};

export type WhisperJsonToken = {
	text?: unknown;
	offsets?: {
		from?: unknown;
		to?: unknown;
	};
};

export type WhisperJsonSegment = {
	text?: unknown;
	offsets?: {
		from?: unknown;
		to?: unknown;
	};
	tokens?: unknown;
};
