import { expect, it, vi } from "vitest";
import { useDesktopLicense as mountLicense } from "./useDesktopLicense";

const cleanup = vi.hoisted(() => [] as (() => void)[]);
vi.mock("react", () => ({
	useState: () => [undefined, vi.fn()],
	useRef: (current: unknown) => ({ current }),
	useCallback: (fn: unknown) => fn,
	useMemo: (factory: () => unknown) => factory(),
	useEffect: (effect: () => void | (() => void)) => {
		const dispose = effect();
		if (dispose) cleanup.push(dispose);
	},
}));

it.each([
	true,
	false,
])("coalesces reconnects during a sync and respects cleanup (disposed %s)", async (disposed) => {
	const pending = Promise.withResolvers<unknown>();
	const license = vi
		.fn()
		.mockResolvedValue({ state: "active" })
		.mockResolvedValueOnce({ state: "active" })
		.mockReturnValueOnce(pending.promise);
	const win = Object.assign(new EventTarget(), {
		electronAPI: { desktopLicense: license },
		setInterval: vi.fn(),
		clearInterval: vi.fn(),
	});
	vi.stubGlobal("window", win);
	try {
		mountLicense("account", "token");
		await vi.waitFor(() => expect(license).toHaveBeenCalledTimes(2));
		win.dispatchEvent(new Event("online"));
		win.dispatchEvent(new Event("focus"));
		if (disposed) cleanup.splice(0).forEach((fn) => fn());
		pending.resolve({ state: "inactive", error: "unavailable" });
		await new Promise((r) => setTimeout(r, 0));
		expect(license).toHaveBeenCalledTimes(disposed ? 2 : 3);
		expect(license).toHaveBeenLastCalledWith(expect.objectContaining({ action: "sync" }));
	} finally {
		cleanup.splice(0).forEach((fn) => fn());
		vi.unstubAllGlobals();
	}
});
