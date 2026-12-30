import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentAudioExport } from "../hooks/agentExport";
import { runAgentAudioExport } from "./runAgentAudioExport";

const mocks = vi.hoisted(() => ({
	mix: vi.fn(),
	solo: vi.fn(),
	decode: vi.fn(),
	stream: vi.fn(),
	finalize: vi.fn(),
	discard: vi.fn(),
}));
vi.mock("@/lib/exporter/audioEncoder", () => ({
	AudioProcessor: class {
		setOnProgress() {}
		decodeAudioFromUrl = mocks.decode;
		renderToWavBlobChunked = mocks.solo;
		renderEditedAudioTrack = mocks.mix;
	},
}));
vi.mock("./exportPersistence", () => ({ streamExportBlobToTempFile: mocks.stream }));

const start: AgentAudioExport = {
	kind: "export",
	format: "wav",
	revision: crypto.randomUUID(),
	outputPath: "/Downloads/demo.wav",
};
const regions = [
	{
		id: "one",
		audioPath: "a.wav",
		volume: 0.7,
		startMs: 500,
		endMs: 900,
		sourceStartMs: 200,
		matchClipSpeed: true,
	},
	{ id: "two", audioPath: "b.wav", volume: 0.5, startMs: 1200, endMs: 1800, trackIndex: 0 },
	{ id: "three", audioPath: "c.wav", volume: 0.4, startMs: 200, endMs: 2400, trackIndex: 1 },
];
function context() {
	return {
		videoPath: "video.mp4",
		effectiveSpeedRegions: [{ speed: 2 }],
		audio: {
			sourceAudioFallbackPaths: ["mic.wav"],
			sourceAudioFallbackStartDelayMsByPath: { "mic.wav": 50 },
		},
		timeline: {
			audioRegions: regions,
			clipRegions: [{ id: "clip", startMs: 0, endMs: 3500, speed: 2 }],
			trimRegions: [],
			defaultSourceAudioTrackSettings: { mic: { volume: 0.4 } },
			sourceAudioTrackSettingsByClip: { clip: { mic: { volume: 0 } } },
		},
		session: {
			exportRunIdRef: { current: 0 },
			cancelledExportRunIdRef: { current: null },
			exporterRef: { current: null },
			setExportProgress: vi.fn(),
			setExportError: vi.fn(),
			setExportedFilePath: vi.fn(),
			setIsExporting: vi.fn(),
			markExportAsSaving: vi.fn(),
		},
	} as unknown as Parameters<typeof runAgentAudioExport>[1];
}
beforeEach(() => {
	vi.resetAllMocks();
	vi.stubGlobal("window", {
		electronAPI: { finalizeExportedVideo: mocks.finalize, discardExportedTemp: mocks.discard },
	});
	mocks.mix.mockResolvedValue(new Blob(["mix"]));
	mocks.solo.mockResolvedValue(new Blob(["solo"]));
	mocks.decode.mockResolvedValue({});
	mocks.stream.mockResolvedValue("/tmp/mix.wav");
	mocks.finalize.mockResolvedValue({ success: true, path: start.outputPath });
	mocks.discard.mockResolvedValue({ success: true });
});
afterEach(() => vi.unstubAllGlobals());
it("passes clip audio overrides and sidecar timing to the normal offline mixer", async () => {
	const input = context();
	const { timeline: t, audio: a } = input;
	expect(await runAgentAudioExport(start, input)).toBe(start.outputPath);
	expect(mocks.mix).toHaveBeenCalledWith(
		input.videoPath,
		t.trimRegions,
		input.effectiveSpeedRegions,
		regions,
		a.sourceAudioFallbackPaths,
		a.sourceAudioFallbackStartDelayMsByPath,
		t.defaultSourceAudioTrackSettings,
		t.clipRegions,
		t.sourceAudioTrackSettingsByClip,
	);
	expect(mocks.finalize).toHaveBeenCalledWith({
		tempPath: "/tmp/mix.wav",
		fileName: "Recordly.wav",
		outputPath: start.outputPath,
	});
	expect(mocks.discard).not.toHaveBeenCalled();
});
it.each([
	[{ trackId: "one" }, [regions[0]]],
	[{ trackIndex: 0 }, regions.slice(0, 2)],
] as const)("isolates selected regions without reading recording audio: %o", async (selection, selected) => {
	expect(await runAgentAudioExport({ ...start, ...selection }, context())).toBe(start.outputPath);
	expect(mocks.mix).not.toHaveBeenCalled();
	expect(mocks.decode.mock.calls).toEqual(selected.map((r) => [r.audioPath]));
	expect(mocks.solo).toHaveBeenCalledWith(
		expect.objectContaining({
			mainBufferEntry: null,
			companionEntries: [],

			outputDurationMs: 3500,
			regionEntries: selected.map((region) => ({
				region,
				buffer: {},
				segments: [
					{
						timelineStartMs: region.startMs,
						timelineEndMs: region.endMs,
						audioOffsetMs: 0,
						speed: region.id === "one" ? 2 : 1,
					},
				],
			})),
		}),
	);
});
it("never falls back to the full mix on a missing track", async () => {
	expect(await runAgentAudioExport({ ...start, trackId: "missing" }, context())).toBeUndefined();
	expect(mocks.mix).not.toHaveBeenCalled();
	expect(mocks.stream).not.toHaveBeenCalled();
});
it("discards uncommitted PCM when cancelled while streaming", async () => {
	const input = context();
	mocks.stream.mockImplementation(async () => {
		input.session.exportRunIdRef.current++;
		return "/tmp/cancel.wav";
	});
	expect(await runAgentAudioExport(start, input)).toBeUndefined();
	expect(mocks.discard).toHaveBeenCalledWith("/tmp/cancel.wav");
	expect(mocks.finalize).not.toHaveBeenCalled();
});
it("does not report a saved file for a run cancelled during finalization", async () => {
	const input = context();
	mocks.finalize.mockImplementation(async () => {
		input.session.exportRunIdRef.current++;
		return { success: true, path: start.outputPath };
	});
	expect(await runAgentAudioExport(start, input)).toBeUndefined();
	expect(input.session.setExportedFilePath).not.toHaveBeenCalledWith(start.outputPath);
	expect(mocks.discard).not.toHaveBeenCalled();
});
