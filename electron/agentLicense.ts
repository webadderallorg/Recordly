import { app } from "electron";
import type { AgentAction, AgentStatus } from "../src/shared/editorAgent";
import { readNativeAuthStorageValue } from "./authStorage";
import { productionDesktopOrigin } from "./desktopLicenseEnvironment";
import { hasCloudSubscription } from "./ipc/register/cloudBilling";
import { hasDesktopLicense } from "./ipc/register/desktopLicense";

// Read the current native session even on cache hits. A sign-out or account
// switch must invalidate access for already-running stdio clients.
async function currentSession() {
	const project = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split(".")[0];
	const raw = await readNativeAuthStorageValue(`sb-${project}-auth-token`);
	if (!raw) return;
	const session = JSON.parse(raw);
	const account = session?.user?.id;
	const token = session?.access_token;
	if (
		typeof account !== "string" ||
		!/^[\w-]{1,128}$/.test(account) ||
		typeof token !== "string" ||
		!token ||
		token.length > 8192
	)
		return;
	return { account, token };
}

let cloud: { token: string; until: number; allowed: Promise<boolean> } | undefined;

export async function hasAgentAccess({ connecting = false } = {}) {
	if (!app.isPackaged) return Boolean(process.env.VITE_DEV_SERVER_URL);
	try {
		if (!productionDesktopOrigin()) return false;
		const session = await currentSession();
		if (!session) {
			cloud = undefined;
			return false;
		}
		const { account, token } = session;
		// Prefer offline verification, but leave room for the 6s Cloud request
		// inside the 9s socket deadline when a sync blocks the desktop queue.
		const desktop = hasDesktopLicense(account).catch(() => false);
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const grace = new Promise<boolean>((resolve) => {
			timeout = setTimeout(() => resolve(false), 250);
		});
		let allowed = await Promise.race([desktop, grace]);
		clearTimeout(timeout);
		if (!allowed) {
			// Recheck new grants and stdio sessions even when an existing client
			// has recently used the same account.
			if (connecting || !cloud || cloud.token !== token || Date.now() >= cloud.until) {
				cloud = {
					token,
					until: Date.now() + 60000,
					allowed: hasCloudSubscription(token).catch(() => false),
				};
			}
			const check = cloud;
			const subscription = check.allowed.then((active) => {
				if (!active && cloud === check) cloud = undefined;
				return active;
			});
			// Either verified entitlement is enough, even if the other is still pending.
			allowed =
				(await Promise.race([desktop, subscription])) ||
				(await desktop) ||
				(await subscription);
		}
		if (!allowed) return false;
		const current = await currentSession();
		return current?.account === account && current.token === token;
	} catch {
		return false;
	}
}

export async function licensedSettings(
	settings: (action?: AgentAction) => Promise<AgentStatus>,
	action?: AgentAction,
): Promise<AgentStatus> {
	if (await hasAgentAccess({ connecting: action?.op === "connect" })) return settings(action);
	// Always allow revocation. Never expose a stored launch token while locked.
	const status = await settings(action?.op === "disconnect" ? action : undefined);
	return {
		locked: true,
		clients: status.clients,
		captureSupported: status.captureSupported,
		error: status.error,
	};
}
