import { spawn } from "node:child_process";
import { systemPreferences } from "electron";
import { ensureAutoVideoInputDriverBinary } from "../ipc/paths/binaries";
import { AutoVideoInputDriverClient, InputDriverError } from "./inputDriverClient";

export class AutoVideoPermissionError extends InputDriverError {
	constructor() {
		super(
			"Recordly needs the Accessibility permission to control the mouse and keyboard. " +
				"Turn on Recordly in System Settings → Privacy & Security → Accessibility, then try again.",
		);
		this.name = "AutoVideoPermissionError";
	}
}

/**
 * Starts the macOS input driver used by auto-video scripts. Throws
 * AutoVideoPermissionError when Recordly is not trusted for Accessibility;
 * pass `promptForPermission` to show macOS's permission prompt in that case.
 */
export async function startAutoVideoInputDriver(
	options: { promptForPermission?: boolean } = {},
): Promise<AutoVideoInputDriverClient> {
	if (process.platform !== "darwin") {
		throw new InputDriverError("Automatic video generation is only available on macOS");
	}

	if (!systemPreferences.isTrustedAccessibilityClient(options.promptForPermission === true)) {
		throw new AutoVideoPermissionError();
	}

	const binaryPath = await ensureAutoVideoInputDriverBinary();
	const child = spawn(binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
	child.stderr.on("data", (data: Buffer) => {
		console.warn("[auto-video] input driver:", data.toString().trim());
	});

	const client = new AutoVideoInputDriverClient(child);
	try {
		const { trusted } = await client.ready();
		if (!trusted) {
			throw new AutoVideoPermissionError();
		}
	} catch (error) {
		client.stop();
		throw error;
	}
	return client;
}
