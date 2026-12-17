import { useEffect, useState } from "react";
import { useOptionalBilling } from "@/components/billing/BillingProvider";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "@/components/ui/icons";
import { MotionPanel } from "@/components/ui/MotionPanel";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { agentClients as clients } from "@/shared/agentClients";
import type { AgentAction, AgentClient, AgentStatus, Scope } from "@/shared/editorAgent";
import { AgentPermissions } from "./AgentPermissions";
import { AgentPicker } from "./AgentPicker";
import { notifyAgentSetup } from "./agentSetup";
import { type ConfigFormat, formatConnection, formats } from "./mcpConfig";

export function AgentSettings({ inDialog = false }: { inDialog?: boolean }) {
	const billing = useOptionalBilling();
	const key = [
		billing?.user?.id,
		billing?.status?.billing.plan,
		billing?.desktopLicense?.result?.state,
	].join("/");
	const configure = window.electronAPI?.agentSettings;
	if (!configure) return null;
	return <ConnectionForm key={key} configure={configure} inDialog={inDialog} />;
}

function ConnectionForm({
	configure,
	inDialog,
}: {
	configure: NonNullable<Window["electronAPI"]["agentSettings"]>;
	inDialog: boolean;
}) {
	const billing = useOptionalBilling();
	const [state, setState] = useState<AgentStatus>();
	const [detected, setDetected] = useState<AgentClient[]>([]);
	const [client, setClient] = useState<AgentClient>();
	const [format, setFormat] = useState<ConfigFormat>("json");
	const [choice, setChoice] = useState<Scope | null>();
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	useEffect(() => {
		let cancelled = false;
		void window.electronAPI
			?.detectAgents?.()
			.then((ids) => {
				if (!cancelled) setDetected(ids);
			})
			.catch(() => {
				// Detection is optional. The picker still offers every agent.
			});
		void configure()
			.then((result) => {
				if (cancelled) return;
				setState(result);
				notifyAgentSetup(result);
				if (inDialog && result.needsRepair?.length) setClient(result.needsRepair[0]);
			})
			.catch(() => {
				if (!cancelled) setNotice("Could not load MCP connections.");
			});
		return () => {
			cancelled = true;
		};
	}, [configure, inDialog]);
	if (!state)
		return (
			<MotionPanel view="loading">
				<p role="status">{notice || "Loading MCP connections…"}</p>
			</MotionPanel>
		);
	const active = client && state.clients[client];
	const repair = client && state.needsRepair?.includes(client);
	const scope = choice === undefined ? (active ?? "read") : choice;
	async function apply(op: AgentAction["op"], target = client) {
		if (!target || (!scope && op !== "disconnect")) return;
		setBusy(true);
		try {
			const result = await configure({
				op,
				client: target,
				scope: scope ?? active ?? "read",
			});
			setState(result);
			notifyAgentSetup(result);
			if (result.error) setNotice(result.error);
			else if (result.tested) setNotice(`Server ready with ${result.tested} tools.`);
			else if (op === "disconnect") setNotice("Access revoked.");
			else if (result.locked) setNotice("Check your license to continue.");
			else if (manual)
				setNotice("Copy the new settings into each manual app and restart it.");
			else if (cli) setNotice("Command line access enabled.");
			else if (client === "vscode" || client === "insiders")
				setNotice(`In ${name}, run “MCP: List Servers”, select recordly and choose Start.`);
			else if (client === "claude")
				setNotice("Quit and reopen Claude Desktop to load these permissions.");
			else setNotice(`Restart ${name} to load these permissions.`);
			if (!result.error) setChoice(undefined);
		} catch {
			setNotice("Could not update this connection.");
		} finally {
			setBusy(false);
		}
	}
	const manual = client === "other";
	const cli = client === "cli";
	const name = client && clients[client];
	const changed = repair || active !== scope;
	const connectLabel = manual
		? "Create settings"
		: cli
			? "Enable command line"
			: `Connect ${name}`;
	const copyText =
		manual && state.manual
			? formatConnection(state.manual, format)
			: cli && state.cliCommand
				? state.cliCommand + " doctor"
				: undefined;

	function choose(id?: AgentClient) {
		setClient(id);
		setFormat("json");
		setChoice(undefined);
		setNotice("");
	}

	const form = state.locked ? (
		<div className="flex flex-col gap-3 text-sm">
			<p>Connect agents with a Desktop license or Recordly Cloud.</p>
			<div className="flex gap-2">
				<Button size="sm" onPress={() => billing?.openPricing("agents")}>
					View plans
				</Button>
				<Button
					size="sm"
					variant="ghost"
					disabled={busy}
					onPress={async () => {
						setBusy(true);
						try {
							await billing?.refresh();
							const result = await configure();
							setState(result);
							notifyAgentSetup(result);
							setNotice(
								result.locked ? "No active license or subscription found." : "",
							);
						} catch {
							setNotice("Could not check access. Try again.");
						} finally {
							setBusy(false);
						}
					}}
				>
					Check access
				</Button>
			</div>
			{(Object.keys(state.clients) as AgentClient[]).map((id) => (
				<Button
					key={id}
					size="sm"
					variant="ghost"
					disabled={busy}
					onPress={() => apply("disconnect", id)}
				>
					Disconnect {clients[id]}
				</Button>
			))}
			{(notice || state.error) && <p role="status">{notice || state.error}</p>}
		</div>
	) : !client ? (
		<AgentPicker state={state} detected={detected} onChoose={choose} inDialog={inDialog} />
	) : (
		<div className="flex w-full flex-col gap-4 text-sm">
			<div className="flex items-center gap-2">
				<Button
					size="icon"
					variant="ghost"
					aria-label="All agents"
					disabled={busy}
					onPress={() => choose()}
				>
					<ArrowLeft />
				</Button>
				<span className="font-semibold">{clients[client]}</span>
				{active && !repair && (
					<span className="ml-auto text-xs text-success">
						{manual ? "Settings ready" : "Configured"}
					</span>
				)}
			</div>
			<AgentPermissions
				scope={scope}
				captureSupported={state.captureSupported}
				busy={busy}
				onChange={(value) => {
					setChoice(value);
					setNotice("");
				}}
			/>
			{manual && (
				<div className="flex flex-col gap-2">
					<span className="font-medium">Manual setup</span>
					<Select
						aria-label="Configuration format"
						className="w-full"
						value={format}
						disabled={busy}
						onValueChange={(value) => {
							setFormat(value as ConfigFormat);
							setNotice("");
						}}
					>
						<SelectTrigger className="w-full rounded-xl border border-separator bg-default/40">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(formats).map(([id, label]) => (
								<SelectItem key={id} value={id}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<p className="text-xs leading-relaxed text-muted-foreground">
						{active && !state.manual
							? "Disconnect and create new settings to recover access."
							: "Paste these settings into your local stdio app’s MCP configuration. Keep the token private."}{" "}
						All manual apps share one token. Updating or disconnecting revokes it for
						every app.
					</p>
				</div>
			)}
			{repair && !notice && !state.error && (
				<p className="text-sm text-warning">
					Recordly couldn’t verify the saved setup for {name}. Repair it to restore
					access.
				</p>
			)}
			{(notice || state.error) && (
				<p role="status" className="text-sm">
					{notice || state.error}
				</p>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2 border-t border-separator pt-4">
				{active && (
					<Button
						size="sm"
						variant="ghost"
						className="mr-auto text-danger"
						disabled={busy}
						onPress={() => apply("disconnect")}
					>
						Disconnect
					</Button>
				)}
				{active && !changed && (
					<Button
						size="sm"
						variant="secondary"
						disabled={busy}
						onPress={() => apply("test")}
					>
						Test server
					</Button>
				)}
				{active && !changed && copyText && (
					<Button
						size="sm"
						disabled={busy}
						onPress={async () => {
							setBusy(true);
							const result = await window.electronAPI
								.writeClipboardText(copyText)
								.catch(() => ({ success: false }));
							setBusy(false);
							setNotice(
								result.success
									? manual
										? "Copied. Keep your private settings secret."
										: "Command copied. Run it in your terminal to check the connection."
									: "Copy failed.",
							);
						}}
					>
						{manual ? "Copy settings" : "Copy CLI command"}
					</Button>
				)}
				{changed && (
					<Button size="sm" disabled={busy || !scope} onPress={() => apply("connect")}>
						{busy
							? "Working…"
							: repair
								? "Repair setup"
								: active
									? "Update access"
									: connectLabel}
					</Button>
				)}
			</div>
		</div>
	);
	if (!inDialog && !state.locked && !client) return form;
	return <MotionPanel view={state.locked ? "locked" : (client ?? "picker")}>{form}</MotionPanel>;
}
