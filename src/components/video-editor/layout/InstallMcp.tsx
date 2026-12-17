import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AgentSettings } from "../dashboard/AgentSettings";
import { subscribeAgentSetup } from "../dashboard/agentSetup";
import { mcpApps } from "../dashboard/mcpApps";
import styles from "./InstallMcp.module.css";

// Paint the first app last so it sits on top of the stack.
const stackedApps = [...mcpApps].reverse();

export function InstallMcp() {
	if (!window.electronAPI?.agentSettings) return null;
	return <AgentButton />;
}
function AgentButton() {
	const [label, setLabel] = useState("Connect agents");
	const [requested, setRequested] = useState(false);
	useEffect(() => subscribeAgentSetup(setLabel), []);
	return (
		<Dialog open={requested} onOpenChange={setRequested}>
			<Button
				variant="secondary"
				size="sm"
				className="ml-2 h-9 shrink-0 gap-1.5 bg-editor-surface text-foreground! hover:bg-editor-surface-alt"
			>
				{label}
				<span
					aria-hidden="true"
					className={`${styles.stack} editor-header-button-label pointer-events-none grid size-7 place-items-center`}
				>
					{stackedApps.map(({ icon }) => (
						<img key={icon} alt="" src={icon} draggable={false} className="size-6" />
					))}
				</span>
			</Button>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{label}</DialogTitle>
				</DialogHeader>
				<AgentSettings inDialog />
			</DialogContent>
		</Dialog>
	);
}
