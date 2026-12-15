import { Button } from "@heroui/react";
import type { Session } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import recordlyFade from "../../../../../../docs/media/recordly-app-fade.png?url";
import { CenteredCard } from "./ShareUI";

const storageKey = "recordly.pendingDesktopGift";
const valid = /^[a-f0-9]{64}$/;

// Keep the link out of request URLs and preserve it through this tab's OAuth round trip.
export function pendingGift() {
	const incoming = new URLSearchParams(location.hash.slice(1)).get("gift");
	if (incoming !== null) history.replaceState(null, "", location.pathname + location.search);
	try {
		if (incoming !== null) {
			if (valid.test(incoming)) sessionStorage.setItem(storageKey, incoming);
			else sessionStorage.removeItem(storageKey);
		}
		const token = sessionStorage.getItem(storageKey);
		return token && valid.test(token) ? token : null;
	} catch {
		// A same-page claim still works when the browser blocks storage.
		return incoming && valid.test(incoming) ? incoming : null;
	}
}

function forgetGift(token: string) {
	try {
		if (sessionStorage.getItem(storageKey) === token) sessionStorage.removeItem(storageKey);
	} catch {
		// Storage availability must not change the outcome of a successful redemption.
	}
}

export function DesktopGift({
	session,
	token,
	onClose,
	onSignOut,
}: {
	session: Session;
	token: string;
	onClose: () => void;
	onSignOut: () => void;
}) {
	const [state, setState] = useState<
		"loading" | "available" | "pending" | "unavailable" | "redeemed" | "error"
	>("loading");
	const [date, setDate] = useState("");

	// CloudLibrary remounts this view for a different account or gift.
	const access = useRef(session.access_token);
	useEffect(() => {
		access.current = session.access_token;
	}, [session.access_token]);
	const sequence = useRef(0);
	const request = useCallback(
		async (action: "preview" | "redeem", signal?: AbortSignal) => {
			const id = ++sequence.current;
			try {
				const response = await fetch("/api/billing/desktop/gift", {
					method: "POST",
					redirect: "error",
					cache: "no-store",
					headers: {
						"Content-Type": "application/json",
						Authorization: "Bearer " + access.current,
					},
					body: JSON.stringify({ token, action }),
					signal: signal
						? AbortSignal.any([signal, AbortSignal.timeout(15000)])
						: AbortSignal.timeout(15000),
				});
				if (!response.ok) throw Error();
				const data = await response.json();
				if (id !== sequence.current || signal?.aborted) return;
				if (data.state === "unavailable" || data.state === "invalid") {
					setState("unavailable");
					return;
				}
				if (
					!["available", "redeemed"].includes(data.state) ||
					!Number.isSafeInteger(data.updatesBefore)
				)
					throw Error();
				setDate(
					new Date(data.updatesBefore * 1000).toLocaleString("en-US", {
						dateStyle: "long",
						timeStyle: "long",
						timeZone: "UTC",
					}),
				);
				setState(data.state);
				if (data.state === "redeemed") forgetGift(token);
			} catch {
				if (id === sequence.current && !signal?.aborted) setState("error");
			}
		},
		[token],
	);
	useEffect(() => {
		const controller = new AbortController();
		void request("preview", controller.signal);
		return () => {
			sequence.current++;
			controller.abort();
		};
	}, [request]);
	function close() {
		forgetGift(token);
		onClose();
	}
	return (
		<CenteredCard showBrand={false}>
			<div className="flex flex-col items-center gap-2 text-center">
				<img src={recordlyFade} width={120} height={99} alt="" />
				<div>
					<h1>
						{state === "redeemed" ? "Your license is ready" : "You’ve got Recordly"}
					</h1>
					<p>Desktop license · 1 device</p>
				</div>
			</div>
			{state === "loading" && <p role="status">Checking your gift…</p>}
			{(state === "available" || state === "pending") && (
				<>
					<div>
						<p>Redeem permanently for</p>
						<strong className="break-all">{session.user.email}</strong>
					</div>
					<p>
						Keep every version released before {date}. Once claimed, this gift can’t be
						reassigned.
					</p>
					<Button
						className="w-full"
						isPending={state === "pending"}
						onPress={() => {
							setState("pending");
							void request("redeem");
						}}
					>
						Redeem license
					</Button>
					<div className="flex w-full flex-wrap justify-between">
						<Button
							size="sm"
							variant="ghost"
							isDisabled={state === "pending"}
							onPress={onSignOut}
						>
							Use another account
						</Button>
						<Button
							size="sm"
							variant="ghost"
							isDisabled={state === "pending"}
							onPress={close}
						>
							Decide later
						</Button>
					</div>
				</>
			)}
			{state === "redeemed" && (
				<>
					<p role="status">
						Open Recordly and sign in as <strong>{session.user.email}</strong> on the
						computer you want to activate.
					</p>
					<Button
						className="w-full"
						onPress={() => location.assign("recordly://app/open")}
					>
						Open Recordly
					</Button>
				</>
			)}
			{state === "unavailable" && (
				<p role="alert">This gift has already been claimed or is no longer available.</p>
			)}
			{state === "error" && (
				<>
					<p role="alert">We couldn’t verify this gift.</p>
					<Button
						onPress={() => {
							setState("loading");
							void request("preview");
						}}
					>
						Check again
					</Button>
				</>
			)}
			{["error", "redeemed", "unavailable"].includes(state) && (
				<Button variant="ghost" className="w-full" size="sm" onPress={close}>
					Continue to library
				</Button>
			)}
		</CenteredCard>
	);
}
