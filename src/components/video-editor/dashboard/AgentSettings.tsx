import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AgentAction, AgentClient, AgentStatus, Scope } from "@/shared/editorAgent";
import { SettingsRow } from "../SettingsRow";

const clients = {
	codex: import.meta.env.DEV ? "Codex (workspace)" : "Codex",
	claude: "Claude Desktop",
	cursor: "Cursor",
	vscode: "VS Code",
	cli: "Command line",
	other: "Other (manual JSON)",
};
const scopes = {
	read: "Inspect only",
	edit: "Inspect, edit and export",
	capture: "Record only",
	full: "Full access, including trash and sharing requests",
};
export function AgentSettings() {
	const [state, setState] = useState<AgentStatus>();
	const [client, setClient] = useState<AgentClient>("codex");
	const [choice, setChoice] = useState<Scope>();
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const configure = window.electronAPI?.agentSettings;
	useEffect(() => {
		void configure?.()
			.then(setState)
			.catch(() => setState(undefined));
	}, [configure]);
	if (!configure || !state) return null;
	const active = state.clients[client];
	const scope = choice ?? active ?? "read";
	async function apply(op: AgentAction["op"]) {
		setBusy(true);
		try {
			const result = await configure!({ op, client, scope });
			setState(result);
			setNotice(
				result.error ??
					(result.tested
						? `Server ready with ${result.tested} tools.`
						: op === "disconnect"
							? "Access revoked."
							: "Restart your client to load these permissions."),
			);
			setChoice(undefined);
		} catch {
			setNotice("Could not update this connection.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="settings-group">
			<SettingsRow
				title="Model Context Protocol (MCP)"
				stacked
				descriptionInline
				description={
					notice ||
					"Choose the actions your agent can perform. Permissions apply to the entire Recordly library. Sharing requires approval in Recordly."
				}
			>
				<div className="flex flex-wrap gap-2">
					<select
						className="rounded-md border bg-background px-2 text-xs"
						aria-label="MCP client"
						value={client}
						disabled={busy}
						onChange={(e) => {
							setClient(e.target.value as AgentClient);
							setNotice("");
							setChoice(undefined);
						}}
					>
						{Object.entries(clients).map(([id, label]) => (
							<option key={id} value={id}>
								{label}
								{state.clients[id as AgentClient] ? " • Connected" : ""}
							</option>
						))}
					</select>
					<select
						className="rounded-md border bg-background px-2 text-xs"
						aria-label="Access"
						disabled={busy}
						value={scope}
						onChange={(e) => {
							setChoice(e.target.value as Scope);
							setNotice("");
						}}
					>
						{Object.entries(scopes)
							.filter(([key]) => key !== "capture" || state.captureSupported)
							.map(([key, label]) => (
								<option key={key} value={key}>
									{label}
								</option>
							))}
					</select>
					{active !== scope && (
						<Button
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => apply("connect")}
						>
							{active ? "Update access" : "Connect"}
						</Button>
					)}
					{active && (
						<>
							{client === "cli" && state.cliCommand && (
								<Button
									size="sm"
									variant="outline"
									disabled={busy}
									onClick={async () => {
										const result = await window.electronAPI
											.writeClipboardText(state.cliCommand + " doctor")
											.catch(() => ({ success: false }));
										setNotice(
											result.success
												? "Copied the doctor command. Use list, describe or call to run tools."
												: "Copy failed.",
										);
									}}
								>
									Copy CLI command
								</Button>
							)}
							{client === "other" && state.manual && (
								<Button
									size="sm"
									variant="outline"
									disabled={busy}
									onClick={async () => {
										const result = await window.electronAPI
											.writeClipboardText(
												JSON.stringify(
													{ mcpServers: { recordly: state.manual } },
													null,
													2,
												),
											)
											.catch(() => ({ success: false }));
										setNotice(
											result.success
												? "Copied private configuration. Keep the token secret."
												: "Copy failed.",
										);
									}}
								>
									Copy private JSON
								</Button>
							)}
							<Button
								size="sm"
								variant="outline"
								disabled={busy}
								onClick={() => apply("test")}
							>
								Test server
							</Button>
							<Button
								size="sm"
								variant="outline"
								disabled={busy}
								onClick={() => apply("disconnect")}
							>
								Disconnect
							</Button>
						</>
					)}
				</div>
			</SettingsRow>
		</div>
	);
}
