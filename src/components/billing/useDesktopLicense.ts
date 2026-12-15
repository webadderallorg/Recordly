import { useCallback, useEffect, useRef, useState } from "react";
import type { LicenseAction, LicenseResult } from "@/types/desktopLicense";

export function useDesktopLicense(account?: string, token?: string | null) {
	const [snapshot, setSnapshot] = useState<{ account: string; result: LicenseResult }>();
	const [busy, setBusy] = useState(false);
	const sequence = useRef(0);
	const run = useCallback(
		async (action: LicenseAction, transferId?: string) => {
			if (!account || !window.electronAPI?.desktopLicense) return;
			const id = ++sequence.current;
			const interactive = action !== "sync" && action !== "read";
			setBusy(interactive);
			try {
				const result = await window.electronAPI.desktopLicense({
					action,
					account,
					token: token ?? undefined,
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
				if (id === sequence.current) setBusy(false);
			}
		},
		[account, token],
	);

	useEffect(() => {
		if (!account || !window.electronAPI?.desktopLicense) {
			setSnapshot(undefined);
			setBusy(false);
			return;
		}
		let cancelled = false;
		let interval: number | undefined;
		const sync = () => {
			void run("sync");
		};
		void run("read").then((result) => {
			if (cancelled || !token || !result || result.state === "unconfigured") return;
			window.addEventListener("focus", sync);
			window.addEventListener("online", sync);
			interval = window.setInterval(sync, 15 * 60 * 1000);
			sync();
		});
		return () => {
			cancelled = true;
			window.removeEventListener("focus", sync);
			window.removeEventListener("online", sync);
			window.clearInterval(interval);
			sequence.current++;
		};
	}, [account, run, token]);

	const result = snapshot && snapshot.account === account ? snapshot.result : undefined;
	return { result, busy, run };
}
