import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
	app: {
		isPackaged: true,
		once: vi.fn(),
		getPath: (name: string) => `/test/${name}`,
		setPath: vi.fn(),
	},
}));
vi.mock("./instanceSession", () => ({
	reserveInstanceSession: vi.fn(),
	hasOtherLiveInstance: vi.fn(),
}));

describe("recording storage", () => {
	const storeDescriptor = Object.getOwnPropertyDescriptor(process, "windowsStore");
	afterEach(() => {
		if (storeDescriptor) Object.defineProperty(process, "windowsStore", storeDescriptor);
		else delete process.windowsStore;
		vi.unstubAllEnvs();
	});
	for (const store of [false, true]) {
		it(`keeps ${store ? "Store media outside disposable package data" : "existing direct-install paths"}`, async () => {
			vi.resetModules();
			vi.stubEnv("VITE_DEV_SERVER_URL", "");
			Object.defineProperty(process, "windowsStore", { configurable: true, value: store });
			const { RECORDINGS_DIR, USER_DATA_PATH } = await import("./appPaths");
			expect(USER_DATA_PATH).toBe("/test/userData");
			expect(RECORDINGS_DIR).toBe(
				store
					? path.join("/test/videos", "Recordly")
					: path.join("/test/userData", "recordings"),
			);
		});
	}
});

it.skipIf(process.platform !== "darwin")(
	"defers a late Mac launch but leaves its isolated callback relay available until quit",
	async () => {
		vi.resetModules();
		vi.stubEnv("VITE_DEV_SERVER_URL", "");
		const { app } = await import("electron");
		const { reserveInstanceSession, hasOtherLiveInstance } = await import("./instanceSession");
		const release = vi.fn();
		vi.mocked(reserveInstanceSession).mockReturnValue({
			sessionPath: "/test/slot",
			release,
			beginUpdate: vi.fn(),
			cancelUpdate: vi.fn(),
		});
		vi.mocked(hasOtherLiveInstance).mockReturnValue(true);
		const { initializeInstanceSession } = await import("./appPaths");
		expect(initializeInstanceSession()).toBe(true);
		expect(release).not.toHaveBeenCalled();
		expect(app.setPath).toHaveBeenCalledWith("sessionData", "/test/slot");
		expect(app.once).toHaveBeenCalledWith("quit", expect.any(Function));
		vi.unstubAllEnvs();
	},
);

it("isolates concurrent CLI renders from each other and the desktop profile, even in dev", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "recordly-profile-test-"));
	const existing = path.join(root, "recordly-cli-render");
	fs.mkdirSync(existing);
	fs.writeFileSync(path.join(existing, "keep"), "user data");
	const callbacks: (() => void)[] = [];
	const argv = process.argv;
	vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5173");
	vi.stubEnv("RECORDLY_SMOKE_EXPORT", undefined);
	process.argv = [...argv, "--render", "project.recordly"];
	const paths = new Map<string, string>([
		["temp", root],
		["userData", existing],
		["sessionData", existing],
	]);
	vi.doMock("electron", () => ({
		app: {
			getPath: (key: string) => paths.get(key),
			setPath: (key: string, value: string) => paths.set(key, value),
			once: (event: string, cb: () => void) => {
				if (event === "quit") callbacks.push(cb);
			},
		},
	}));
	try {
		const profiles: string[] = [];
		for (let index = 0; index < 2; index++) {
			vi.resetModules();
			const { initializeInstanceSession, USER_DATA_PATH } = await import("./appPaths");
			expect(initializeInstanceSession()).toBe(false);
			expect(USER_DATA_PATH).not.toBe(existing);
			expect(path.dirname(USER_DATA_PATH)).toBe(root);
			expect(paths.get("sessionData")).toBe(path.join(USER_DATA_PATH, "session"));
			if (process.platform !== "win32")
				expect(fs.statSync(USER_DATA_PATH).mode & 0o077).toBe(0);
			profiles.push(USER_DATA_PATH);
		}
		expect(profiles[0]).not.toBe(profiles[1]);
		callbacks[0]();
		expect(fs.existsSync(profiles[0])).toBe(false);
		expect(fs.existsSync(profiles[1])).toBe(true);
		callbacks[1]();
		expect(fs.readFileSync(path.join(existing, "keep"), "utf8")).toBe("user data");
	} finally {
		process.argv = argv;
		for (const cb of callbacks) process.off("exit", cb);
		vi.unstubAllEnvs();
		vi.doUnmock("electron");
		vi.resetModules();
		fs.rmSync(root, { recursive: true, force: true });
	}
});
