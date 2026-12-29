import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// The signed NSIS installer advertises this protocol in its PE version resources.
const stagingProtocol = Buffer.from(
	"RecordlyStagedUpdate-3a187918d4f640939a87aa5bf14fe2da",
	"utf16le",
);

export interface PreparedWindowsUpdate {
	isReady(): boolean;
	activate(): void;
	cancel(): void;
}

export class WindowsStagingUnavailable extends Error {}

export async function supportsWindowsUpdateStaging(installerPath: string) {
	const file = await fs.promises.open(installerPath, "r");
	try {
		const header = Buffer.alloc(1024 * 1024);
		const { bytesRead } = await file.read(header, 0, header.length, 0);
		return header.subarray(0, bytesRead).includes(stagingProtocol);
	} finally {
		await file.close();
	}
}

export async function prepareWindowsUpdate(
	installerPath: string,
	installDirectory: string,
	signal: AbortSignal,
): Promise<PreparedWindowsUpdate> {
	const nonce = randomBytes(16).toString("hex");
	const signalPath = path.join(path.dirname(installerPath), "recordly-update-" + nonce);
	const readyPath = path.join(installDirectory + ".recordly-next-" + nonce, ".recordly-ready");
	const child = spawn(
		installerPath,
		[
			"/S",
			"--recordly-stage=" + nonce,
			"--recordly-parent=" + process.pid,
			"--recordly-install-dir=" + installDirectory,
		],
		{ detached: true, stdio: "ignore", windowsHide: true },
	);
	let failure: Error | undefined;
	let activated = false;
	child.once("error", (error) => {
		failure = error;
	});
	child.once("exit", (code) => {
		// With UAC, the outer installer can exit before the elevated copy signals readiness.
		if (code === 81)
			failure = new WindowsStagingUnavailable("Staging is unavailable for this installation");
		else if (code !== 0)
			failure = new Error("Windows update preparation exited with code " + code);
	});
	child.unref();

	const cancel = () => {
		if (activated || failure) return;
		try {
			fs.writeFileSync(signalPath + ".cancel", "", { flag: "wx" });
		} catch {
			// Without an activation signal the installer still leaves the app in place.
		}
	};
	try {
		const deadline = Date.now() + 15 * 60 * 1000;
		while (!fs.existsSync(readyPath)) {
			signal.throwIfAborted();
			if (failure) throw failure;
			if (Date.now() >= deadline) throw new Error("Windows update preparation timed out");
			await delay(200, undefined, { signal });
		}
		signal.throwIfAborted();
		return {
			isReady: () => !activated && !failure && fs.existsSync(readyPath),
			activate: () => {
				if (activated || failure || !fs.existsSync(readyPath)) {
					throw new Error("The prepared Windows update is no longer available");
				}
				fs.writeFileSync(signalPath + ".activate", "", { flag: "wx" });
				activated = true;
			},
			cancel,
		};
	} catch (error) {
		cancel();
		throw error;
	}
}
