import { useLayoutEffect, useRef } from "react";
import { hasRequiredRecordingPermissions } from "@/lib/recordingPermissions";
import { clearAgentRegion, prepareAgentRegion } from "./agentRegion";
import type { RecorderControlContext } from "./recorderContext";
import type { useRecorderControls } from "./useRecorderControls";
import { useRecorderStartup } from "./useRecorderStartup";

type Recorder = RecorderControlContext & ReturnType<typeof useRecorderControls>;
type Command = {
	kind: "capture";
	op: "list" | "start" | "status" | "pause" | "resume" | "stop";
	selected?: ProcessedDesktopSource;
	sources?: unknown;
	lastReceipt?: typeof completed;
	region?: { x: number; y: number; width: number; height: number };
	recordingId?: string;
	microphone?: boolean;
	webcam?: boolean;
	systemAudio?: boolean;
};

// The HUD owns one recorder. Keep completion separate from selection or editor
// opens, so waiting for a manual take cannot return a previously opened project.
let activeId: string | undefined;
let completed: { recordingId: string; fileName: string } | undefined;

export function agentCaptureFinished(path: string) {
	completed = {
		recordingId: activeId ?? crypto.randomUUID(),
		fileName: path.split(/[\\/]/).pop() ?? "",
	};
	activeId = undefined;
	clearAgentRegion();
	window.electronAPI.agentCaptureReceipt?.(completed);
}

function inputSettings(context: Recorder) {
	return {
		microphone: context.microphoneEnabled,
		webcam: context.webcamEnabled,
		systemAudio: context.systemAudioEnabled,
	};
}

function isBusy(context: Recorder) {
	return (
		context.recordingActive.current ||
		context.finalizing ||
		context.restarting ||
		context.countdownActive ||
		context.startInFlight.current ||
		context.browserFinalizing.current ||
		context.starting ||
		context.recording
	);
}

export function matchesAgentSource(
	actual: ProcessedDesktopSource | null,
	expected: ProcessedDesktopSource,
) {
	return (
		actual?.id === expected.id &&
		actual.display_id === expected.display_id &&
		actual.name === expected.name &&
		actual.appName === expected.appName &&
		JSON.stringify(actual.area) === JSON.stringify(expected.area)
	);
}

async function checkStart(request: Command, recorder: () => Recorder) {
	const source = request.selected;
	if (!source?.id || isBusy(recorder())) throw Error("Recorder busy or no source selected.");
	if (!(await hasRequiredRecordingPermissions()))
		throw Error("Enable Recordly recording permissions first.");
	const platform = await window.electronAPI.getPlatform();
	if ((request.microphone || request.webcam) && (platform === "darwin" || platform === "win32")) {
		const permission = await window.electronAPI.getMediaPermissionStatus(request.webcam);
		if (
			!permission.success ||
			(platform === "darwin" && request.microphone && permission.microphone !== "granted") ||
			(request.webcam && permission.camera !== "granted")
		)
			throw Error("Enable requested input permissions in Recordly first.");
	}
	if (!matchesAgentSource(await window.electronAPI.getSelectedSource(), source))
		throw Error("Selected target changed. List sources again.");
	const c = recorder();
	if (isBusy(c)) throw Error("Recorder busy.");
	const inputs = inputSettings(c);
	if (
		inputs.microphone !== request.microphone ||
		inputs.systemAudio !== request.systemAudio ||
		inputs.webcam !== request.webcam
	)
		throw Error(
			"Requested microphone, system audio and webcam must match the recorder controls. Check native_recording_status.",
		);
	if (request.region !== undefined) {
		if (!["win32", "linux"].includes(platform) || !source.id.startsWith("screen:"))
			throw Error("Region requires a Windows or Linux desktop display.");
	}
	return source;
}

export function useAgentCapture(context: Recorder) {
	const current = useRef(context);
	const expected = useRef<ProcessedDesktopSource | null>(null);
	// Recheck the exact source after reservation and before starting any recorder.
	const { startRecording } = useRecorderStartup({
		...context,
		prepareRecordingStart: async () => {
			const prepared = await context.prepareRecordingStart();
			return expected.current &&
				prepared &&
				matchesAgentSource(prepared.selectedSource, expected.current)
				? prepared
				: null;
		},
	});
	const start = useRef(startRecording);
	useLayoutEffect(() => {
		current.current = context;
		start.current = startRecording;
		if (!isBusy(context)) {
			activeId = undefined;
			clearAgentRegion();
		} else if (!context.finalizing) {
			activeId ??= crypto.randomUUID();
		}
	});
	useLayoutEffect(() => {
		if (typeof window === "undefined" || !window.electronAPI?.onAgentRequest) return;
		const handle = async (request: Command, isActive: () => boolean) => {
			const c = current.current;
			if (request.kind !== "capture") throw Error("Unsupported recorder operation.");
			const inputs = inputSettings(c);
			if (request.op === "list") return { sources: request.sources, inputs };
			if (request.op === "status") {
				const status = c.finalizing
					? "finalizing"
					: c.starting || c.countdownActive
						? "starting"
						: c.recording
							? c.paused
								? "paused"
								: "recording"
							: "idle";
				return {
					status,
					inputs,
					recordingId: activeId,
					completed:
						request.recordingId && request.recordingId !== completed?.recordingId
							? request.lastReceipt
							: (completed ?? request.lastReceipt),
				};
			}
			if (request.op === "start") {
				const source = await checkStart(request, () => current.current);
				if (!isActive()) throw Error("Capture request disconnected.");
				if (request.region !== undefined) prepareAgentRegion(source.id, request.region);
				expected.current = source;
				const recordingId = crypto.randomUUID();
				activeId = recordingId;
				void start.current().finally(() => {
					expected.current = null;
					if (!current.current.recordingActive.current) {
						clearAgentRegion();
						if (activeId === recordingId) activeId = undefined;
					}
				});
				return { status: "starting", recordingId };
			}
			if (
				!activeId ||
				activeId !== request.recordingId ||
				!c.recordingActive.current ||
				c.starting ||
				c.finalizing ||
				c.restarting
			)
				throw Error("Recording ID is stale or recorder is not ready.");
			if (request.op === "stop") {
				c.stopRecording.current();
				return { status: "stopping", recordingId: request.recordingId };
			}
			const pause = request.op === "pause";
			if (!pause && request.op !== "resume") throw Error("Unsupported recorder operation.");
			if (pause !== c.paused) {
				if (pause) c.pauseRecording();
				else c.resumeRecording();
				const deadline = Date.now() + 5000;
				while (
					Date.now() < deadline &&
					current.current.paused !== pause &&
					activeId === request.recordingId
				)
					await new Promise((resolve) => setTimeout(resolve, 50));
				if (current.current.paused !== pause || activeId !== request.recordingId)
					throw Error(
						"Recorder did not confirm the change. Check native_recording_status.",
					);
			}
			return { status: pause ? "paused" : "recording", recordingId: activeId };
		};
		return window.electronAPI.onAgentRequest(async (command, isActive) => {
			try {
				return await handle(command as unknown as Command, isActive);
			} catch (error) {
				return {
					error: error instanceof Error ? error.message : "Recorder operation failed.",
				};
			}
		});
	}, []);
}
