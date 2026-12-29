import {
	beginDesktopRecording,
	endDesktopRecording,
	getRecordingLease,
} from "../recording/recordingLease";
import { randomUUID } from "node:crypto";
import { dialog, ipcMain, shell } from "electron";
import { isTrustedRenderer } from "../../trustedRenderer";
import {
	hyprlandWindowMatchesFrame,
	isLinuxWaylandPointerCaptureAvailable,
} from "../cursor/linuxWaylandPointer";
import { snapshotBrowserCursor } from "../cursor/telemetry";
import { discardRecordingFiles } from "../recording/discardFiles";
import { registerCursorHandlers } from "../recording/handlers/cursorHandlers";
import { registerFfmpegHandlers } from "../recording/handlers/ffmpegHandlers";
import { registerMicrophoneSidecar } from "../recording/handlers/microphoneSidecar";
import { registerNativeControls } from "../recording/handlers/nativeControls";
import { registerNativeStart } from "../recording/handlers/nativeStart";
import { registerRecordingFiles } from "../recording/handlers/recordingFiles";
import {
	applyRecordingState,
	beginWindowsRecordingCursorCapture,
} from "../recording/handlers/recordingState";
import { stopNativeCapture } from "../recording/handlers/stopNativeCapture";
import { performWindowsMux } from "../recording/handlers/windowsMux";
import { RecordingOwnerRecovery } from "../recording/ownerRecovery";
import { RecordingProcessGuard } from "../recording/processGuard";
import { RecordingFileStreams } from "../recording/recordingFileStreams";
import { RecordingSessionLock } from "../recording/sessionLock";
import { WindowsRecordingFinalizer } from "../recording/windowsFinalizer";
import {
	clearPortalPicker,
	consumePortalPicker,
	reservePortalPicker,
	setWindowsPendingVideoPath,
	windowsPendingVideoPath,
} from "../state";
import { getScreen } from "../utils";
import { findPortalDisplayForFrame } from "./sourceMapping";

export function registerRecordingHandlers(
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
) {
	const sessionLock = new RecordingSessionLock(
		() => setRecordingState(false),
		() => {
			if (getRecordingLease()) return null;
			const lease = beginDesktopRecording();
			return () => endDesktopRecording(lease);
		},
	);

	const recordingProcessGuard = new RecordingProcessGuard((args) =>
		sessionLock.acquire((args[0] as Electron.IpcMainInvokeEvent).sender.id),
	);

	ipcMain.handle("reserve-recording-session", (event) => {
		if (!isTrustedRenderer(event)) throw new Error("Untrusted recording caller");
		const token = randomUUID();
		const success = sessionLock.reserve(event.sender, token);
		if (success && process.platform === "linux") reservePortalPicker(event.sender.id);
		return {
			success,
			token,
			message: "Another recording session is already starting or active.",
		};
	});

	ipcMain.on("recording-startup-finished", (event, token: unknown) => {
		if (isTrustedRenderer(event) && typeof token === "string") {
			sessionLock.finishStartup(event.sender.id, token);
		}
	});

	const windowsFinalizer = new WindowsRecordingFinalizer(
		() => Boolean(windowsPendingVideoPath),
		performWindowsMux,
	);

	const windowsInterruptedRecovery = {
		current: null as ReturnType<WindowsRecordingFinalizer["recover"]> | null,
	};

	const ownerRecovery = new RecordingOwnerRecovery({
		stop: stopNativeCapture,
		needsFinish: () => process.platform === "win32" && windowsFinalizer.needsFinish,
		finish: async (result) =>
			process.platform === "win32" && windowsFinalizer.needsFinish
				? await windowsFinalizer.run()
				: result,
		discard: async (videoPath) => {
			setWindowsPendingVideoPath(null);
			await discardRecordingFiles(videoPath);
		},
		reset: () => setRecordingState(false),
		report: async (result) => {
			const response = await dialog.showMessageBox({
				type: result.success ? "warning" : "error",
				title: "Recording interrupted",
				message: result.success
					? "The recording controls closed unexpectedly. Your recording was saved."
					: "The recording controls closed unexpectedly and recording recovery failed.",
				detail: result.path || result.error || result.message,
				buttons: result.path ? ["OK", "Show in Folder"] : ["OK"],
			});
			if (response.response === 1 && result.path) shell.showItemInFolder(result.path);
		},
	});
	const context = {
		sessionLock,
		recordingProcessGuard,
		windowsFinalizer,
		windowsInterruptedRecovery,
		ownerRecovery,
		setRecordingState,
	};
	registerNativeStart(context);
	registerNativeControls(context);
	registerFfmpegHandlers(context);
	registerMicrophoneSidecar();
	const streams = new RecordingFileStreams();
	let activeBrowser: { seal: () => void; id: string; owner: number } | undefined;
	registerRecordingFiles(streams);
	ipcMain.handle("begin-windows-recording-cursor-capture", (event) => {
		if (!isTrustedRenderer(event) || !sessionLock.isOwnedBy(event.sender.id)) {
			throw new Error("Invalid recording cursor capture caller");
		}
		beginWindowsRecordingCursorCapture();
	});
	// Check before recorder startup as well as at activation. The renderer
	// re-reads track dimensions after this query to catch a restored window.
	ipcMain.handle("can-track-portal-frame", async (event, frame) => {
		if (
			process.platform !== "linux" ||
			!isTrustedRenderer(event) ||
			!sessionLock.isOwnedBy(event.sender.id) ||
			!isLinuxWaylandPointerCaptureAvailable() ||
			!findPortalDisplayForFrame(frame, getScreen().getAllDisplays())
		)
			return false;
		return !(await hyprlandWindowMatchesFrame(frame));
	});
	let recordingStateCalls = 0;
	ipcMain.handle(
		"set-recording-state",
		(
			event,
			recording: boolean,
			startedAtMs?: unknown,
			portalFrame?: unknown,
			screenStreamId?: unknown,
		) => {
			if (!isTrustedRenderer(event) || typeof recording !== "boolean")
				throw new Error("Invalid recording state caller");
			if (activeBrowser && (recording || activeBrowser.owner !== event.sender.id))
				throw new Error("Invalid browser recording state");
			if (!recording && screenStreamId !== undefined && activeBrowser?.id !== screenStreamId)
				return;
			if (process.platform === "linux" && sessionLock.isOwnedByAnother(event.sender.id))
				throw new Error("Invalid recording state caller");
			if (recording && screenStreamId !== undefined) {
				if (typeof screenStreamId !== "string" || !sessionLock.isOwnedBy(event.sender.id))
					throw new Error("Invalid screen recording owner");
				activeBrowser = {
					id: screenStreamId,
					owner: event.sender.id,
					seal: streams.bindCursor(
						screenStreamId,
						event.sender.id,
						snapshotBrowserCursor,
					),
				};
			}
			// Every applied state change, including owner-loss cleanup, advances this.
			const call = recordingStateCalls;
			const browser = activeBrowser;
			const apply = (display: string | null) => {
				if (process.platform === "linux" && recording)
					consumePortalPicker(event.sender.id, display);
				setRecordingState(
					recording,
					event.sender.id,
					typeof startedAtMs === "number" ? startedAtMs : undefined,
				);
			};
			const display =
				process.platform === "linux" && recording && activeBrowser
					? findPortalDisplayForFrame(portalFrame, getScreen().getAllDisplays())
					: null;
			if (!display || !isLinuxWaylandPointerCaptureAvailable()) return apply(display);
			// The frame was validated by findPortalDisplayForFrame.
			return hyprlandWindowMatchesFrame(
				portalFrame as { width: number; height: number },
			).then((windowSized) => {
				// A state change applied meanwhile, or the owner lost its session.
				if (
					call !== recordingStateCalls ||
					activeBrowser !== browser ||
					!sessionLock.isOwnedBy(event.sender.id)
				)
					return;
				apply(windowSized ? null : display);
			});
		},
	);
	registerCursorHandlers();
	function setRecordingState(recording: boolean, ownerId?: number, startedAtMs?: number) {
		recordingStateCalls += 1;
		const browser = Boolean(activeBrowser);
		if (!recording) {
			activeBrowser?.seal();
			activeBrowser = undefined;
			clearPortalPicker();
		}
		applyRecordingState(
			context,
			recording,
			ownerId,
			onRecordingStateChange,
			startedAtMs,
			browser,
		);
	}
}
