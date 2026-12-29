import { afterEach, expect, it, vi } from "vitest";
import { useTypingTelemetry } from "./useTypingTelemetry";

const lifecycle = vi.hoisted(() => ({ cleanup: () => {} }));
vi.mock("react", () => ({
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
	return timeline;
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
	const timeline = mountTelemetry();
	await vi.advanceTimersByTimeAsync(349);
	expect(timeline.setTypingTelemetry).toHaveBeenCalledExactlyOnceWith("loading");
	await vi.advanceTimersByTimeAsync(6000);
	expect(getTypingTelemetry).toHaveBeenCalledTimes(recovers ? 2 : 13);
	expect(timeline.setTypingTelemetry).toHaveBeenLastCalledWith(
		recovers ? [] : expect.objectContaining({ status: "failed" }),
	);
	expect(vi.getTimerCount()).toBe(0);
});

it("ignores a late response after leaving the recording", async () => {
	const getTypingTelemetry = vi
		.fn()
		.mockResolvedValue({ success: true, samples: [{ timeMs: 1000, cx: 0.5, cy: 0.5 }] });
	vi.stubGlobal("window", { setTimeout, clearTimeout, electronAPI: { getTypingTelemetry } });
	const timeline = mountTelemetry();
	lifecycle.cleanup();
	await Promise.resolve();
	expect(timeline.setTypingTelemetry).toHaveBeenCalledExactlyOnceWith("loading");
});

it("retries on demand once per failure without reopening the recording", async () => {
	vi.useFakeTimers();
	const getTypingTelemetry = vi.fn().mockResolvedValue({ success: false, samples: [] });
	vi.stubGlobal("window", { setTimeout, clearTimeout, electronAPI: { getTypingTelemetry } });
	const timeline = mountTelemetry();
	const updates = vi.mocked(timeline.setTypingTelemetry);
	await vi.advanceTimersByTimeAsync(6000);
	const failed = updates.mock.calls[updates.mock.calls.length - 1][0];
	if (!failed || typeof failed !== "object" || Array.isArray(failed))
		throw new Error("Expected a retryable read failure");
	const samples = [{ timeMs: 1000, cx: 0.5, cy: 0.5 }];
	getTypingTelemetry.mockResolvedValue({ success: true, samples });
	failed.retry();
	failed.retry();
	expect(updates).toHaveBeenLastCalledWith("loading");
	expect(getTypingTelemetry).toHaveBeenCalledTimes(14);
	expect(getTypingTelemetry).toHaveBeenLastCalledWith("recording.mp4");
	await vi.advanceTimersByTimeAsync(6000);
	expect(updates).toHaveBeenLastCalledWith(samples);
	expect(vi.getTimerCount()).toBe(0);
});
