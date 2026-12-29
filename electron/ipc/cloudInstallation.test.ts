/** @vitest-environment node */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cloudInstallationHeaders } from "./cloudInstallation";

const runtime = vi.hoisted(() => ({ directory: "", isPackaged: true }));
vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return runtime.isPackaged;
		},
		getPath: () => runtime.directory,
	},
}));
vi.mock("../desktopLicenseEnvironment", () => ({
	productionDesktopOrigin: () => "https://videos.recordly.dev",
}));

beforeEach(() => {
	runtime.directory = mkdtempSync(join(tmpdir(), "recordly-cloud-test-"));
	runtime.isPackaged = true;
});
afterEach(() => rmSync(runtime.directory, { recursive: true, force: true }));

it("keeps the same installation through independent authenticated requests", () => {
	const billing = cloudInstallationHeaders("https://videos.recordly.dev/api/billing");
	expect(billing["x-recordly-installation"]).toMatch(/^[a-f0-9]{64}$/);
	expect(cloudInstallationHeaders("https://videos.recordly.dev/api/upload")).toEqual(billing);
});

it("leaves staging and development requests without an installation identifier", () => {
	expect(cloudInstallationHeaders("https://example.test/api/billing")).toEqual({});
	runtime.isPackaged = false;
	expect(cloudInstallationHeaders("https://videos.recordly.dev/api/billing")).toEqual({});
	expect(existsSync(join(runtime.directory, "cloud-session"))).toBe(false);
});

it("allows Cloud requests when the installation file is corrupt", () => {
	const directory = join(runtime.directory, "cloud-session");
	mkdirSync(directory);
	writeFileSync(join(directory, "installation"), "corrupt");
	expect(cloudInstallationHeaders("https://videos.recordly.dev/api/billing")).toEqual({});
});
