import { afterEach, expect, it, vi } from "vitest";
import type { EditorListener } from "@/shared/editorAgent";
import { projectKey } from "./agentReview";
import { useEditorAgent } from "./useEditorAgent";

vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useMemo: (fn: () => unknown) => fn(),
	useLayoutEffect: (fn: () => unknown) => fn(),
	useRef: <T>(current: T) => ({ current }),
}));
vi.mock("@/lib/wallpapers", () => ({ BUILT_IN_WALLPAPERS: [] }));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("keeps checkpoints on the project after a retake and isolates another project at the same path", () => {
	const path = "/projects/demo.recordly";
	const snapshot = { videoPath: "a.mp4" } as Parameters<typeof projectKey>[1];
	expect(projectKey(path, snapshot)).toBe(projectKey(path, { ...snapshot, videoPath: "b.mp4" }));
	expect(projectKey(path, snapshot)).not.toBe(
		projectKey(path, { ...snapshot, projectId: "new" }),
	);
});

it("invalidates the final import guard if the agent disconnects during media preparation", async () => {
	let send!: EditorListener;
	let active = true;
	const revision = crypto.randomUUID();
	vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(revision);
	vi.stubGlobal("window", {
		electronAPI: {
			onAgentRequest: (callback: EditorListener) => {
				send = callback;
			},
		},
	});
	const addVideo = vi.fn(async (_path: string, _index: unknown, stillCurrent: () => boolean) => {
		expect(stillCurrent()).toBe(true);
		active = false;
		return stillCurrent() ? "clip-2" : undefined;
	});
	useEditorAgent({
		path: "/projects/demo.recordly",
		ready: true,
		timeline: { clipRegions: [{ id: "clip-1", startMs: 0, endMs: 1000 }] },
		addVideo,
	} as unknown as Parameters<typeof useEditorAgent>[0]);
	const result = await send(
		{
			kind: "edit",
			root: "/projects",
			revision,
			edit: { action: "timeline", op: "insert_video", mediaPath: "/media/b.mp4" },
		},
		() => active,
	);
	expect(addVideo).toHaveBeenCalledOnce();
	expect(result).toMatchObject({ error: expect.stringMatching(/cancelled/) });
});

function mountEditor(projectId?: string, autoCaption = {}) {
	let send!: EditorListener;
	const revision = crypto.randomUUID();
	vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(revision);
	const agentCheckpoint = vi.fn(async () => ({}));
	vi.stubGlobal("window", {
		electronAPI: {
			onAgentRequest: (callback: EditorListener) => {
				send = callback;
			},
			agentCheckpoint,
		},
	});
	const open = vi.fn(async () => true);
	const setBorderRadius = vi.fn();
	const autosaveBarriers = { current: new Map() };
	useEditorAgent({
		path: "/projects/demo.recordly",
		ready: true,
		open,
		controller: {
			saveActions: { autosaveBarriers },
			autoCaption,
			lifecycle: { currentProjectSnapshot: { projectId } },
		},
		timeline: { autoCaptions: [], clipRegions: [{ id: "clip-1", startMs: 0, endMs: 1000 }] },
		editing: { clipCommands: {} },
		motion: { setBorderRadius, borderRadius: 2 },
	} as unknown as Parameters<typeof useEditorAgent>[0]);
	const request = {
		kind: "edit" as const,
		root: "/projects",
		revision,
		conversationId: crypto.randomUUID(),
	};
	return { send, request, agentCheckpoint, open, setBorderRadius, autosaveBarriers };
}

it("discards a rejected first trim and accepts a new baseline on the next edit", async () => {
	const { send, request, agentCheckpoint } = mountEditor("saved");
	const result = await send(
		{ ...request, edit: { action: "trim", id: "clip-1", startMs: 0, endMs: 1200 } },
		() => true,
	);
	expect(result).toMatchObject({ error: expect.stringMatching(/Trim/) });
	await send({ ...request, edit: { action: "radius", percent: 5 } }, () => true);
	expect(agentCheckpoint.mock.calls.map(([call]) => call.op)).toEqual([
		"save",
		"discard_attempt",
		"save",
		"accept_attempt",
	]);
});

it("requires the first save for a legacy project without persisting user edits", async () => {
	const { send, request, agentCheckpoint, setBorderRadius } = mountEditor();
	expect(
		await send({ ...request, edit: { action: "radius", percent: 5 } }, () => true),
	).toMatchObject({ error: expect.stringMatching(/Save/) });
	expect(agentCheckpoint).not.toHaveBeenCalled();
	expect(setBorderRadius).not.toHaveBeenCalled();
});
it("allows mixed-case extensions and rejects hidden or nested names", async () => {
	const { send, request, open } = mountEditor();
	for (const name of ["Demo.RECORDLY", ".Demo.RECORDLY", "../test.RECORDLY"])
		await send({ ...request, edit: { action: "open", name } }, () => true);
	expect(open).toHaveBeenCalledExactlyOnceWith("/projects/Demo.RECORDLY");
});
it("stops a drag when the client disconnects", async () => {
	const { send, request, setBorderRadius } = mountEditor("saved");
	const result = await send(
		{
			...request,
			edit: { action: "drag", durationMs: 150, target: { kind: "radius", percent: 8 } },
		},
		() => setBorderRadius.mock.calls.length === 0,
	);
	expect(result).toMatchObject({ error: expect.stringMatching(/interrupted/) });
	expect(setBorderRadius).toHaveBeenCalledOnce();
});

it.each([
	1, 2,
])("keeps transcription applied after %i checkpoint acceptance failures", async (failures) => {
	const apply = vi.fn(() => true);
	const { send, request, agentCheckpoint } = mountEditor("saved", {
		startAgentTranscription: async (
			_current: unknown,
			commit: (apply: () => boolean) => Promise<boolean>,
		) => ({ applied: await commit(apply) }),
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	agentCheckpoint.mockResolvedValueOnce({});
	for (let i = 0; i < failures; i++)
		agentCheckpoint.mockRejectedValueOnce(new Error("IPC interrupted"));
	const result = await send(
		{ ...request, edit: { action: "captions", op: "transcribe", replaceExisting: false } },
		() => true,
	);
	expect(result).toEqual({ applied: true });
	expect(apply).toHaveBeenCalledOnce();
	expect(agentCheckpoint).toHaveBeenCalledTimes(3);
	expect(agentCheckpoint.mock.calls[1]).toEqual(agentCheckpoint.mock.calls[2]);
	expect(warn).toHaveBeenCalledTimes(failures === 2 ? 1 : 0);
});

it("retries an abandoned discard before saving the next edit's baseline", async () => {
	const { send, request, agentCheckpoint } = mountEditor("saved");
	vi.spyOn(console, "warn").mockImplementation(() => {});
	agentCheckpoint
		.mockResolvedValueOnce({})
		.mockRejectedValueOnce(new Error("busy"))
		.mockRejectedValueOnce(new Error("busy"));
	await send(
		{ ...request, edit: { action: "trim", id: "clip-1", startMs: 0, endMs: 1200 } },
		() => true,
	);
	await send({ ...request, edit: { action: "radius", percent: 5 } }, () => true);
	expect(agentCheckpoint.mock.calls.map(([call]) => call.op)).toEqual([
		"save",
		"discard_attempt",
		"discard_attempt",
		"discard_attempt",
		"save",
		"accept_attempt",
	]);
	expect(agentCheckpoint.mock.calls[1]).toEqual(agentCheckpoint.mock.calls[3]);
});

it("orders a disconnected edit, its checkpoint, and a late transcription before the next edit", async () => {
	let commit!: (apply: () => boolean) => Promise<boolean>;
	const { send, request, agentCheckpoint, setBorderRadius } = mountEditor("saved", {
		startAgentTranscription: (_current: unknown, callback: typeof commit) => {
			commit = callback;
			return { status: "running" };
		},
	});
	await send(
		{ ...request, edit: { action: "captions", op: "transcribe", replaceExisting: false } },
		() => true,
	);
	let release!: () => void;
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started!: () => void;
	const publishing = new Promise<void>((resolve) => {
		started = resolve;
	});
	agentCheckpoint.mockResolvedValueOnce({}).mockImplementationOnce(async () => {
		started();
		await blocked;
		return {};
	});
	let active = true;
	const first = send({ ...request, edit: { action: "radius", percent: 8 } }, () => active);
	await publishing;
	active = false;
	const apply = vi.fn(() => true);
	const speech = commit(apply);
	const next = send({ ...request, edit: { action: "radius", percent: 12 } }, () => true);
	await Promise.resolve();
	expect(setBorderRadius).toHaveBeenCalledOnce();
	expect(apply).not.toHaveBeenCalled();
	expect(agentCheckpoint).toHaveBeenCalledTimes(2);
	release();
	await first;
	expect(await speech).toBe(true);
	expect(await next).toMatchObject({ applied: "radius" });
	expect(apply.mock.invocationCallOrder[0]).toBeLessThan(
		setBorderRadius.mock.invocationCallOrder[1],
	);
	expect(agentCheckpoint.mock.calls.map(([call]) => call.op)).toEqual(["save", "accept_attempt"]);
});

it("holds autosave through acceptance and retries publication without repeating the edit", async () => {
	const { send, request, agentCheckpoint, setBorderRadius, autosaveBarriers } =
		mountEditor("saved");
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const blocked = Promise.withResolvers<object>();
	agentCheckpoint
		.mockResolvedValueOnce({})
		.mockImplementationOnce(() => blocked.promise)
		.mockRejectedValueOnce(Error("offline"));
	const edit = send({ ...request, edit: { action: "radius", percent: 8 } }, () => true);
	await vi.waitFor(() => expect(agentCheckpoint).toHaveBeenCalledTimes(2));
	expect(autosaveBarriers.current.size).toBe(1);
	blocked.reject(Error("offline"));
	await edit;
	const [barrier] = autosaveBarriers.current.values();
	expect(barrier.projectId).toBe("saved");
	await barrier.retry();
	expect(autosaveBarriers.current.size).toBe(0);
	expect(setBorderRadius).toHaveBeenCalledOnce();
	expect(agentCheckpoint.mock.calls[3]).toEqual(agentCheckpoint.mock.calls[1]);
});

it("keeps recovery points through library renames without sharing them across libraries", () => {
	const snapshot = { projectId: "saved" } as Parameters<typeof projectKey>[1];
	const key = projectKey("/projects/a.recordly", snapshot);
	expect(projectKey("/projects/b.recordly", snapshot)).toBe(key);
	expect(projectKey("/other/a.recordly", snapshot)).not.toBe(key);
	expect(projectKey("/projects/a.recordly", { ...snapshot, projectId: "copy" })).not.toBe(key);
});
