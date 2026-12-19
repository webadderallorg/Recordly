import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LicenseAction, LicenseResult } from "@/types/desktopLicense";

export function useDesktopLicense(account?: string, token?: string | null) {
	const [snapshot, setSnapshot] = useState<{ account: string; result: LicenseResult }>();
	const [busy, setBusy] = useState(false);
	const access = useRef(token);
	useEffect(() => {
		access.current = token;
	}, [token]);
	const authenticated = Boolean(token);
	const initialRead = useMemo(() => ({ account, authenticated }), [account, authenticated]);
	const [completedRead, setCompletedRead] = useState<typeof initialRead>();
	const sequence = useRef(0);
	const foreground = useRef<Promise<void> | undefined>(undefined);
	const run = useCallback(
		async (action: LicenseAction, transferId?: string, interactive = true) => {
			if (foreground.current || !account || !window.electronAPI?.desktopLicense) return;
			const id = ++sequence.current;
			let finishForeground: (() => void) | undefined;
			if (interactive) {
				foreground.current = new Promise<void>((resolve) => {
					finishForeground = resolve;
				});
			}
			setBusy(interactive);
			try {
				const result = await window.electronAPI.desktopLicense({
					action,
					account,
					token: access.current ?? undefined,
					transferId,
				});
				if (id === sequence.current) setSnapshot({ account, result });
				return result;
			} catch {
				if (id === sequence.current && interactive)
					setSnapshot((old) => ({
						account,
						result: {
							...(old?.account === account
								? old.result
								: { state: "inactive" as const }),
							error: "unavailable",
						},
					}));
			} finally {
				if (id === sequence.current) {
					foreground.current = undefined;
					setBusy(false);
				}
				finishForeground?.();
			}
		},
		[account],
	);

	useEffect(() => {
		if (!account || !window.electronAPI?.desktopLicense) {
			setSnapshot(undefined);
			setBusy(false);
			return;
		}
		let cancelled = false;
		let interval: number | undefined;
		let syncing = false;
		let queued = false;
		const syncUntilSettled = async () => {
			while (!cancelled) {
				if (foreground.current) {
					await foreground.current;
					continue;
				}
				const before = sequence.current;
				await run("sync", undefined, false);
				// A foreground action superseded this result; refresh once it settles.
				if (sequence.current <= before + 1) return;
			}
		};
		const sync = () => {
			// Focus, reconnect and timer events can coincide. Keep one background
			// sync in the account queue so entitlement reads can run promptly.
			if (cancelled) return;
			if (syncing) {
				queued = true;
				return;
			}
			queued = false;
			syncing = true;
			return syncUntilSettled().finally(() => {
				syncing = false;
				if (queued) refresh();
			});
		};
		const refresh = () => {
			if (!foreground.current) void sync();
		};
		void run("read", undefined, false).then((result) => {
			if (cancelled) return;
			if (!authenticated || result?.state === "unconfigured") {
				setCompletedRead(initialRead);
				return;
			}
			window.addEventListener("focus", refresh);
			window.addEventListener("online", refresh);
			interval = window.setInterval(refresh, 15 * 60 * 1000);
			if (result?.state === "active") setCompletedRead(initialRead);
			void sync()?.finally(() => {
				if (!cancelled) setCompletedRead(initialRead);
			});
		});
		return () => {
			cancelled = true;
			queued = false;
			window.removeEventListener("focus", refresh);
			window.removeEventListener("online", refresh);
			window.clearInterval(interval);
			sequence.current++;
			foreground.current = undefined;
		};
	}, [account, run, authenticated, initialRead]);

	const result = snapshot && snapshot.account === account ? snapshot.result : undefined;
	const loading = Boolean(
		account &&
			typeof window !== "undefined" &&
			typeof window.electronAPI?.desktopLicense === "function" &&
			completedRead !== initialRead,
	);
	return { result, busy, loading: loading || busy, run };
}
