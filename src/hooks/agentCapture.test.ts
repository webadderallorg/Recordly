import { afterEach, expect, it, vi } from "vitest";
import { agentCaptureFinished, useAgentCapture } from "./agentCapture";

const mocks = vi.hoisted(() => ({
	start: vi.fn(async () => {}),
	permission: vi.fn(async () => true),
	region: vi.fn(),
	clear: vi.fn(),
}));
vi.mock("react", () => ({
	useRef: <T>(current: T) => ({ current }),
	useLayoutEffect: (fn: () => void) => fn(),
}));
vi.mock("./useRecorderStartup", () => ({
	useRecorderStartup: () => ({ startRecording: mocks.start }),
}));
vi.mock("@/lib/recordingPermissions", () => ({
	hasRequiredRecordingPermissions: mocks.permission,
}));
vi.mock("./agentRegion", () => ({
	prepareAgentRegion: mocks.region,
	clearAgentRegion: mocks.clear,
}));
afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});
function mount(recording = false) {
	let send!: (
		command: unknown,
		isActive?: () => boolean,
	) => Promise<{
		error?: string;
		recordingId?: string;
		status?: string;
		completed?: { fileName: string; recordingId: string };
	}>;
	const selected = { id: "screen:1:0", name: "Monitor" };
	const getSelectedSource = vi.fn(async () => selected);
	vi.stubGlobal("window", {
		electronAPI: {
			onAgentRequest: (cb: typeof send) => {
				send = (command, isActive = () => true) => cb(command, isActive);
			},
			getPlatform: async () => "linux",
			getSelectedSource,
		},
	});
	const recorder = {
		recording,
		recordingActive: { current: recording },
		starting: false,
		paused: false,
		startInFlight: { current: false },
		browserFinalizing: { current: false },
		stopRecording: { current: vi.fn() },
		pauseRecording: () => {
			recorder.paused = true;
		},
		resumeRecording: () => {
			recorder.paused = false;
		},
		microphoneEnabled: false,
		systemAudioEnabled: false,
		webcamEnabled: false,
	};
	useAgentCapture(recorder as unknown as Parameters<typeof useAgentCapture>[0]);
	const start = {
		kind: "capture",
		op: "start",
		selected,
		microphone: false,
		webcam: false,
		systemAudio: false,
	};
	return { send, start, recorder, getSelectedSource };
}
it("refuses missing permissions, changed sources, and unrequested inputs", async () => {
	const { send, start, getSelectedSource, recorder } = mount();
	mocks.permission.mockResolvedValueOnce(false);
	expect((await send(start)).error).toMatch(/permissions/);
	getSelectedSource.mockResolvedValueOnce({ ...start.selected, id: "screen:2:0" });
	expect((await send(start)).error).toMatch(/target changed/);
	recorder.webcamEnabled = true;
	expect((await send(start)).error).toMatch(/must match/);
	expect(mocks.start).not.toHaveBeenCalled();
});
it("does not stage a region or start after losing the client during validation", async () => {
	const { send, start, getSelectedSource } = mount();
	let connected = true;
	getSelectedSource.mockImplementationOnce(async () => {
		connected = false;
		return start.selected;
	});
	const response = await send(
		{ ...start, region: { x: 0, y: 0, width: 0.5, height: 0.5 } },
		() => connected,
	);
	expect(response.error).toMatch(/disconnect/);
	expect(mocks.region).not.toHaveBeenCalled();
	expect(mocks.start).not.toHaveBeenCalled();
	expect((await send({ kind: "capture", op: "status" })).recordingId).toBeUndefined();
});
it("prepares region before startup and clears it on failed start", async () => {
	const { send, start } = mount();
	mocks.clear.mockClear();
	const region = { x: 0, y: 0, width: 0.6, height: 0.7 };
	expect((await send({ ...start, region })).status).toBe("starting");
	expect(mocks.region).toHaveBeenCalledWith(start.selected.id, region);
	expect(mocks.start).toHaveBeenCalledOnce();
	expect(mocks.clear).toHaveBeenCalledOnce();
});
it("uses explicit stop, pause and resume with a matching manual take ID", async () => {
	const { send, recorder } = mount(true);
	const { recordingId } = await send({ kind: "capture", op: "status" });
	expect(recordingId).toBeTruthy();
	expect((await send({ kind: "capture", op: "stop", recordingId: "wrong" })).error).toMatch(
		/stale/,
	);
	expect(recorder.stopRecording.current).not.toHaveBeenCalled();
	for (const [op, status] of [
		["pause", "paused"],
		["resume", "recording"],
		["stop", "stopping"],
	])
		expect((await send({ kind: "capture", op, recordingId })).status).toBe(status);
	expect(recorder.stopRecording.current).toHaveBeenCalledOnce();
	agentCaptureFinished("/private/example.mp4");
	expect((await send({ kind: "capture", op: "status" })).completed).toEqual({
		recordingId,
		fileName: "example.mp4",
	});
});
