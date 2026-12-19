import { join } from "node:path";
import { app } from "electron";
import { productionDesktopOrigin } from "../desktopLicenseEnvironment";
import { readInstallationId } from "../installationId";

// Independent from the one-time license and stable across app launches and sign-outs.
export function cloudInstallationHeaders(endpoint: string | URL): Record<string, string> {
	if (!app?.isPackaged || new URL(endpoint).origin !== productionDesktopOrigin()) return {};
	try {
		return {
			"x-recordly-installation": readInstallationId(
				join(app.getPath("userData"), "cloud-session"),
			),
		};
	} catch {
		// Cloud can still count this session when the installation file is unavailable.
		return {};
	}
}
