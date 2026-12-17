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
