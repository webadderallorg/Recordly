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

function mountEditor(projectId?: string) {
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
	useEditorAgent({
		path: "/projects/demo.recordly",
		ready: true,
		open,
		controller: { lifecycle: { currentProjectSnapshot: { projectId } } },
		timeline: { clipRegions: [{ id: "clip-1", startMs: 0, endMs: 1000 }] },
		editing: { clipCommands: {} },
		motion: { setBorderRadius, borderRadius: 2 },
	} as unknown as Parameters<typeof useEditorAgent>[0]);
	const request = {
		kind: "edit" as const,
		root: "/projects",
		revision,
		conversationId: crypto.randomUUID(),
	};
	return { send, request, agentCheckpoint, open, setBorderRadius };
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
