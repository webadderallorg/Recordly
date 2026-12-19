import { randomUUID } from "node:crypto";
import { dialog, ipcMain, shell } from "electron";
import { isTrustedRenderer } from "../../trustedRenderer";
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
import { RecordingSessionLock } from "../recording/sessionLock";
import { WindowsRecordingFinalizer } from "../recording/windowsFinalizer";
import {
	clearPortalPicker,
	consumePortalPicker,
	reservePortalPicker,
	setWindowsPendingVideoPath,
	windowsPendingVideoPath,
} from "../state";
import {
	hyprlandWindowMatchesFrame,
	isLinuxWaylandPointerCaptureAvailable,
} from "../cursor/linuxWaylandPointer";
import { getScreen } from "../utils";
import { findPortalDisplayForFrame } from "./sourceMapping";

export function registerRecordingHandlers(
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
) {
	const sessionLock = new RecordingSessionLock(() => setRecordingState(false));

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
	registerRecordingFiles();
	ipcMain.handle("begin-windows-recording-cursor-capture", (event) => {
		if (!isTrustedRenderer(event) || !sessionLock.isOwnedBy(event.sender.id)) {
			throw new Error("Invalid recording cursor capture caller");
		}
		beginWindowsRecordingCursorCapture();
	});
	let recordingStateCalls = 0;
	ipcMain.handle(
		"set-recording-state",
		(event, recording: boolean, startedAtMs?: unknown, portalFrame?: unknown) => {
			if (!isTrustedRenderer(event) || typeof recording !== "boolean")
				throw new Error("Invalid recording state caller");
			const call = ++recordingStateCalls;
			const apply = (display: string | null) => {
				if (process.platform === "linux") {
					if (recording) consumePortalPicker(event.sender.id, display);
					else clearPortalPicker();
				}
				setRecordingState(
					recording,
					event.sender.id,
					typeof startedAtMs === "number" ? startedAtMs : undefined,
				);
			};
			if (process.platform !== "linux") return apply(null);
			if (sessionLock.isOwnedByAnother(event.sender.id))
				throw new Error("Invalid recording state caller");
			const display =
				recording && sessionLock.isOwnedBy(event.sender.id)
					? findPortalDisplayForFrame(portalFrame, getScreen().getAllDisplays())
					: null;
			if (!display || !isLinuxWaylandPointerCaptureAvailable()) return apply(display);
			// The frame was validated by findPortalDisplayForFrame.
			return hyprlandWindowMatchesFrame(
				portalFrame as { width: number; height: number },
			).then((windowSized) => {
				// A later state change already applied; this start is stale.
				if (call !== recordingStateCalls) return;
				apply(windowSized ? null : display);
			});
		},
	);
	registerCursorHandlers();
	function setRecordingState(recording: boolean, ownerId?: number, startedAtMs?: number) {
		applyRecordingState(context, recording, ownerId, onRecordingStateChange, startedAtMs);
	}
}
