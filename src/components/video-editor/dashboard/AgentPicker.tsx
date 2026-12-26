import { Header, ListBox, SearchField } from "@heroui/react";
import { CaretRight } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { SlidingListBox } from "@/components/ui/select";
import { agentClients as clients } from "@/shared/agentClients";
import type { AgentClient, AgentStatus } from "@/shared/editorAgent";
import { isMac } from "@/utils/platformUtils";
import { AgentLogo } from "./AgentLogo";
import { rankedAgents } from "./rankedAgents";

function normalize(text: string) {
	return text.toLowerCase().replace(/\s+/g, "");
}

export function AgentPicker({
	inDialog,
	state,
	detected,
	onChoose,
}: {
	inDialog: boolean;
	state: AgentStatus;
	detected: AgentClient[];
	onChoose: (id: AgentClient) => void;
}) {
	const [query, setQuery] = useState("");
	const search = normalize(query);
	const [mac, setMac] = useState(false);
	useEffect(() => {
		void isMac().then(setMac);
	}, []);
	const headings = {
		configured: "Configured agents",
		detected: mac ? "Detected on this Mac" : "Detected on this computer",
		suggested: "Suggested agents",
		other: "Other agents",
	};
	const groups = rankedAgents(state, detected)
		.map(({ key, ids }) => ({
			key,
			ids: ids.filter(
				(id) =>
					normalize(clients[id]).includes(search) || id.toLowerCase().includes(search),
			),
		}))
		.filter((group) => group.ids.length);
	const matches = groups.flatMap((group) => group.ids);

	return (
		<div className="flex min-h-0 w-full flex-1 flex-col gap-2">
			{state.error && (
				<p role="status" className="text-sm text-warning">
					{state.error}
				</p>
			)}
			<SearchField
				aria-label="Search agents"
				fullWidth
				value={query}
				onChange={setQuery}
				onSubmit={() => {
					if (matches.length === 1) onChoose(matches[0]);
				}}
			>
				<SearchField.Group className="rounded-xl border border-separator bg-default/40">
					<SearchField.SearchIcon />
					<SearchField.Input placeholder="Search agents" />
					<SearchField.ClearButton />
				</SearchField.Group>
			</SearchField>
			<SlidingListBox
				groupClassName={inDialog ? "overflow-clip" : "min-h-0 flex-1 overflow-clip"}
				aria-label="Agents"
				className={`gap-0! overflow-y-auto py-0! ${inDialog ? "h-80 max-h-[45vh]" : "h-full"}`}
				onAction={(key) => onChoose(key as AgentClient)}
				renderEmptyState={() => (
					<p className="py-5 text-center text-sm text-muted-foreground">
						No matching agents
					</p>
				)}
			>
				{groups.map(({ key, ids }, index) => (
					<ListBox.Section
						key={key}
						id={`group-${key}`}
						className={index ? "mt-2 border-t border-separator pt-2" : ""}
					>
						<Header className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
							{headings[key]}
						</Header>
						{ids.map((id) => (
							<ListBox.Item
								key={id}
								id={id}
								textValue={clients[id]}
								className="min-h-10 gap-3 text-left"
							>
								<AgentLogo id={id} />
								<span className="min-w-0 flex-1 text-sm">{clients[id]}</span>
								{state.needsRepair?.includes(id) ? (
									<span className="text-xs text-warning">Needs repair</span>
								) : state.clients[id] ? (
									<span className="text-xs text-success">
										{id === "other" ? "Settings ready" : "Configured"}
									</span>
								) : null}
								<CaretRight
									aria-hidden
									className="size-3.5 text-muted-foreground"
								/>
							</ListBox.Item>
						))}
					</ListBox.Section>
				))}
			</SlidingListBox>
		</div>
	);
}
