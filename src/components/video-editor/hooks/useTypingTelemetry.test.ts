import { afterEach, expect, it, vi } from "vitest";
import { useTypingTelemetry } from "./useTypingTelemetry";

const lifecycle = vi.hoisted(() => ({ cleanup: () => {} }));
vi.mock("react", () => ({
	useRef: (current: unknown) => ({ current }),
	useMemo: (compute: () => unknown) => compute(),
	useEffect: (mount: () => () => void) => {
		lifecycle.cleanup = mount();
	},
}));
function mountTelemetry() {
	const timeline = {
		setTypingTelemetry: vi.fn(),
		setTypingTelemetrySourcePath: vi.fn(),
	} as unknown as Parameters<typeof useTypingTelemetry>[0]["timeline"];
	useTypingTelemetry({
		videoPath: "recording.mp4",
		videoSourcePath: "recording.mp4",
		timeline,
	});
}

afterEach(() => {
	lifecycle.cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([
	true,
	false,
])("bounds failed reads and stops on an empty success (recovers %s)", async (recovers) => {
	vi.useFakeTimers();
	const getTypingTelemetry = vi
		.fn()
		.mockResolvedValue({ success: recovers, samples: [] })
		.mockResolvedValueOnce({ success: false, samples: [] });
	vi.stubGlobal("window", { setTimeout, clearTimeout, electronAPI: { getTypingTelemetry } });
	mountTelemetry();
	await vi.advanceTimersByTimeAsync(6000);
	expect(getTypingTelemetry).toHaveBeenCalledTimes(recovers ? 2 : 13);
	expect(vi.getTimerCount()).toBe(0);
});
