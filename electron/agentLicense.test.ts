import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hasAgentAccess, licensedSettings } from "./agentLicense";

const mocks = vi.hoisted(() => ({
	app: { isPackaged: true },
	read: vi.fn(),
	desktop: vi.fn(),
	cloud: vi.fn(),
}));
vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("./authStorage", () => ({ readNativeAuthStorageValue: mocks.read }));
vi.mock("./desktopLicenseEnvironment", () => ({
	productionDesktopOrigin: () => "https://example.test",
}));
vi.mock("./ipc/register/cloudBilling", () => ({ hasCloudSubscription: mocks.cloud }));
vi.mock("./ipc/register/desktopLicense", () => ({ hasDesktopLicense: mocks.desktop }));
const session = JSON.stringify({ user: { id: "a" }, access_token: "sample" });
beforeEach(async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://example.test");
	mocks.app.isPackaged = true;
	mocks.read.mockResolvedValue(null);
	await hasAgentAccess();
	mocks.read.mockResolvedValue(session);
	mocks.desktop.mockResolvedValue(false);
	mocks.cloud.mockResolvedValue(false);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
	vi.clearAllMocks();
});
it("keeps development independent of billing", async () => {
	mocks.app.isPackaged = false;
	vi.stubEnv("VITE_DEV_SERVER_URL", "http://127.0.0.1:5173");
	expect(await hasAgentAccess()).toBe(true);
	expect(mocks.cloud).not.toHaveBeenCalled();
});
it("does not exempt unpackaged production runs or packaged apps with a dev URL", async () => {
	mocks.app.isPackaged = false;
	vi.stubEnv("VITE_DEV_SERVER_URL", undefined);
	expect(await hasAgentAccess()).toBe(false);
	mocks.app.isPackaged = true;
	vi.stubEnv("VITE_DEV_SERVER_URL", "http://127.0.0.1:5173");
	expect(await hasAgentAccess()).toBe(false);
});
it("rechecks Cloud before connecting even while an earlier check is cached", async () => {
	const settings = vi.fn(async () => ({ clients: {}, captureSupported: true }));
	const action = { op: "connect", client: "codex", scope: "read" } as const;
	mocks.cloud.mockResolvedValue(true);
	expect((await licensedSettings(settings, action)).locked).toBeUndefined();
	expect(settings).toHaveBeenLastCalledWith(action);
	mocks.cloud.mockResolvedValue(false);
	expect((await licensedSettings(settings, action)).locked).toBe(true);
	expect(settings).toHaveBeenLastCalledWith(undefined);
});
it("allows a signed desktop license offline", async () => {
	mocks.desktop.mockResolvedValue(true);
	expect(await hasAgentAccess()).toBe(true);
	expect(mocks.cloud).not.toHaveBeenCalled();
});
it("accepts verified Cloud access while a desktop sync is pending", async () => {
	vi.useFakeTimers();
	mocks.desktop.mockReturnValueOnce(new Promise(() => {}));
	mocks.cloud.mockResolvedValue(true);
	const access = hasAgentAccess();
	await vi.advanceTimersByTimeAsync(500);
	expect(await access).toBe(true);
});
it("expires Cloud access and stops granting immediately on logout", async () => {
	vi.useFakeTimers();
	mocks.cloud.mockResolvedValue(true);
	expect(await hasAgentAccess()).toBe(true);
	mocks.cloud.mockResolvedValue(false);
	vi.advanceTimersByTime(61000);
	expect(await hasAgentAccess()).toBe(false);
	mocks.cloud.mockResolvedValue(true);
	expect(await hasAgentAccess()).toBe(true);
	mocks.read.mockResolvedValue(null);
	expect(await hasAgentAccess()).toBe(false);
});
it("discards a successful check if the account changed during verification", async () => {
	mocks.read.mockResolvedValueOnce(session).mockResolvedValue(null);
	mocks.cloud.mockResolvedValue(true);
	expect(await hasAgentAccess()).toBe(false);
});
it("denies configuration and testing but allows revocation without returning private data", async () => {
	const settings = vi.fn(async () => ({
		clients: { other: "edit" as const },
		captureSupported: true,
		cliCommand: "secret",
		manual: { command: "private", env: {}, args: [] },
	}));
	for (const op of ["connect", "test", "disconnect"] as const) {
		const action = { op, client: "other", scope: "read" } as const;
		const result = await licensedSettings(settings, action);
		expect(settings).toHaveBeenLastCalledWith(op === "disconnect" ? action : undefined);
		expect(result.locked).toBe(true);
		expect(result.manual).toBeUndefined();
		expect(result.cliCommand).toBeUndefined();
	}
});
