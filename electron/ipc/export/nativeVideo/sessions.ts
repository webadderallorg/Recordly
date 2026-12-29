import { execFile } from "node:child_process";
import path from "node:path";
import { removeTemporaryExportFile } from "./stream";
import type { NativeStaticLayoutExportSession, NativeVideoExportSession } from "./types";

export const nativeVideoExportSessions = new Map<string, NativeVideoExportSession>();

export function watchExportOwner(
	owner: NonNullable<NativeVideoExportSession["sender"]>,
	session: { terminating: boolean },
	cancel: () => void,
	onCrash: () => void,
) {
	const abandon = () => {
		if (!session.terminating) cancel();
	};
	const gone = (_event: unknown, details: { reason: string }) => {
		if (session.terminating) return;
		abandon();
		if (details.reason !== "clean-exit") onCrash();
	};
	owner.once("render-process-gone", gone);
	owner.once("destroyed", abandon);
	return () => {
		owner.removeListener("render-process-gone", gone);
		owner.removeListener("destroyed", abandon);
	};
}

export function registerNativeVideoExportSession(
	sessionId: string,
	session: NativeVideoExportSession,
	onCrash: () => void,
) {
	if (!session.sender) throw new Error("Missing export owner");
	session.detachOwner = watchExportOwner(
		session.sender,
		session,
		() => {
			void cancelNativeVideoExportSession(sessionId, session).catch((error) =>
				console.error("[native-export] Failed to clean up abandoned export", error),
			);
		},
		onCrash,
	);
	nativeVideoExportSessions.set(sessionId, session);
}

export function releaseNativeVideoExportSession(sessionId: string) {
	nativeVideoExportSessions.get(sessionId)?.detachOwner?.();
	nativeVideoExportSessions.delete(sessionId);
}

export function cancelNativeVideoExportSession(
	sessionId: string,
	session: NativeVideoExportSession,
) {
	if (session.cancellation) return session.cancellation;

	session.terminating = true;
	try {
		const stdin = session.ffmpegProcess.stdin;
		if (!stdin.destroyed && !stdin.writableEnded) {
			stdin.destroy();
		}
	} catch {
		/* stream may already be closed */
	}
	session.cancellation = (async () => {
		await Promise.all([
			stopProcess(session.ffmpegProcess),
			stopProcess(session.currentProcess),
			session.completionPromise.catch(() => undefined),
		]);
		const muxed = await session.finalization?.catch(() => undefined);
		await removeTemporaryExportFile(session.outputPath, true);
		if (muxed && muxed.outputPath !== session.outputPath) {
			await removeTemporaryExportFile(muxed.outputPath, true);
		}
	})().finally(() => {
		releaseNativeVideoExportSession(sessionId);
	});
	return session.cancellation;
}

export function cancelNativeStaticLayoutSession(session: NativeStaticLayoutExportSession) {
	session.terminating = true;
	session.cancelValidation?.();
	return stopProcess(session.currentProcess);
}

export function cleanupNativeVideoExportSessions() {
	const cleanup: Promise<unknown>[] = [];
	for (const [sessionId, session] of nativeVideoExportSessions) {
		cleanup.push(cancelNativeVideoExportSession(sessionId, session));
	}

	for (const session of nativeStaticLayoutExportSessions.values()) {
		cleanup.push(
			Promise.all([cancelNativeStaticLayoutSession(session), session.cleanupComplete]),
		);
	}
	nativeStaticLayoutExportSessions.clear();

	return cleanup.length > 0 ? Promise.allSettled(cleanup) : null;
}

async function stopProcess(child: NativeStaticLayoutExportSession["currentProcess"] | undefined) {
	if (!child || typeof child.exitCode === "number" || child.signalCode) return;
	const systemRoot = process.env.SystemRoot;
	if (process.platform === "win32" && child.pid && systemRoot) {
		// Windows package-manager shims can leave the actual encoder running as a child.
		const stopped = await new Promise<boolean>((resolve) => {
			execFile(
				path.join(systemRoot, "System32", "taskkill.exe"),
				["/PID", String(child.pid), "/T", "/F"],
				{ windowsHide: true, timeout: 1500 },
				(error) => resolve(!error),
			);
		});
		if (stopped) return;
	}
	try {
		child.kill("SIGKILL");
	} catch {
		/* process may already be exited */
	}
}

export const nativeStaticLayoutExportSessions = new Map<string, NativeStaticLayoutExportSession>();
