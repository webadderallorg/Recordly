import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePreviewProxy } from "@/lib/preview-proxy/proxyMedia";
import { useEditorPreviewProxy } from "./useEditorPreviewProxy";

vi.mock("@/lib/preview-proxy/proxyMedia", () => ({ preparePreviewProxy: vi.fn() }));

// Keep hook state across explicit renders without mounting the editor or decoding video.
const hooks = vi.hoisted(() => {
	let slots: unknown[] = [];
	let cursor = 0;
	function useRef<T>(current: T) {
		const index = cursor++;
		slots[index] ??= { current };
		return slots[index] as { current: T };
	}
	function useMemo<T>(factory: () => T, deps: unknown[]) {
		const ref = useRef<{ deps: unknown[]; value: T } | null>(null);
		if (!ref.current || deps.some((dep, i) => dep !== ref.current?.deps[i]))
			ref.current = { deps, value: factory() };
		return ref.current.value;
	}
	return {
		reset() {
			slots = [];
		},
		render<T>(fn: () => T) {
			cursor = 0;
			return fn();
		},
		useRef,
		useMemo,
		useEffect(effect: () => () => void, deps: unknown[]) {
			const cleanup = useRef<(() => void) | undefined>(undefined);
			useMemo(() => {
				cleanup.current?.();
				cleanup.current = effect();
			}, deps);
		},
		useState<T>(initial: T | (() => T)) {
			const slot = useMemo(
				() => ({ value: typeof initial === "function" ? (initial as () => T)() : initial }),
				[],
			);
			return [
				slot.value,
				(next: T | ((old: T) => T)) => {
					slot.value =
						typeof next === "function" ? (next as (old: T) => T)(slot.value) : next;
				},
			];
		},
	};
});
vi.mock("react", () => hooks);

const prepare = vi.mocked(preparePreviewProxy);
const playback = {
	transport: { current: { isPlaying: false } },
	getScreenInfo: () => ({ width: 1920, height: 1080, duration: 123 }),
	onScreenSwitch: vi.fn(),
};

function render(screen = "screen", webcam: string | null = "webcam") {
	return hooks.render(() => useEditorPreviewProxy(screen, webcam));
}

beforeEach(() => {
	hooks.reset();
	vi.stubGlobal("window", {
		electronAPI: {
			openPreviewProxy: vi.fn(),
			writePreviewProxy: vi.fn(),
			finishPreviewProxy: vi.fn(),
		},
	});
	prepare.mockReset().mockImplementation(async ({ path, profile }) => path + "-" + profile);
	playback.onScreenSwitch.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe("preview proxy source changes", () => {
	it("retains the active screen and other profile when the webcam is hidden and shown", async () => {
		await render().prepare(playback);
		render().setProfile("540p", playback.onScreenSwitch);
		await render().prepare(playback);
		const screen = render().screen;
		playback.onScreenSwitch.mockClear();

		const hidden = render("screen", null);
		expect(hidden.screen).toBe(screen);
		expect(hidden.profile).toBe("540p");
		expect(hidden.ready).toBe(true);
		expect(hidden.webcam).toBeUndefined();
		const shown = render();
		expect(shown.screen).toBe(screen);
		expect(shown.isReady("webcam")).toBe(false);
		expect(playback.onScreenSwitch).not.toHaveBeenCalled();

		shown.setProfile("720p", playback.onScreenSwitch);
		expect(render().isReady("screen")).toBe(true);
		expect(render().isReady("webcam")).toBe(false);
	});

	it("invalidates only the changed source, including its selection and failure", async () => {
		await render().prepare(playback);
		const webcam = render().webcam;
		render().fallback("screen", "screen-720p");
		render().setSource("screen", false, playback.onScreenSwitch);
		expect(render("screen", "different").selected.screen).toBe(false);
		expect(render("screen", "different").isFailed("screen")).toBe(true);
		const changed = render("new", "different");
		expect(changed.selected.screen).toBe(true);
		expect(changed.isFailed("screen")).toBe(false);
		expect(changed.isReady("screen")).toBe(false);
		expect(changed.webcam).not.toBe(webcam);
	});

	it("keeps the active webcam when the screen changes and ignores abandoned conversions", async () => {
		await render().prepare(playback);
		const webcam = render().webcam;
		const pending = render().prepare(playback, "screen");
		const changed = render("another");
		expect(changed.webcam).toBe(webcam);
		expect(changed.screen).toBeUndefined();
		await pending;
		expect(render("another").isReady("screen")).toBe(false);
	});
});

describe("preview proxy regeneration", () => {
	it.each([
		"screen",
		"webcam",
	] as const)("repairs a %s decode failure during regeneration", async (id) => {
		await render().prepare(playback);
		const other = id === "screen" ? "webcam" : "screen";
		prepare.mockResolvedValueOnce("replacement");
		const pending = render().prepare(playback, id);
		render().fallback(id, id + "-720p");
		render().fallback(other, other + "-720p");
		expect(render().isFailed(id)).toBe(true);
		await pending;
		const repaired = render();
		expect(repaired[id]?.url).toBe("replacement");
		expect(repaired.isReady(id)).toBe(true);
		expect(repaired.isFailed(id)).toBe(false);
		expect(repaired.isFailed(other)).toBe(true);
	});

	it("a late decoder error does not mark a newer ready generation as failed", async () => {
		await render().prepare(playback);
		prepare.mockResolvedValueOnce("next");
		await render().prepare(
			{ ...playback, transport: { current: { isPlaying: true } } },
			"screen",
		);
		expect(render().screen?.url).toBe("screen-720p");
		render().fallback("screen", "screen-720p");
		expect(render().screen).toBeUndefined();
		expect(render().failed).toBe(false);
		expect(render().ready).toBe(true);
		render().toggle(playback.onScreenSwitch);
		render().toggle(playback.onScreenSwitch);
		expect(render().screen?.url).toBe("next");
	});

	it("ignores an obsolete decode callback even if the new entry has the same URL", async () => {
		await render().prepare(playback);
		const previous = render();
		await previous.prepare(playback, "screen");
		previous.fallback("screen", "screen-720p");
		expect(render().screen?.url).toBe("screen-720p");
		expect(render().failed).toBe(false);
	});

	it("keeps forcing a rebuild if a retry after a decode failure was canceled", async () => {
		await render().prepare(playback);
		render().fallback("screen", "screen-720p");
		const pending = render().prepare(playback);
		render().cancel();
		await pending;
		expect(render().failed).toBe(true);
		await render().prepare(playback);
		expect(prepare).toHaveBeenLastCalledWith(
			expect.objectContaining({ path: "screen", regenerate: true }),
		);
		expect(render().failed).toBe(false);
	});
});

describe("background proxy activation", () => {
	it("reads the live transport when preparation completes during a cut", async () => {
		const transport = { current: { isPlaying: false, video: { paused: true } } };
		const pending = render().prepare({ ...playback, transport });
		transport.current = { isPlaying: true, video: { paused: true } };
		await pending;
		expect(render().ready).toBe(true);
		expect(render().active).toBe(false);
		expect(playback.onScreenSwitch).not.toHaveBeenCalled();
	});

	it("can activate if playback was explicitly paused during preparation", async () => {
		const transport = { current: { isPlaying: true } };
		const pending = render().prepare({ ...playback, transport });
		transport.current.isPlaying = false;
		await pending;
		expect(render().active).toBe(true);
		expect(playback.onScreenSwitch).toHaveBeenCalledOnce();
	});
});
