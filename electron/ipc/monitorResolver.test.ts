import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());
const getAllDisplaysMock = vi.hoisted(() => vi.fn());
const screenOnMock = vi.hoisted(() => vi.fn());
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

vi.mock("node:child_process", () => ({ execFile: execFileMock }));
vi.mock("electron", () => ({
	screen: { getAllDisplays: getAllDisplaysMock, on: screenOnMock },
}));

function display(id: number, x: number) {
	return { id, bounds: { x, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
}

function answerWith(stdout: string) {
	execFileMock.mockImplementation((_file, _args, _options, callback) => {
		callback(null, stdout);
	});
}

describe("getMonitorHandles", () => {
	beforeEach(() => {
		vi.resetModules();
		execFileMock.mockReset();
		getAllDisplaysMock.mockReset();
		screenOnMock.mockReset();
		getAllDisplaysMock.mockReturnValue([display(1, 0)]);
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", originalPlatform);
	});

	it("runs PowerShell once while the display layout is unchanged", async () => {
		answerWith("101|0|0|1920|1080\n");
		const { getMonitorHandles } = await import("./monitorResolver");

		const first = await getMonitorHandles();
		const second = await getMonitorHandles();

		expect(first).toEqual([{ handle: 101, x: 0, y: 0, width: 1920, height: 1080 }]);
		expect(second).toBe(first);
		expect(execFileMock).toHaveBeenCalledTimes(1);
	});

	it("shares one lookup between concurrent callers", async () => {
		answerWith("101|0|0|1920|1080\n");
		const { getMonitorHandles } = await import("./monitorResolver");

		await Promise.all([getMonitorHandles(), getMonitorHandles()]);

		expect(execFileMock).toHaveBeenCalledTimes(1);
	});

	it("looks up again after the display layout changes", async () => {
		answerWith("101|0|0|1920|1080\n");
		const { getMonitorHandles } = await import("./monitorResolver");
		await getMonitorHandles();

		getAllDisplaysMock.mockReturnValue([display(1, 0), display(2, 1920)]);
		await getMonitorHandles();

		expect(execFileMock).toHaveBeenCalledTimes(2);
	});

	it("does not cache a failed lookup", async () => {
		execFileMock.mockImplementation((_file, _args, _options, callback) => {
			callback(new Error("failed"), "");
		});
		const { getMonitorHandles } = await import("./monitorResolver");

		expect(await getMonitorHandles()).toEqual([]);
		answerWith("101|0|0|1920|1080\n");
		expect(await getMonitorHandles()).toHaveLength(1);
	});

	it("allows a fresh lookup when PowerShell throws before starting", async () => {
		execFileMock.mockImplementationOnce(() => {
			throw new Error("PowerShell failed to start");
		});
		const { getMonitorHandles } = await import("./monitorResolver");
		await expect(getMonitorHandles()).resolves.toEqual([]);

		answerWith("101|0|0|1920|1080\n");
		await expect(getMonitorHandles()).resolves.toMatchObject([{ handle: 101 }]);
	});

	it("discards a result when the layout changes during the lookup", async () => {
		let finish: (() => void) | undefined;
		execFileMock.mockImplementation((_file, _args, _options, callback) => {
			finish = () => callback(null, "101|0|0|1920|1080\n");
		});
		const { getMonitorHandles } = await import("./monitorResolver");

		const pending = getMonitorHandles();
		getAllDisplaysMock.mockReturnValue([display(1, 0), display(2, 1920)]);
		finish?.();
		await expect(pending).resolves.toEqual([]);

		answerWith("101|0|0|1920|1080\n202|1920|0|1920|1080\n");
		expect(await getMonitorHandles()).toHaveLength(2);
		expect(execFileMock).toHaveBeenCalledTimes(2);
	});

	it("discards handles if a monitor reconnects at the same bounds during lookup", async () => {
		let finish: (() => void) | undefined;
		execFileMock.mockImplementation((_file, _args, _options, callback) => {
			finish = () => callback(null, "101|0|0|1920|1080\n");
		});
		const { getMonitorHandles, getMonitorLayoutKey } = await import("./monitorResolver");
		const original = getMonitorLayoutKey();
		const pending = getMonitorHandles();

		for (const event of ["display-removed", "display-added"]) {
			const listener = screenOnMock.mock.calls.find(([name]) => name === event)?.[1];
			expect(listener).toBeTypeOf("function");
			listener();
		}
		finish?.();

		expect(getMonitorLayoutKey()).not.toBe(original);
		await expect(pending).resolves.toEqual([]);
		answerWith("202|0|0|1920|1080\n");
		await expect(getMonitorHandles()).resolves.toMatchObject([{ handle: 202 }]);
	});
});
