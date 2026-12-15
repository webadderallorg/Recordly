import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, ipcMain, safeStorage } from "electron";
import type { LicenseInput, LicenseResult } from "../../../src/types/desktopLicense";
import { encryptionAvailable } from "../../authStorage";
import { createLicenseClient } from "../../desktopLicense";
import { readPackagedRelease } from "../../packagedRelease";
import { isTrustedRenderer } from "../../trustedRenderer";

function configure() {
	const root = app.getPath("userData");
	if (!app.isPackaged) {
		const { port, secret, publicKey } = JSON.parse(
			readFileSync(join(homedir(), ".config", "recordly-license-dev", "client.json"), "utf8"),
		);
		if (
			!Number.isInteger(port) ||
			port < 1 ||
			port > 65535 ||
			typeof secret !== "string" ||
			!/^[a-f0-9]{64}$/.test(secret)
		)
			throw Error("Invalid development configuration");
		return createLicenseClient({
			directory: join(root, "desktop-license-dev"),
			publicKey,
			featureAt: Date.UTC(2026, 11, 12) / 1000,
			endpoint: "http://127.0.0.1:" + port + "/license",
			devSecret: secret,
		});
	}
	if (!readPackagedRelease(process.resourcesPath).official) return;
	// Only consume build metadata from the signed application. Never take keys or URLs from IPC.
	const { publicKey, featureAt, version } = JSON.parse(
		readFileSync(join(process.resourcesPath, "licenses", "desktop.json"), "utf8"),
	);
	if (version !== app.getVersion() || !encryptionAvailable()) return;
	return createLicenseClient({
		directory: join(root, "desktop-license"),
		storage: safeStorage,
		publicKey,
		featureAt,
		endpoint: "https://videos.recordly.dev/api/billing/desktop/license",
	});
}

export function registerDesktopLicenseHandlers() {
	let client: ReturnType<typeof configure>;
	ipcMain.handle(
		"desktop-license",
		async (event, input: LicenseInput): Promise<LicenseResult> => {
			if (!isTrustedRenderer(event)) return { state: "unconfigured" };
			try {
				client ??= configure();
				if (!client) return { state: "unconfigured" };
				const result = await client(input);
				if (!app.isPackaged && result.error === "unavailable") client = undefined;
				return result;
			} catch {
				return { state: "unconfigured" };
			}
		},
	);
}
