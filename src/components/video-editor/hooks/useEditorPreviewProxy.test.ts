import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePreviewProxy } from "@/lib/preview-proxy/proxyMedia";
import { useAutomaticPreviewProxy } from "./useAutomaticPreviewProxy";
import { useEditorPreviewProxy } from "./useEditorPreviewProxy";

vi.mock("@/lib/preview-proxy/proxyMedia", () => ({
	preparePreviewProxy: vi.fn(),
}));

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
		useEffectEvent(callback: () => void) {
			const latest = useRef(callback);
			latest.current = callback;
			return () => latest.current();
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
vi.mock("react", () => ({ ...hooks, useLayoutEffect: hooks.useEffect }));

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
	prepare.mockReset().mockImplementation(async ({ path, profile }) => ({
		url: path + "-" + profile,
		id: path + "-" + profile,
	}));
	playback.onScreenSwitch.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe("preview proxy source changes", () => {
	it("preserves webcam deselection across screen changes and automatic swaps", async () => {
		await render().prepare(playback);
		render().setSource("webcam", false, playback.onScreenSwitch);
		const changed = render("new");
		expect(changed.pendingSwap).toBe(false);
		render("new");
		await render("new").prepareAutomatic(playback, "screen");
		render("new").activatePrepared(playback.onScreenSwitch);
		expect(render("new").webcam).toBeUndefined();
		expect(render("new").screen).toBeDefined();
	});
	it("removes a failed webcam from its original profile after the screen drops a tier", async () => {
		await render().prepareAutomatic(playback, "webcam");
		render().activatePrepared(playback.onScreenSwitch);
		await render().prepareAutomatic(playback, "screen", "1080p");
		render().activatePrepared(playback.onScreenSwitch);
		render().fallback("webcam", "webcam-1440p");
		render().setProfile("1440p", playback.onScreenSwitch);
		expect(render().isReady("webcam")).toBe(false);
		expect(render().isFailed("webcam")).toBe(true);
	});
	it("does not activate a revoked entry from an earlier render", async () => {
		let invalidate!: (id: string) => void;
		window.electronAPI.onPreviewProxyInvalidated = (listener) => {
			invalidate = listener;
			return () => undefined;
		};
		await render().prepareAutomatic(playback, "screen");
		const ready = render();
		invalidate("screen-1440p");
		ready.activatePrepared(playback.onScreenSwitch);
		expect(playback.onScreenSwitch).not.toHaveBeenCalled();
		expect(render().screen).toBeUndefined();
	});
	it("does not adopt a lease revoked while preparation was pending", async () => {
		let invalidate!: (id: string) => void;
		window.electronAPI.onPreviewProxyInvalidated = (listener) => {
			invalidate = listener;
			return () => undefined;
		};
		const task = render("screen", null).prepare(playback);
		invalidate("screen-1440p");
		await task;
		expect(render("screen", null).screen).toBeUndefined();
	});
	it("drops a changed source even when its previous preview was fully buffered", async () => {
		let invalidate!: (id: string) => void;
		window.electronAPI.onPreviewProxyInvalidated = (listener) => {
			invalidate = listener;
			return () => undefined;
		};
		await render().prepare(playback);
		const active = render();
		invalidate(active.screen!.id);
		const next = render();
		expect(next.screen).toBeUndefined();
		expect(next.isReady("screen")).toBe(false);
		expect(next.webcam).toBe(active.webcam);
	});
	it("retains a superseded generation until playback switches and releases removed sources", async () => {
		const release = vi.fn().mockResolvedValue(undefined);
		window.electronAPI.releasePreviewProxy = release;
		await render().prepare(playback);
		prepare.mockResolvedValueOnce({ url: "new", id: "new" });
		await render().prepare(
			{ ...playback, transport: { current: { isPlaying: true } } },
			"screen",
		);
		const playing = render();
		expect(playing.screen?.url).toBe("screen-1440p");
		expect(release).not.toHaveBeenCalled();
		playing.toggle(playback.onScreenSwitch);
		render();
		expect(release).toHaveBeenCalledExactlyOnceWith("screen-1440p");
		render("other", null);
		render("other", null);
		expect(release).toHaveBeenCalledWith("new");
		expect(release).toHaveBeenCalledWith("webcam-1440p");
	});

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

		shown.setProfile("1440p", playback.onScreenSwitch);
		expect(render().isReady("screen")).toBe(true);
		expect(render().isReady("webcam")).toBe(false);
	});

	it("invalidates only the changed source, including its selection and failure", async () => {
		await render().prepare(playback);
		const webcam = render().webcam;
		render().fallback("screen", "screen-1440p");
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
		prepare.mockResolvedValueOnce({ url: "replacement", id: "replacement" });
		const pending = render().prepare(playback, id);
		render().fallback(id, id + "-1440p");
		render().fallback(other, other + "-1440p");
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
		prepare.mockResolvedValueOnce({ url: "next", id: "next" });
		await render().prepare(
			{ ...playback, transport: { current: { isPlaying: true } } },
			"screen",
		);
		expect(render().screen?.url).toBe("screen-1440p");
		render().fallback("screen", "screen-1440p");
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
		previous.fallback("screen", "screen-1440p");
		expect(render().screen?.url).toBe("screen-1440p");
		expect(render().failed).toBe(false);
	});

	it("keeps forcing a rebuild if a retry after a decode failure was canceled", async () => {
		await render().prepare(playback);
		render().fallback("screen", "screen-1440p");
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

describe("automatic preview proxies", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const large = { width: 2940, height: 1912, duration: 26 };
	function editor({
		idle = true,
		hovering = false,
		exporting = false,
		currentTime = 0,
		info = large,
		video = new EventTarget(),
		webcamPath = null as string | null,
	} = {}) {
		return hooks.render(() => {
			const proxy = useEditorPreviewProxy("screen", webcamPath);
			const transport = hooks.useRef({
				isPlaying: !idle,
				video: video as HTMLVideoElement,
				isHoverPreviewing: hovering,
				isPlayPending: false,
			});
			transport.current.isHoverPreviewing = hovering;
			transport.current.isPlaying = !idle;
			useAutomaticPreviewProxy({
				proxy,
				playback: { ...playback, transport, getScreenInfo: () => info },
				screenPath: "screen",
				webcamPath,
				idle,
				exporting,
				currentTime,
			});
			return proxy;
		});
	}

	it.each([
		{ width: 640, height: 360, duration: 2 },
		{ width: 720, height: 1280, duration: 5 },
		{ width: 1920, height: 1080, duration: 7 },
		{ width: 3840, height: 2160, duration: 1 },
	])("prepares a $width × $height source without waiting for slow seeks", async (info) => {
		editor({ info });
		await vi.advanceTimersByTimeAsync(2100);
		expect(prepare).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ path: "screen", sourceInfo: info }),
		);
	});
	it("keeps 1440p during isolated slow seeks and lowers only after sustained latency", async () => {
		const video = Object.assign(new EventTarget(), { videoWidth: 2560, videoHeight: 1440 });
		const options = { video };
		editor(options);
		await vi.advanceTimersByTimeAsync(2100);
		editor(options);
		await vi.advanceTimersByTimeAsync(500);
		expect(editor(options).screen?.url).toBe("screen-1440p");
		function seek(ms: number) {
			video.dispatchEvent(new Event("seeking"));
			vi.advanceTimersByTime(ms);
			video.dispatchEvent(new Event("seeked"));
		}
		seek(90);
		seek(20);
		seek(90);
		seek(90);
		editor(options);
		await vi.advanceTimersByTimeAsync(2200);
		expect(prepare).toHaveBeenCalledOnce();
		seek(90);
		editor(options);
		await vi.advanceTimersByTimeAsync(2200);
		expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ profile: "1080p" }));
		expect(editor(options).screen?.url).toBe("screen-1440p");
		await vi.advanceTimersByTimeAsync(500);
		expect(editor(options).screen?.url).toBe("screen-1080p");
	});
	it("waits for a settled playhead and respects switching back to originals", async () => {
		editor();
		await vi.advanceTimersByTimeAsync(1500);
		editor({ currentTime: 1 });
		await vi.advanceTimersByTimeAsync(1500);
		expect(prepare).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(600);
		expect(prepare).toHaveBeenCalledOnce();
		expect(editor({ idle: false }).active).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(playback.onScreenSwitch).not.toHaveBeenCalled();
		editor();
		await vi.advanceTimersByTimeAsync(500);
		expect(editor().active).toBe(true);
		editor().toggle(playback.onScreenSwitch);
		editor();
		await vi.advanceTimersByTimeAsync(5000);
		expect(editor().active).toBe(false);
		expect(prepare).toHaveBeenCalledOnce();
	});

	it("holds a prepared proxy until a stationary hover ends", async () => {
		editor();
		await vi.advanceTimersByTimeAsync(2100);
		editor({ hovering: true });
		await vi.advanceTimersByTimeAsync(1200);
		expect(playback.onScreenSwitch).not.toHaveBeenCalled();
		editor();
		await vi.advanceTimersByTimeAsync(500);
		expect(editor().active).toBe(true);
	});

	it("prepares short screen and webcam footage serially with no eligibility probe", async () => {
		const options = { webcamPath: "camera", info: { width: 640, height: 360, duration: 2 } };
		editor(options);
		await vi.advanceTimersByTimeAsync(2100);
		expect(prepare).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ path: "screen" }),
		);
		editor(options);
		await vi.advanceTimersByTimeAsync(500);
		expect(editor(options).screen).toBeDefined();
		await vi.advanceTimersByTimeAsync(2100);
		expect(prepare.mock.calls.map(([job]) => job.path)).toEqual(["screen", "camera"]);
		editor(options);
		await vi.advanceTimersByTimeAsync(500);
		expect(editor(options).webcam).toBeDefined();
	});
	it("never starts a conversion during export", async () => {
		editor({ webcamPath: "camera", exporting: true });
		await vi.advanceTimersByTimeAsync(5000);
		expect(prepare).not.toHaveBeenCalled();
	});

	it("yields to export and does not restart a developer-canceled job", async () => {
		prepare.mockImplementation(() => new Promise(() => {}));
		editor();
		await vi.advanceTimersByTimeAsync(2100);
		editor({ exporting: true });
		expect(prepare.mock.calls[0][0].signal.aborted).toBe(true);
		await vi.advanceTimersByTimeAsync(5000);
		expect(prepare).toHaveBeenCalledOnce();
		editor();
		await vi.advanceTimersByTimeAsync(2100);
		editor().cancel();
		editor();
		await vi.advanceTimersByTimeAsync(5000);
		expect(prepare).toHaveBeenCalledTimes(2);
		expect(prepare.mock.calls[1][0].signal.aborted).toBe(true);
	});
});
