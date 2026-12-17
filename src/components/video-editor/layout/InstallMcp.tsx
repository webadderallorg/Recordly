import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useOptionalBilling } from "@/components/billing/BillingProvider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AgentSettings } from "../dashboard/AgentSettings";
import { type AgentSetup, subscribeAgentSetup } from "../dashboard/agentSetup";
import { mcpApps } from "../dashboard/mcpApps";
import styles from "./InstallMcp.module.css";

// Paint the first app last so it sits on top of the stack.
const stackedApps = [...mcpApps].reverse();

export function InstallMcp() {
	const billing = useOptionalBilling();
	const key = [
		billing?.user?.id,
		billing?.status?.billing.plan,
		billing?.desktopLicense?.result?.state,
	].join("/");
	if (!window.electronAPI?.agentSettings) return null;
	return <AgentButton key={key} openPricing={billing?.openPricing} />;
}

function AgentButton({ openPricing }: { openPricing?: (reason: "agents") => void }) {
	const [setup, setSetup] = useState<AgentSetup>();
	const [requested, setRequested] = useState(false);
	useEffect(() => subscribeAgentSetup(setSetup), []);
	const upgrade = setup?.locked && openPricing;
	useEffect(() => {
		if (requested && upgrade) {
			setRequested(false);
			upgrade("agents");
		}
	}, [requested, upgrade]);
	const label = setup?.label ?? "Connect agents";

	return (
		<Dialog open={requested && !!setup && !upgrade} onOpenChange={setRequested}>
			<Button
				isPending={requested && !setup}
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
